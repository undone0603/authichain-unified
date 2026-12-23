"""Production SI runtime composition for AgentZ.

Authority is external to the model: an owner-signed task envelope, a pinned
owner public key, live delegation revocation lookup, an independently pinned
AuthiChain appraisal key for consequential actions, atomic Supabase replay
consumption, and the database hash-chained action receipt sink are mandatory.

Missing configuration or unavailable authority data fails closed.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
from datetime import datetime, timezone
from functools import lru_cache
from typing import Any, Callable

from agentz.core.identity import AGENT_ID, DID_KEY, DID_WEB, _b58, identity_status
from agentz.core.si_kernel import (
    AuditRecorder,
    EvidenceReceipt,
    ExecutionBroker,
    PolicyEvaluator,
    ReplayStore,
    canonical_json,
    sha256_digest,
)


class SIProductionRuntimeUnavailable(RuntimeError):
    """The authoritative runtime cannot safely be constructed or used."""


def _load_ed25519_public_key(value: str):
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

    raw = value.strip()
    if raw.startswith("-----BEGIN"):
        key = serialization.load_pem_public_key(raw.encode("utf-8"))
        if not isinstance(key, Ed25519PublicKey):
            raise ValueError("configured SI public key is not Ed25519")
        return key
    try:
        decoded = base64.b64decode(raw, validate=True)
    except Exception as exc:
        raise ValueError("SI public key must be PEM or base64 raw Ed25519 bytes") from exc
    if len(decoded) != 32:
        raise ValueError("base64 SI Ed25519 public key must decode to 32 bytes")
    return Ed25519PublicKey.from_public_bytes(decoded)


def _public_key_did(public_key) -> str:
    from cryptography.hazmat.primitives import serialization

    raw = public_key.public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    return "did:key:z" + _b58(b"\xed\x01" + raw)

OWNER_KEY_FINGERPRINT_PIN = "SHA256:EtU+0KFzTQ9hL1Sty5tsVcNAFm3I58x5yPquQrlPjHg"


def _owner_key_matches_pin(public_key) -> bool:
    """Match the previously verified owner key across common Ed25519 encodings."""
    from cryptography.hazmat.primitives import serialization
    import struct

    raw = public_key.public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    spki = public_key.public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    algorithm = b"ssh-ed25519"
    ssh_blob = (
        struct.pack(">I", len(algorithm)) + algorithm
        + struct.pack(">I", len(raw)) + raw
    )
    fingerprints = {
        "SHA256:" + base64.b64encode(hashlib.sha256(candidate).digest()).decode("ascii").rstrip("=")
        for candidate in (raw, spki, ssh_blob)
    }
    return OWNER_KEY_FINGERPRINT_PIN in fingerprints


def _verify_ed25519(public_key, payload: dict[str, Any], signature: str) -> bool:
    try:
        signature_bytes = base64.b64decode(signature, validate=True)
        public_key.verify(signature_bytes, canonical_json(payload))
        return True
    except Exception:
        return False


def owner_signable_envelope(envelope: dict[str, Any]) -> dict[str, Any]:
    """Return the exact canonical payload covered by the owner's signature."""
    payload = dict(envelope)
    payload.pop("owner_signature", None)
    return {
        "domain_separator": "authichain-si-task-envelope/1",
        "envelope": payload,
    }


def appraisal_signable_payload(appraisal: dict[str, Any]) -> dict[str, Any]:
    """Canonical domain-separated payload an independent appraisal key signs."""
    payload = dict(appraisal)
    payload.pop("signature", None)
    payload["domain_separator"] = "authichain-si-appraisal/1"
    return payload


