"""Append-only AgentZ assurance cases, assessments, challenges, and appeals.

SQLite is a local operational ledger, not a public blockchain or tamper-proof
storage claim. It uses restrictive filesystem permissions, immutable triggers,
a global hash chain, and AgentZ-signed event envelopes. Back it with a durable
private volume before deploying a runtime that depends on it.
"""
from __future__ import annotations

import json
import os
import sqlite3
import stat
import uuid
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from typing import Any, Mapping

from agentz.assurance.crypto import (
    AgentZSigner,
    AssuranceUnavailable,
    canonical_json,
    public_key_from_did,
    verify_ed25519_signature,
)
from agentz.core import identity


_ZERO_HASH = "0" * 64
_ALLOWED_ASSIGNMENTS = {
    "independent_reviewer",
    "conformity_decision_authority",
    "appeal_authority",
}
_APPEAL_DECISIONS = {"uphold", "modify", "vacate", "remand"}


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _json(value: Any) -> str:
    return canonical_json(value).decode("utf-8")


def _bounded_evidence_refs(value: Any) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > 64:
        raise ValueError("evidence_refs must be a list of at most 64 references")
    if any(not isinstance(ref, str) or not ref.strip() or len(ref) > 512 for ref in value):
        raise ValueError("each evidence reference must be non-empty text up to 512 characters")
    return value