def sign_task_envelope(
    envelope: dict[str, Any],
    private_key_pem: bytes,
    *,
    key_id: str,
    signed_at: datetime | None = None,
) -> dict[str, Any]:
    """Sign a task envelope locally; the private key never leaves the caller."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    key = serialization.load_pem_private_key(private_key_pem, password=None)
    if not isinstance(key, Ed25519PrivateKey):
        raise ValueError("owner signing key must be Ed25519")
    result = dict(envelope)
    result.pop("owner_signature", None)
    signed = (signed_at or datetime.now(timezone.utc)).astimezone(timezone.utc)
    signature = key.sign(canonical_json(owner_signable_envelope(result)))
    result["owner_signature"] = {
        "algorithm": "Ed25519",
        "key_id": key_id,
        "signature": base64.b64encode(signature).decode("ascii"),
        "signed_at": signed.isoformat(),
    }
    return result


def record_delegation_revocation(
    client: Any,
    event: dict[str, Any],
    *,
    owner_public_key: str,
    owner_subject: str,
    owner_key_id: str,
) -> None:
    """Append an owner-signed revocation event; never update/delete a delegation."""
    required = {"delegation_jti", "owner_subject", "reason", "revoked_at", "signature"}
    if not isinstance(event, dict) or set(event) != required:
        raise ValueError("revocation event fields are invalid")
    if event["owner_subject"] != owner_subject or not event["delegation_jti"] or not event["reason"]:
        raise ValueError("revocation event owner or content mismatch")
    public_key = _load_ed25519_public_key(owner_public_key)
    if _public_key_did(public_key) != owner_key_id:
        raise ValueError("revocation key ID must be the canonical did:key of the owner public key")
    if not isinstance(event["delegation_jti"], str) or not (8 <= len(event["delegation_jti"]) <= 128):
        raise ValueError("delegation_jti length is invalid")
    try:
        revoked_at = datetime.fromisoformat(str(event["revoked_at"]).replace("Z", "+00:00"))
        if revoked_at.tzinfo is None:
            raise ValueError("timezone required")
    except (TypeError, ValueError) as exc:
        raise ValueError("revoked_at must be timezone-aware ISO-8601") from exc
    signable = {
        "domain_separator": "authichain-si-delegation-revocation/1",
        "delegation_jti": event["delegation_jti"],
        "owner_subject": event["owner_subject"],
        "reason": event["reason"],
        "revoked_at": event["revoked_at"],
    }
    if not _verify_ed25519(public_key, signable, str(event["signature"])):
        raise ValueError("owner signature on delegation revocation is invalid")
    digest = sha256_digest(signable)
    try:
        client.table("si_delegation_revocations").insert({
            "delegation_jti": event["delegation_jti"],
            "owner_subject": owner_subject,
            "owner_key_id": owner_key_id,
            "owner_signature": event["signature"],
            "revoked_at": event["revoked_at"],
            "reason": event["reason"],
            "revocation_digest": digest,
        }).execute()
    except Exception as exc:
        raise SIProductionRuntimeUnavailable(
            "signed delegation revocation could not be committed"
        ) from exc


class SupabaseReplayStore(ReplayStore):
    """Atomic, cross-process replay consumption using a unique Postgres key."""

    def __init__(self, client: Any):
        self.client = client

    def consume(self, key: str) -> bool:
        replay_key = "sha256:" + hashlib.sha256(key.encode("utf-8")).hexdigest()
        try:
            try:
                replay_fields = json.loads(key)
                task_id = str(replay_fields["task_id"])
                delegation_jti = str(replay_fields["jti"])
            except (json.JSONDecodeError, KeyError, TypeError):
                raise SIProductionRuntimeUnavailable("malformed canonical SI replay key")
            self.client.table("si_task_nonces").insert({
                "replay_key": replay_key,
                "task_id": task_id[:128],
                "delegation_jti": delegation_jti[:128],
                "replay_digest": sha256_digest({"replay_key": replay_key}),
            }).execute()
            return True
        except Exception as exc:
            detail = f"{getattr(exc, 'code', '')} {exc}".lower()
            if "23505" in detail or "duplicate key" in detail or "unique constraint" in detail:
                return False
            raise SIProductionRuntimeUnavailable(
                "authoritative replay store unavailable; execution refused"
            ) from exc


class SupabaseAuditRecorder(AuditRecorder):
    """Append to AuthiChain's DB-sealed, hash-chained agent_action_receipts."""

    def __init__(self, client: Any):
        self.client = client

    def append(self, receipt: EvidenceReceipt) -> EvidenceReceipt:
        verdict = {
            "executed": "executed",
            "failed": "failed",
            "denied": "abstained",
        }.get(receipt.status, "abstained")
        row = {
            "bot": "AgentZ",
            "action_type": f"SI:{receipt.operation}",
            "target": receipt.target,
            "verdict": verdict,
            "candidates": [],
            "chosen": {
                "task_id": receipt.task_id,
                "decision_id": receipt.decision_id,
                "started_at": receipt.started_at,
                "finished_at": receipt.finished_at,
                "action_digest": receipt.action_digest,
                "result_digest": receipt.result_digest,
                "error_type": receipt.error_type,
                "evidence": receipt.evidence,
            },
            "checks": {
                "policy_version": "si-policy-v1",
                "principal": receipt.principal,
                "agent": receipt.agent,
                "status": receipt.status,
            },
            "rationale": f"SI ExecutionBroker: {receipt.status}",
            "external_ref": receipt.task_id,
            "decided_at": receipt.finished_at,
        }
        try:
            response = (
                self.client.table("agent_action_receipts")
                .insert(row)
                .select("id,prev_sha256,receipt_sha256")
                .single()
                .execute()
            )
            data = getattr(response, "data", None)
            if not isinstance(data, dict) or not data.get("receipt_sha256"):
                raise RuntimeError("database did not return a sealed SI receipt")
            receipt.receipt_digest = "sha256:" + str(data["receipt_sha256"])
            receipt.evidence.append({
                "kind": "authichain_hash_chained_receipt",
                "receipt_id": str(data.get("id")),
                "prev_sha256": data.get("prev_sha256"),
                "receipt_sha256": data["receipt_sha256"],
            })
            return receipt
        except Exception as exc:
            raise SIProductionRuntimeUnavailable(
                "AuthiChain receipt sink unavailable; execution cannot be certified"
            ) from exc


class SIProductionRuntime:
    def __init__(
        self,
        *,
        broker: ExecutionBroker,
        actor: dict[str, str],
        client: Any,
        appraisal_verifier: Callable[[dict[str, Any], str, str, str, str | None], bool],
    ):
        self.broker = broker
        self.actor = dict(actor)
        self.client = client
        self._appraisal_verifier = appraisal_verifier

    def verify_plan_appraisal(
        self, plan, step, envelope, appraisal_records, request_digest: str
    ) -> bool:
        appraisal = envelope.get("si_appraisal")
        if not isinstance(appraisal, dict):
            return False
        if appraisal not in appraisal_records:
            return False
        if (
            envelope.get("reasoning_plan_digest") != plan.plan_digest
            or appraisal.get("plan_digest") != plan.plan_digest
            or appraisal.get("request_digest") != request_digest
            or not set(step.get("evidence_refs", [])).issubset(set(appraisal.get("evidence_refs", [])))
        ):
            return False
        return self._appraisal_verifier(
            envelope, step["operation"], step["target"], step["mode"], request_digest
        ) is True

    def verify_dependency_receipt(
        self, dependency_step_id: str, completed_receipts: list[dict[str, Any]], plan_digest: str
    ) -> bool:
        candidates = [
            item for item in completed_receipts
            if item.get("step_id") == dependency_step_id
            and item.get("plan_digest") == plan_digest
        ]
        if len(candidates) != 1:
            return False
        candidate = candidates[0]
        try:
            response = (
                self.client.table("agent_action_receipts")
                .select("id,receipt_sha256,verdict,chosen")
                .eq("id", candidate["receipt_id"])
                .single()
                .execute()
            )
            row = getattr(response, "data", None)
            if not isinstance(row, dict):
                return False
            if (
                str(row.get("id")) != str(candidate["receipt_id"])
                or row.get("receipt_sha256") != candidate.get("receipt_sha256")
                or row.get("verdict") != "executed"
            ):
                return False
            chosen = row.get("chosen") or {}
            evidence = chosen.get("evidence") or []
            plan_record = any(
                isinstance(item, dict)
                and item.get("kind") == "si_reasoning_plan"
                and item.get("plan_digest") == plan_digest
                and item.get("step_id") == dependency_step_id
                for item in evidence
            )
            result_record = any(
                isinstance(item, dict)
                and item.get("kind") == "si_action_result"
                and item.get("status") == "ok"
                for item in evidence
            )
            return bool(plan_record and result_record and chosen.get("result_digest"))
        except Exception as exc:
            raise SIProductionRuntimeUnavailable(
                "dependency receipt store unavailable; dependent step refused"
            ) from exc

    def execute_reasoning_step(
        self,
        plan,
        step_id: str,
        envelope: dict[str, Any],
        action: Callable[..., Any],
        **kwargs,
    ):
        from agentz.core.si_reasoner import SIExecutionAdapter

        adapter = SIExecutionAdapter(
            self.broker,
            self.actor,
            dependency_verifier=lambda dependency, receipts: self.verify_dependency_receipt(
                dependency, receipts, plan.plan_digest
            ),
            appraisal_verifier=self.verify_plan_appraisal,
        )
        return adapter.execute_step(plan, step_id, envelope, action, **kwargs)

    def execute(
        self,
        envelope: dict[str, Any],
        *,
        operation: str,
        target: str,
        mode: str,
        action: Callable[[], Any],
        estimated_cost_usd: float = 0.0,
        payment: bool = False,
        approval_reference: str | None = None,
        request_digest: str | None = None,
        evidence: list[dict[str, Any]] | None = None,
    ):
        return self.broker.execute(
            envelope,
            operation=operation,
            target=target,
            mode=mode,
            actor=self.actor,
            action=action,
            estimated_cost_usd=estimated_cost_usd,
            payment=payment,
            approval_reference=approval_reference,
            request_digest=request_digest,
            evidence=evidence,
        )