def _is_authichain_control(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    normalized = value.strip().lower()
    return "authichain" in normalized or normalized in {
        "authichain-root",
        "authichain root authority",
    }


class AssuranceStore:
    def __init__(self, path: str | Path, signer: AgentZSigner):
        self.path = Path(path).expanduser()
        self.signer = signer
        if not self.path.is_absolute():
            raise AssuranceUnavailable("AGENTZ_ASSURANCE_DB must be an absolute path")
        if self.path.is_symlink():
            raise AssuranceUnavailable("assurance database path cannot be a symlink")

        repo_root = Path(__file__).resolve().parents[2]
        try:
            self.path.resolve(strict=False).relative_to(repo_root)
        except ValueError:
            pass
        else:
            raise AssuranceUnavailable("assurance database must be outside the repository")

        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        if os.name != "nt":
            parent_mode = stat.S_IMODE(self.path.parent.stat().st_mode)
            if parent_mode & 0o077:
                raise AssuranceUnavailable("assurance database directory must be private (0700)")
            if self.path.exists() and stat.S_IMODE(self.path.stat().st_mode) & 0o077:
                raise AssuranceUnavailable("assurance database file must be private (0600)")
        self._initialize()

    @classmethod
    def from_env(cls, signer: AgentZSigner) -> "AssuranceStore":
        configured = os.environ.get("AGENTZ_ASSURANCE_DB")
        if not configured:
            raise AssuranceUnavailable("AGENTZ_ASSURANCE_DB is not configured")
        return cls(configured, signer)

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA busy_timeout=10000")
        db.execute("PRAGMA synchronous=FULL")
        return db

    def _initialize(self) -> None:
        db = self._connect()
        try:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS assurance_cases (
                    case_id TEXT PRIMARY KEY,
                    subject_ref TEXT NOT NULL,
                    metadata_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS assurance_records (
                    record_id TEXT PRIMARY KEY,
                    case_id TEXT NOT NULL REFERENCES assurance_cases(case_id),
                    record_json TEXT NOT NULL,
                    record_sha256 TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS assurance_events (
                    seq INTEGER PRIMARY KEY,
                    event_id TEXT NOT NULL UNIQUE,
                    case_id TEXT NOT NULL REFERENCES assurance_cases(case_id),
                    event_type TEXT NOT NULL,
                    previous_hash TEXT NOT NULL,
                    event_hash TEXT NOT NULL,
                    event_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS assurance_events_case_idx
                    ON assurance_events(case_id, seq);
                CREATE INDEX IF NOT EXISTS assurance_records_case_idx
                    ON assurance_records(case_id, created_at);

                CREATE TRIGGER IF NOT EXISTS assurance_cases_no_update
                BEFORE UPDATE ON assurance_cases
                BEGIN SELECT RAISE(ABORT, 'assurance_cases is immutable'); END;
                CREATE TRIGGER IF NOT EXISTS assurance_cases_no_delete
                BEFORE DELETE ON assurance_cases
                BEGIN SELECT RAISE(ABORT, 'assurance_cases is immutable'); END;

                CREATE TRIGGER IF NOT EXISTS assurance_records_no_update
                BEFORE UPDATE ON assurance_records
                BEGIN SELECT RAISE(ABORT, 'assurance_records is append-only'); END;
                CREATE TRIGGER IF NOT EXISTS assurance_records_no_delete
                BEFORE DELETE ON assurance_records
                BEGIN SELECT RAISE(ABORT, 'assurance_records is append-only'); END;

                CREATE TRIGGER IF NOT EXISTS assurance_events_no_update
                BEFORE UPDATE ON assurance_events
                BEGIN SELECT RAISE(ABORT, 'assurance_events is append-only'); END;
                CREATE TRIGGER IF NOT EXISTS assurance_events_no_delete
                BEFORE DELETE ON assurance_events
                BEGIN SELECT RAISE(ABORT, 'assurance_events is append-only'); END;
                """
            )
        finally:
            db.close()
        if os.name != "nt":
            os.chmod(self.path, 0o600)

    def _append_event(
        self,
        db: sqlite3.Connection,
        case_id: str,
        event_type: str,
        payload: Mapping[str, Any],
        *,
        actor_role: str = "agentz_evaluator",
    ) -> dict[str, Any]:
        last = db.execute(
            "SELECT seq, event_hash FROM assurance_events ORDER BY seq DESC LIMIT 1"
        ).fetchone()
        seq = int(last["seq"]) + 1 if last else 1
        previous = str(last["event_hash"]) if last else _ZERO_HASH
        created_at = _now()
        core = {
            "event_id": f"urn:authichain:agentz-assurance-event:{uuid.uuid4()}",
            "sequence": seq,
            "case_id": case_id,
            "event_type": event_type,
            "actor": {
                "id": self.signer.did_key,
                "role": actor_role,
            },
            "created_at": created_at,
            "previous_hash": previous,
            "payload": dict(payload),
        }
        signature = self.signer.sign(core)
        envelope = {**core, "signature": signature}
        event_hash = sha256(canonical_json(envelope)).hexdigest()
        db.execute(
            """
            INSERT INTO assurance_events
              (seq, event_id, case_id, event_type, previous_hash, event_hash, event_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                seq,
                core["event_id"],
                case_id,
                event_type,
                previous,
                event_hash,
                _json(envelope),
                created_at,
            ),
        )
        return envelope

    def open_case(
        self,
        *,
        subject_ref: str,
        scope_id: str,
        scope_version: str,
        subject_owner: str = "",
        subject_developer: str = "",
        subject_operator: str = "",
        funder: str = "",
        disclosed_relationships: list[str] | None = None,
        opened_by: str = "agentz-api-token-holder",
    ) -> dict[str, Any]:
        if not subject_ref.strip() or len(subject_ref) > 512 or not scope_id.strip() or len(scope_id) > 160 or not scope_version.strip() or len(scope_version) > 80:
            raise ValueError("subject_ref, scope_id and scope_version are required and must be within length limits")
        relationships = disclosed_relationships or []
        if len(relationships) > 32 or not all(isinstance(x, str) and x.strip() and len(x) <= 512 for x in relationships):
            raise ValueError("disclosed_relationships must contain at most 32 non-empty strings up to 512 characters")
        for field_name, field_value in (
            ("subject_owner", subject_owner),
            ("subject_developer", subject_developer),
            ("subject_operator", subject_operator),
            ("funder", funder),
        ):
            if not isinstance(field_value, str) or len(field_value) > 256:
                raise ValueError(f"{field_name} must be text up to 256 characters")

        related_party = any(
            _is_authichain_control(value)
            for value in (subject_owner, subject_developer, subject_operator, funder)
        )
        independence_class = (
            "related_party_self_assessment"
            if related_party
            else "independence_not_established"
        )
        case_id = f"urn:authichain:assurance-case:{uuid.uuid4()}"
        created_at = _now()
        metadata = {
            "subject_ref": subject_ref,
            "scope_id": scope_id,
            "scope_version": scope_version,
            "subject_owner": subject_owner,
            "subject_developer": subject_developer,
            "subject_operator": subject_operator,
            "funder": funder,
            "disclosed_relationships": relationships,
            "independence_class": independence_class,
            "certification_state": "not_certified",
            "accreditation_state": "not_claimed",
            "external_recognition_state": "not_claimed",
        }
        db = self._connect()
        try:
            db.execute("BEGIN IMMEDIATE")
            db.execute(
                "INSERT INTO assurance_cases(case_id,subject_ref,metadata_json,created_at) VALUES(?,?,?,?)",
                (case_id, subject_ref, _json(metadata), created_at),
            )
            self._append_event(
                db,
                case_id,
                "case.opened",
                {
                    "opened_by": opened_by,
                    "scope_id": scope_id,
                    "scope_version": scope_version,
                    "independence_class": independence_class,
                    "disclosed_relationships": relationships,
                },
            )
            db.execute("COMMIT")
        except Exception:
            db.execute("ROLLBACK")
            raise
        finally:
            db.close()
        return {"case_id": case_id, **metadata, "created_at": created_at}

    def append_evaluation(self, case_id: str, record: Mapping[str, Any]) -> dict[str, Any]:
        record_id = record.get("record_id")
        signature = record.get("signature")
        unsigned = {key: value for key, value in record.items() if key not in {"signature", "record_sha256"}}
        if not isinstance(record_id, str) or not record_id:
            raise ValueError("evaluation record_id is required")
        expected_record_hash = "sha256:" + sha256(canonical_json(unsigned)).hexdigest()
        if record.get("record_sha256") != expected_record_hash:
            raise ValueError("evaluation record digest is invalid")
        if record.get("issuer") != self.signer.did_key or not verify_ed25519_signature(
            unsigned, signature if isinstance(signature, Mapping) else {}, expected_did=self.signer.did_key
        ):
            raise ValueError("evaluation record signature is invalid")
        record_hash = sha256(canonical_json(dict(record))).hexdigest()
        db = self._connect()
        try:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM assurance_cases WHERE case_id=?", (case_id,)).fetchone():
                raise KeyError("assurance case not found")
            if record.get("case_id") != case_id:
                raise ValueError("evaluation record case_id does not match")
            created_at = str(record.get("issued_at") or _now())
            db.execute(
                """
                INSERT INTO assurance_records(record_id,case_id,record_json,record_sha256,created_at)
                VALUES(?,?,?,?,?)
                """,
                (record_id, case_id, _json(dict(record)), record_hash, created_at),
            )
            self._append_event(
                db,
                case_id,
                "evaluation.issued",
                {
                    "record_id": record_id,
                    "record_sha256": record_hash,
                    "test_result": record.get("test_result"),
                    "claim_level": "evidence_assessed",
                    "conformity_certified": False,
                },
            )
            db.execute("COMMIT")
        except Exception:
            db.execute("ROLLBACK")
            raise
        finally:
            db.close()
        return {"record_id": record_id, "record_sha256": record_hash, "stored": True}

    def assign_role(
        self,
        case_id: str,
        *,
        role: str,
        principal_did: str,
        conflict_declaration: str,
        competence_reference: str = "",
    ) -> dict[str, Any]:
        if role not in _ALLOWED_ASSIGNMENTS:
            raise ValueError("role is not assignable through this interface")
        if not isinstance(principal_did, str) or len(principal_did) > 256:
            raise ValueError("principal_did must be text up to 256 characters")
        if not conflict_declaration.strip() or len(conflict_declaration) > 4000:
            raise ValueError("reviewer conflict declaration is required and limited to 4000 characters")
        if not competence_reference.strip() or len(competence_reference) > 1000:
            raise ValueError("reviewer competence evidence reference is required and limited to 1000 characters, even though it remains unverified")
        # Parse the key before granting even a limited assignment.
        public_key_from_did(principal_did)
        if principal_did in {self.signer.did_key, identity.DID_KEY}:
            raise ValueError("AgentZ cannot be assigned an independent review or appeal role")
        authichain_did = _authichain_did()
        if principal_did == authichain_did:
            raise ValueError("AuthiChain issuer identity cannot serve as independent reviewer or appeal authority")

        db = self._connect()
        try:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM assurance_cases WHERE case_id=?", (case_id,)).fetchone():
                raise KeyError("assurance case not found")
            events = [
                json.loads(row["event_json"])
                for row in db.execute(
                    "SELECT event_json FROM assurance_events WHERE case_id=? ORDER BY seq",
                    (case_id,),
                )
            ]
            assignments = [
                event["payload"]
                for event in events
                if event["event_type"] == "role.nominated"
            ]
            if any(a["role"] == role for a in assignments):
                raise ValueError(f"{role} already assigned for this case")
            if any(a["principal_did"] == principal_did for a in assignments):
                raise ValueError("one principal cannot hold multiple review/decision/appeal roles in a case")
            if any(a["role"] == "appeal_authority" and a["principal_did"] == principal_did for a in assignments):
                raise ValueError("appeal authority must be distinct from other case roles")

            case_row = db.execute(
                "SELECT metadata_json FROM assurance_cases WHERE case_id=?",
                (case_id,),
            ).fetchone()
            case_metadata = json.loads(case_row["metadata_json"])
            payload = {
                "assignment_id": f"urn:authichain:assurance-role-assignment:{uuid.uuid4()}",
                "role": role,
                "principal_did": principal_did,
                "scope_id": case_metadata["scope_id"],
                "scope_version": case_metadata["scope_version"],
                "conflict_declaration": conflict_declaration.strip(),
                "competence_reference": competence_reference.strip(),
                "identity_status": "did_key_syntax_valid_key_possession_unproven",
                "competence_status": "unverified",
                "independence_status": "self_declared_not_independently_verified",
                "assignment_status": "pending_external_acceptance",
            }
            self._append_event(db, case_id, "role.nominated", payload)
            db.execute("COMMIT")
        except Exception:
            db.execute("ROLLBACK")
            raise
        finally:
            db.close()
        return payload

    def accept_role_assignment(
        self,
        *,
        statement: Mapping[str, Any],
        signature: Mapping[str, Any],
    ) -> dict[str, Any]:
        if statement.get("type") != "AgentZAssuranceRoleAcceptance":
            raise ValueError("role acceptance type is invalid")
        principal_did = statement.get("principal_did")
        if not isinstance(principal_did, str):
            raise ValueError("principal_did is required")
        public_key_from_did(principal_did)
        if not verify_ed25519_signature(statement, signature, expected_did=principal_did):
            raise ValueError("role acceptance signature is invalid")
        if statement.get("accepted") is not True:
            raise ValueError("role assignment must be explicitly accepted")
        for field in ("case_id", "assignment_id", "role", "scope_id", "scope_version", "conflict_declaration", "competence_reference"):
            if not isinstance(statement.get(field), str) or not statement[field].strip():
                raise ValueError(f"{field} is required")
        if statement.get("scope_acknowledged") is not True:
            raise ValueError("reviewer must explicitly acknowledge the assigned scope")
        if len(statement["assignment_id"]) > 256 or len(statement["conflict_declaration"]) > 4000 or len(statement["competence_reference"]) > 1000:
            raise ValueError("role acceptance fields exceed their length limits")

        case_id = statement["case_id"]
        db = self._connect()
        try:
            db.execute("BEGIN IMMEDIATE")
            rows = list(db.execute(
                "SELECT event_json FROM assurance_events WHERE case_id=? ORDER BY seq",
                (case_id,),
            ))
            if not rows:
                raise KeyError("assurance case not found")
            events = [json.loads(row["event_json"]) for row in rows]
            nomination = next((
                e["payload"] for e in events
                if e["event_type"] == "role.nominated"
                and e["payload"].get("assignment_id") == statement["assignment_id"]
            ), None)
            if not nomination:
                raise KeyError("role nomination not found")
            for field in (
                "role",
                "principal_did",
                "scope_id",
                "scope_version",
                "conflict_declaration",
                "competence_reference",
            ):
                if statement.get(field, "") != nomination.get(field, ""):
                    raise ValueError(f"role acceptance {field} does not match nomination")
            if any(
                e["event_type"] == "role.accepted"
                and e["payload"].get("assignment_id") == statement["assignment_id"]
                for e in events
            ):
                raise ValueError("role nomination already accepted")

            payload = {
                "assignment_id": statement["assignment_id"],
                "role": statement["role"],
                "principal_did": principal_did,
                "acceptance_statement": dict(statement),
                "acceptance_signature": dict(signature),
                "identity_status": "did_key_signature_verified_key_possession_proven",
                "competence_status": "unverified",
                "independence_status": "self_declared_not_independently_verified",
                "assignment_status": "accepted_pending_scope_and_competence_review",
                "accepted_at": _now(),
            }
            self._append_event(db, case_id, "role.accepted", payload, actor_role="external_assignee_intake")
            db.execute("COMMIT")
        except Exception:
            db.execute("ROLLBACK")
            raise
        finally:
            db.close()
        return payload

    def submit_challenge(
        self,
        *,
        statement: Mapping[str, Any],
        signature: Mapping[str, Any],
    ) -> dict[str, Any]:
        challenger_did = statement.get("challenger_did")
        if not isinstance(challenger_did, str):
            raise ValueError("challenger_did is required")
        public_key_from_did(challenger_did)
        if challenger_did in {self.signer.did_key, identity.DID_KEY, _authichain_did()}:
            raise ValueError("challenge must originate outside the AuthiChain/AgentZ issuer keys")
        if statement.get("type") != "AgentZAssuranceChallenge":
            raise ValueError("challenge type is invalid")
        if not verify_ed25519_signature(statement, signature, expected_did=challenger_did):
            raise ValueError("challenger signature is invalid")
        case_id = statement.get("case_id")
        challenge_id = statement.get("challenge_id")
        text = statement.get("statement")
        category = statement.get("category")
        if not all(isinstance(v, str) and v.strip() for v in (case_id, challenge_id, text, category)):
            raise ValueError("case_id, challenge_id, category and statement are required")
        if len(text) > 8000 or len(category) > 128 or len(challenge_id) > 160:
            raise ValueError("challenge fields exceed their length limits")
        evidence_refs = _bounded_evidence_refs(statement.get("evidence_refs", []))
        created_at = statement.get("created_at")
        if not isinstance(created_at, str):
            raise ValueError("created_at is required on a signed challenge")
        try:
            parsed_created_at = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
        except ValueError as exc:
            raise ValueError("challenge created_at must be an ISO-8601 timestamp") from exc
        if parsed_created_at.tzinfo is None:
            raise ValueError("challenge created_at must include a timezone")

        appeal_id = f"urn:authichain:assurance-appeal:{uuid.uuid4()}" if statement.get("request_appeal") is True else None
        db = self._connect()
        try:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM assurance_cases WHERE case_id=?", (case_id,)).fetchone():
                raise KeyError("assurance case not found")
            for row in db.execute(
                "SELECT event_json FROM assurance_events WHERE case_id=? ORDER BY seq",
                (case_id,),
            ):
                event = json.loads(row["event_json"])
                if event["event_type"] == "challenge.submitted" and event["payload"].get("challenge_id") == challenge_id:
                    raise ValueError("challenge_id has already been used")
            self._append_event(
                db,
                case_id,
                "challenge.submitted",
                {
                    "challenge_id": challenge_id,
                    "challenger_did": challenger_did,
                    "category": category,
                    "statement": text,
                    "evidence_refs": evidence_refs,
                    "challenger_signature": dict(signature),
                    "identity_status": "did_key_signature_valid_identity_attributes_unverified",
                    "received_at": _now(),
                },
                actor_role="assurance_intake",
            )
            if appeal_id:
                self._append_event(
                    db,
                    case_id,
                    "appeal.requested",
                    {
                        "appeal_id": appeal_id,
                        "challenge_id": challenge_id,
                        "requested_by": challenger_did,
                        "status": "awaiting_distinct_appeal_authority",
                    },
                    actor_role="assurance_intake",
                )
            db.execute("COMMIT")
        except Exception:
            db.execute("ROLLBACK")
            raise
        finally:
            db.close()
        return {
            "case_id": case_id,
            "challenge_id": challenge_id,
            "appeal_id": appeal_id,
            "status": "challenge_recorded",
            "challenger_identity": "did_key_signature_valid_identity_attributes_unverified",
        }

    def submit_appeal_decision(
        self,
        *,
        statement: Mapping[str, Any],
        signature: Mapping[str, Any],
    ) -> dict[str, Any]:
        if statement.get("type") != "AgentZAssuranceAppealDecision":
            raise ValueError("appeal decision type is invalid")
        reviewer_did = statement.get("reviewer_did")
        if not isinstance(reviewer_did, str):
            raise ValueError("reviewer_did is required")
        public_key_from_did(reviewer_did)
        if not verify_ed25519_signature(statement, signature, expected_did=reviewer_did):
            raise ValueError("appeal reviewer signature is invalid")

        case_id = statement.get("case_id")
        appeal_id = statement.get("appeal_id")
        assignment_id = statement.get("assignment_id")
        decision = statement.get("decision")
        reason = statement.get("reason")
        conflict_declaration = statement.get("conflict_declaration")
        if decision not in _APPEAL_DECISIONS:
            raise ValueError("appeal decision must be uphold, modify, vacate or remand")
        if not all(
            isinstance(v, str) and v.strip()
            for v in (case_id, appeal_id, assignment_id, reason, conflict_declaration)
        ):
            raise ValueError("case_id, appeal_id, assignment_id, reason and conflict_declaration are required")
        if len(reason) > 8000 or len(conflict_declaration) > 4000 or len(assignment_id) > 256:
            raise ValueError("appeal decision fields exceed their length limits")
        evidence_refs = _bounded_evidence_refs(statement.get("evidence_refs", []))

        db = self._connect()
        try:
            db.execute("BEGIN IMMEDIATE")
            rows = list(db.execute(
                "SELECT event_json FROM assurance_events WHERE case_id=? ORDER BY seq",
                (case_id,),
            ))
            if not rows:
                raise KeyError("assurance case not found")
            events = [json.loads(row["event_json"]) for row in rows]
            requests = [
                e for e in events
                if e["event_type"] == "appeal.requested" and e["payload"].get("appeal_id") == appeal_id
            ]
            if not requests:
                raise KeyError("appeal request not found")
            accepted_assignment = next(
                (
                    e["payload"] for e in events
                    if e["event_type"] == "role.accepted"
                    and e["payload"].get("assignment_id") == assignment_id
                    and e["payload"].get("role") == "appeal_authority"
                ),
                None,
            )
            if not accepted_assignment or reviewer_did != accepted_assignment.get("principal_did"):
                raise ValueError("reviewer is not the accepted appeal authority for this assignment")
            acceptance_statement = accepted_assignment.get("acceptance_statement", {})
            if conflict_declaration != acceptance_statement.get("conflict_declaration"):
                raise ValueError("appeal conflict declaration does not match the accepted role declaration")
            if any(
                e["event_type"] == "appeal.response_recorded"
                and e["payload"].get("appeal_id") == appeal_id
                for e in events
            ):
                raise ValueError("appeal already has a signed response")

            # Signature proves key control. The submitted declaration is not an
            # independently validated finding of competence or impartiality.
            self._append_event(
                db,
                case_id,
                "appeal.response_recorded",
                {
                    "appeal_id": appeal_id,
                    "assignment_id": assignment_id,
                    "reviewer_did": reviewer_did,
                    "decision": decision,
                    "reason": reason,
                    "evidence_refs": evidence_refs,
                    "conflict_declaration": conflict_declaration,
                    "reviewer_signature": dict(signature),
                    "reviewer_identity": "did_key_signature_valid",
                    "competence_status": "unverified",
                    "independence_status": "not_independently_established",
                    "effect": "review_response_recorded_no_automatic_certificate_or_status_change",
                    "signed_at": statement.get("signed_at"),
                },
                actor_role="appeal_intake",
            )
            db.execute("COMMIT")
        except Exception:
            db.execute("ROLLBACK")
            raise
        finally:
            db.close()
        return {
            "case_id": case_id,
            "appeal_id": appeal_id,
            "decision": decision,
            "status": "reviewer_response_recorded",
            "independence_status": "not_independently_established",
        }

    def verify_event_chain(self) -> dict[str, Any]:
        db = self._connect()
        try:
            rows = list(db.execute("SELECT * FROM assurance_events ORDER BY seq"))
        finally:
            db.close()
        previous = _ZERO_HASH
        expected_sequence = 1
        for row in rows:
            envelope = json.loads(row["event_json"])
            signature = envelope.pop("signature", None)
            if envelope.get("sequence") != expected_sequence:
                return {"valid": False, "reason": "sequence_gap", "events_checked": expected_sequence - 1}
            if envelope.get("previous_hash") != previous or row["previous_hash"] != previous:
                return {"valid": False, "reason": "previous_hash_mismatch", "events_checked": expected_sequence - 1}
            if not verify_ed25519_signature(envelope, signature or {}, expected_did=self.signer.did_key):
                return {"valid": False, "reason": "event_signature_invalid", "events_checked": expected_sequence - 1}
            full = {**envelope, "signature": signature}
            digest = sha256(canonical_json(full)).hexdigest()
            if digest != row["event_hash"]:
                return {"valid": False, "reason": "event_hash_mismatch", "events_checked": expected_sequence - 1}
            previous = digest
            expected_sequence += 1
        return {
            "valid": True,
            "events_checked": len(rows),
            "head_hash": previous,
            "issuer": self.signer.did_key,
        }

    def get_case(self, case_id: str) -> dict[str, Any]:
        chain = self.verify_event_chain()
        if not chain["valid"]:
            raise AssuranceUnavailable(f"assurance event ledger failed verification: {chain['reason']}")
        db = self._connect()
        try:
            case = db.execute("SELECT * FROM assurance_cases WHERE case_id=?", (case_id,)).fetchone()
            if not case:
                raise KeyError("assurance case not found")
            records = [
                json.loads(row["record_json"])
                for row in db.execute(
                    "SELECT record_json FROM assurance_records WHERE case_id=? ORDER BY created_at,record_id",
                    (case_id,),
                )
            ]
            events = [
                json.loads(row["event_json"])
                for row in db.execute(
                    "SELECT event_json FROM assurance_events WHERE case_id=? ORDER BY seq",
                    (case_id,),
                )
            ]
        finally:
            db.close()
        challenges = [e["payload"] for e in events if e["event_type"] == "challenge.submitted"]
        appeals = [e["payload"] for e in events if e["event_type"] == "appeal.requested"]
        appeal_responses = [e["payload"] for e in events if e["event_type"] == "appeal.response_recorded"]
        role_nominations = [e["payload"] for e in events if e["event_type"] == "role.nominated"]
        role_acceptances = [e["payload"] for e in events if e["event_type"] == "role.accepted"]
        return {
            "case_id": case_id,
            "metadata": json.loads(case["metadata_json"]),
            "records": records,
            "events": events,
            "challenges": challenges,
            "appeals": appeals,
            "appeal_responses": appeal_responses,
            "role_nominations": role_nominations,
            "role_acceptances": role_acceptances,
            "event_chain": chain,
            "certification_state": "not_certified",
            "accreditation_state": "not_claimed",
            "external_recognition_state": "not_claimed",
        }


def _authichain_did() -> str:
    from agentz.assurance.crypto import authichain_issuer_did_key
    return authichain_issuer_did_key()