def build_production_runtime(*, allow_inprocess_for_tests: bool = False) -> SIProductionRuntime:
    """Build the in-process reference runtime only for tests; production requires a remote broker."""
    if not allow_inprocess_for_tests:
        raise SIProductionRuntimeUnavailable(
            "in-process SI broker is reference-only; production requires the separate AuthiChain remote broker"
        )
    from supabase import create_client

    owner_subject = os.environ.get("SI_OWNER_SUBJECT", "").strip()
    owner_issuer = os.environ.get("SI_OWNER_ISSUER", "").strip()
    owner_key_id = os.environ.get("SI_OWNER_KEY_ID", "").strip()
    owner_key_raw = os.environ.get("SI_OWNER_PUBLIC_KEY", "").strip()
    audience = os.environ.get("SI_AUDIENCE", "agentz").strip()
    supabase_url = os.environ.get("SUPABASE_URL", "").strip()
    service_key = (
        os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
        or os.environ.get("SUPABASE_SERVICE_KEY", "").strip()
    )
    required = {
        "SI_OWNER_SUBJECT": owner_subject,
        "SI_OWNER_ISSUER": owner_issuer,
        "SI_OWNER_KEY_ID": owner_key_id,
        "SI_OWNER_PUBLIC_KEY": owner_key_raw,
        "SUPABASE_URL": supabase_url,
        "SUPABASE_SERVICE_ROLE_KEY": service_key,
    }
    missing = [name for name, value in required.items() if not value]
    if missing:
        raise SIProductionRuntimeUnavailable(
            "missing authoritative SI runtime configuration: " + ", ".join(missing)
        )
    try:
        owner_public_key = _load_ed25519_public_key(owner_key_raw)
        if not _owner_key_matches_pin(owner_public_key):
            raise ValueError("SI_OWNER_PUBLIC_KEY does not match the pinned owner fingerprint")
        if _public_key_did(owner_public_key) != owner_key_id:
            raise ValueError("SI_OWNER_KEY_ID must be the canonical did:key of SI_OWNER_PUBLIC_KEY")
        client = create_client(supabase_url, service_key)
    except Exception as exc:
        raise SIProductionRuntimeUnavailable("SI authority key or Supabase client invalid") from exc

    try:
        # Fail before dispatch if replay, revocation, or receipt authority is
        # absent or inaccessible. Empty tables are valid; schema/access errors are not.
        client.table("si_task_nonces").select("replay_key").limit(1).execute()
        client.table("si_delegation_revocations").select("delegation_jti").limit(1).execute()
        client.table("agent_action_receipts").select(
            "id,prev_sha256,receipt_sha256"
        ).limit(1).execute()
    except Exception as exc:
        raise SIProductionRuntimeUnavailable(
            "SI authority tables unavailable; apply and verify the SI authority migration first"
        ) from exc

    def owner_signature_valid(task: dict[str, Any]) -> bool:
        proof = task.get("owner_signature")
        principal = task.get("requesting_principal", {})
        if not isinstance(proof, dict):
            return False
        if proof.get("algorithm") != "Ed25519" or proof.get("key_id") != owner_key_id:
            return False
        plan_digest = task.get("reasoning_plan_digest")
        if not isinstance(plan_digest, str) or not plan_digest.startswith("sha256:") or len(plan_digest) != 71:
            return False
        if principal.get("subject") != owner_subject:
            return False
        if principal.get("issuer") != owner_issuer or principal.get("key_id") != owner_key_id:
            return False
        try:
            signed_at = datetime.fromisoformat(str(proof.get("signed_at", "")).replace("Z", "+00:00"))
            issued = datetime.fromisoformat(str(task["issued_at"]).replace("Z", "+00:00"))
            expires = datetime.fromisoformat(str(task["expires_at"]).replace("Z", "+00:00"))
            if signed_at.tzinfo is None or issued.tzinfo is None or expires.tzinfo is None:
                return False
            if signed_at < issued or signed_at >= expires:
                return False
        except (KeyError, TypeError, ValueError):
            return False
        return _verify_ed25519(
            owner_public_key,
            owner_signable_envelope(task),
            str(proof.get("signature", "")),
        )

    def principal_trusted(identity: dict[str, Any]) -> bool:
        if (
            identity.get("subject") == owner_subject
            and identity.get("issuer") == owner_issuer
            and identity.get("key_id") == owner_key_id
            and identity.get("audience") == audience
        ):
            return True
        if (
            identity.get("subject") != AGENT_ID
            or identity.get("key_id") != DID_KEY
            or identity.get("issuer") != DID_WEB
            or identity.get("audience") != audience
        ):
            return False
        status = identity_status()
        return (
            status.get("can_sign_as_self") is True
            and status.get("trusts_own_signatures") is True
            and status.get("did_key") == DID_KEY
        )

    def delegation_active(link: dict[str, Any]) -> bool:
        try:
            result = (
                client.table("si_delegation_revocations")
                .select("delegation_jti")
                .eq("delegation_jti", str(link["jti"]))
                .limit(1)
                .execute()
            )
            return not bool(getattr(result, "data", None))
        except Exception as exc:
            raise SIProductionRuntimeUnavailable(
                "delegation revocation registry unavailable"
            ) from exc

    def approval_valid(reference: str, task: dict[str, Any]) -> bool:
        approval = task.get("human_approval", {})
        return (
            owner_signature_valid(task)
            and isinstance(reference, str)
            and bool(reference.strip())
            and reference == approval.get("approval_reference")
        )

    appraisal_raw = os.environ.get("SI_APPRAISAL_PUBLIC_KEY", "").strip()
    appraisal_key_id = os.environ.get("SI_APPRAISAL_KEY_ID", "").strip()
    appraiser_subject = os.environ.get("SI_APPRAISER_SUBJECT", "").strip()
    appraisal_public_key = None
    if appraisal_raw and appraisal_key_id and appraiser_subject:
        try:
            appraisal_public_key = _load_ed25519_public_key(appraisal_raw)
        except Exception:
            appraisal_public_key = None

    def appraisal_valid(
        task: dict[str, Any],
        operation: str,
        target: str,
        mode: str,
        request_digest: str | None,
    ) -> bool:
        if appraisal_public_key is None or appraisal_key_id in {owner_key_id, DID_KEY}:
            return False
        if appraiser_subject in {owner_subject, AGENT_ID}:
            return False
        if _public_key_did(appraisal_public_key) != appraisal_key_id:
            return False
        appraisal = task.get("si_appraisal")
        if not isinstance(appraisal, dict):
            return False
        if (
            appraisal.get("key_id") != appraisal_key_id
            or appraisal.get("appraiser_subject") != appraiser_subject
            or appraisal.get("task_id") != task.get("task_id")
            or appraisal.get("operation") != operation
            or appraisal.get("target") != target
            or appraisal.get("mode") != mode
            or appraisal.get("request_digest") != request_digest
            or appraisal.get("plan_digest") != task.get("reasoning_plan_digest")
            or appraisal.get("verdict") != "APPROVED"
            or not isinstance(appraisal.get("evidence_refs"), list)
            or not appraisal.get("evidence_refs")
        ):
            return False
        signature = str(appraisal.get("signature", ""))
        signable = appraisal_signable_payload(appraisal)
        try:
            appraised_at = datetime.fromisoformat(
                str(appraisal.get("appraised_at", "")).replace("Z", "+00:00")
            )
            issued = datetime.fromisoformat(str(task["issued_at"]).replace("Z", "+00:00"))
            expires = datetime.fromisoformat(str(task["expires_at"]).replace("Z", "+00:00"))
            if appraised_at.tzinfo is None or not (issued <= appraised_at < expires):
                return False
        except (KeyError, TypeError, ValueError):
            return False
        return _verify_ed25519(appraisal_public_key, signable, signature)

    evaluator = PolicyEvaluator(
        audience,
        principal_trusted=principal_trusted,
        delegation_active=delegation_active,
        approval_valid=approval_valid,
        task_authorized=owner_signature_valid,
        appraisal_valid=appraisal_valid,
        policy_version="si-policy-v1",
    )
    broker = ExecutionBroker(
        evaluator,
        SupabaseReplayStore(client),
        SupabaseAuditRecorder(client),
    )
    agent_status = identity_status()
    if (
        agent_status.get("can_sign_as_self") is not True
        or agent_status.get("trusts_own_signatures") is not True
    ):
        raise SIProductionRuntimeUnavailable(
            "AgentZ signing-key possession is not proven against the published DID"
        )
    actor = {
        "issuer": DID_WEB,
        "subject": AGENT_ID,
        "audience": audience,
        "key_id": DID_KEY,
    }
    return SIProductionRuntime(
        broker=broker,
        actor=actor,
        client=client,
        appraisal_verifier=appraisal_valid,
    )


@lru_cache(maxsize=1)
def get_production_runtime():
    """Build the remote authority client; in-process service-role runtime is test-only."""
    from agentz.core.si_remote_broker import build_remote_production_runtime
    return build_remote_production_runtime()
