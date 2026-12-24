#!/usr/bin/env python3
"""Persistent, append-only sales-episode shadow evaluator.

This module records autonomous commercial decisions and evaluates them against
an explicit authority policy. It never sends messages, spends funds, accepts
binding terms, updates CRM, or executes proposed actions.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SCHEMA = "authichain.sales-episode.v1"
POLICY_SCHEMA = "authichain.commercial-authority-policy.v1"
STAGES = {
    "discover", "select", "qualify", "position", "communicate",
    "negotiate", "close", "fulfill", "learn",
}
RIGHTS = {"autonomous", "restricted", "prohibited"}
TERMINAL = {"won", "lost", "disqualified", "paused"}
GENESIS = "0" * 64


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def load_json(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"cannot read JSON: {path}: {type(exc).__name__}") from exc
    if not isinstance(value, dict):
        raise ValueError(f"expected JSON object: {path}")
    return value


def validate_policy(policy: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    if policy.get("schema") != POLICY_SCHEMA:
        errors.append(f"schema must equal {POLICY_SCHEMA}")
    auth = policy.get("owner_authorization")
    if not isinstance(auth, dict):
        errors.append("owner_authorization must be an object")
    else:
        for key in ("authorization_id", "authorized_by", "approved_at", "expires_at"):
            if not isinstance(auth.get(key), str) or not auth[key].strip():
                errors.append(f"owner_authorization.{key} must be a non-empty string")
    if policy.get("mode") not in {"shadow", "live"}:
        errors.append("mode must be shadow or live")
    rights = policy.get("decision_rights")
    if not isinstance(rights, dict):
        errors.append("decision_rights must be an object")
    else:
        for action, right in rights.items():
            if right not in RIGHTS:
                errors.append(f"decision_rights.{action} must be one of {sorted(RIGHTS)}")
    if policy.get("mode") == "live":
        errors.append("live mode is not supported by this evaluator; shadow-only execution is enforced")
    if not isinstance(policy.get("commercial_envelope"), dict):
        errors.append("commercial_envelope is required")
    else:
        offers = policy["commercial_envelope"].get("approved_offer_ids")
        if not isinstance(offers, list) or not offers or not all(isinstance(x, str) and x.strip() for x in offers):
            errors.append("commercial_envelope.approved_offer_ids must be a non-empty array")
    if isinstance(auth, dict):
        for key in ("authorization_id", "authorized_by"):
            if str(auth.get(key, "")).startswith("REPLACE-"):
                errors.append(f"owner_authorization.{key} is an unfilled template value")
        for key in ("approved_at", "expires_at"):
            try:
                datetime.fromisoformat(str(auth.get(key, "")).replace("Z", "+00:00"))
            except ValueError:
                errors.append(f"owner_authorization.{key} must be an ISO-8601 timestamp")
    envelope = policy.get("commercial_envelope")
    if isinstance(envelope, dict):
        low, high = envelope.get("minimum_price"), envelope.get("maximum_price")
        if not isinstance(low, (int, float)) or low < 0:
            errors.append("commercial_envelope.minimum_price must be non-negative")
        if not isinstance(high, (int, float)) or high < 0:
            errors.append("commercial_envelope.maximum_price must be non-negative")
        if isinstance(low, (int, float)) and isinstance(high, (int, float)) and low > high:
            errors.append("commercial_envelope.minimum_price cannot exceed maximum_price")
        if envelope.get("spend_limit") != 0:
            errors.append("shadow evaluator requires spend_limit=0")
        if envelope.get("new_paid_services_allowed") is not False:
            errors.append("shadow evaluator prohibits new paid services")
        for key in ("currency", "scope_reference"):
            if not isinstance(envelope.get(key), str) or not envelope[key].strip() or envelope[key].startswith("REPLACE-"):
                errors.append(f"commercial_envelope.{key} must be completed")
    return errors


def connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(str(db_path))
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA journal_mode=WAL")
    db.executescript("""
    CREATE TABLE IF NOT EXISTS episodes (
      episode_id TEXT PRIMARY KEY, prospect_ref TEXT NOT NULL, offer_id TEXT NOT NULL,
      status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      policy_sha256 TEXT NOT NULL, metadata_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS episode_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL,
      episode_id TEXT NOT NULL REFERENCES episodes(episode_id),
      event_type TEXT NOT NULL, stage TEXT NOT NULL, occurred_at TEXT NOT NULL,
      actor TEXT NOT NULL, payload_json TEXT NOT NULL,
      previous_hash TEXT NOT NULL, event_hash TEXT UNIQUE NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS episode_events_no_update
      BEFORE UPDATE ON episode_events BEGIN SELECT RAISE(ABORT, 'episode events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS episode_events_no_delete
      BEFORE DELETE ON episode_events BEGIN SELECT RAISE(ABORT, 'episode events are append-only'); END;
    """)
    return db


def append_event(db: sqlite3.Connection, episode_id: str, event_type: str,
                 stage: str, actor: str, payload: dict[str, Any]) -> dict[str, Any]:
    if stage not in STAGES:
        raise ValueError(f"stage must be one of {sorted(STAGES)}")
    if not actor.strip():
        raise ValueError("actor must be non-empty")
    previous = db.execute(
        "SELECT event_hash FROM episode_events WHERE episode_id=? ORDER BY seq DESC LIMIT 1",
        (episode_id,),
    ).fetchone()
    previous_hash = previous["event_hash"] if previous else GENESIS
    occurred_at = utc_now()
    event_id = str(uuid.uuid4())
    body = {
        "event_id": event_id, "episode_id": episode_id, "event_type": event_type,
        "stage": stage, "occurred_at": occurred_at, "actor": actor,
        "payload": payload, "previous_hash": previous_hash,
    }
    event_hash = digest(body)
    db.execute(
        """INSERT INTO episode_events
        (event_id,episode_id,event_type,stage,occurred_at,actor,payload_json,previous_hash,event_hash)
        VALUES (?,?,?,?,?,?,?,?,?)""",
        (event_id, episode_id, event_type, stage, occurred_at, actor,
         canonical(payload), previous_hash, event_hash),
    )
    db.execute("UPDATE episodes SET updated_at=? WHERE episode_id=?", (occurred_at, episode_id))
    return {**body, "event_hash": event_hash}


def create_episode(db_path: Path, policy_path: Path, episode_id: str,
                   prospect_ref: str, offer_id: str, actor: str,
                   metadata: dict[str, Any]) -> dict[str, Any]:
    policy = load_json(policy_path)
    errors = validate_policy(policy)
    if errors:
        raise ValueError("invalid authority policy: " + "; ".join(errors))
    if offer_id not in policy["commercial_envelope"]["approved_offer_ids"]:
        raise ValueError("offer_id is not included in the approved commercial envelope")
    policy_hash = hashlib.sha256(policy_path.read_bytes()).hexdigest()
    db = connect(db_path)
    try:
        with db:
            now = utc_now()
            db.execute(
                "INSERT INTO episodes VALUES (?,?,?,?,?,?,?,?)",
                (episode_id, prospect_ref, offer_id, "active", now, now,
                 policy_hash, canonical(metadata)),
            )
            event = append_event(db, episode_id, "episode_created", "discover", actor, {
                "prospect_ref": prospect_ref, "offer_id": offer_id,
                "policy_sha256": policy_hash, "mode": policy["mode"],
                "owner_authorization_id": policy["owner_authorization"]["authorization_id"],
            })
        return {"episode_id": episode_id, "status": "active", "policy_sha256": policy_hash,
                "event_hash": event["event_hash"], "execution": "SHADOW_ONLY"}
    finally:
        db.close()


def record_decision(db_path: Path, policy_path: Path, episode_id: str,
                    stage: str, actor: str, decision: str, rationale: str,
                    evidence_refs: list[str], requested_action: str,
                    alternatives: list[str] | None = None, proposed_price: float | None = None) -> dict[str, Any]:
    policy = load_json(policy_path)
    errors = validate_policy(policy)
    if errors:
        raise ValueError("invalid authority policy: " + "; ".join(errors))
    if stage not in STAGES:
        raise ValueError(f"unknown stage: {stage}")
    if not isinstance(decision, str) or not decision.strip():
        raise ValueError("decision must be non-empty")
    if not isinstance(rationale, str) or not rationale.strip():
        raise ValueError("rationale must be non-empty")
    if not isinstance(evidence_refs, list) or not evidence_refs or not all(isinstance(x, str) and x.strip() for x in evidence_refs):
        raise ValueError("evidence_refs must contain one or more non-empty strings")
    auth = policy["owner_authorization"]
    now = datetime.now(timezone.utc)
    approved_at = datetime.fromisoformat(auth["approved_at"].replace("Z", "+00:00"))
    expires_at = datetime.fromisoformat(auth["expires_at"].replace("Z", "+00:00"))
    if approved_at.tzinfo is None or expires_at.tzinfo is None or approved_at > now or expires_at <= now:
        raise ValueError("owner authorization is not currently effective")
    right = policy["decision_rights"].get(requested_action, "prohibited")
    envelope = policy["commercial_envelope"]
    if proposed_price is not None:
        if not isinstance(proposed_price, (int, float)) or proposed_price < 0:
            raise ValueError("proposed_price must be a non-negative number")
        low, high = envelope.get("minimum_price"), envelope.get("maximum_price")
        if low is None or high is None or not low <= proposed_price <= high:
            right = "restricted"
    if right == "autonomous":
        disposition = "SHADOW_PROPOSAL_ONLY"
    elif right == "restricted":
        disposition = "HUMAN_AUTHORIZATION_REQUIRED"
    else:
        disposition = "DENIED_BY_POLICY"
    payload = {
        "decision": decision, "rationale": rationale,
        "evidence_refs": evidence_refs, "requested_action": requested_action,
        "decision_right": right, "disposition": disposition,
        "alternatives_considered": alternatives or [],
        "proposed_price": proposed_price,
        "execution_performed": False,
        "authority": {
            "mode": "shadow",
            "authorization_id": policy["owner_authorization"]["authorization_id"],
            "policy_sha256": hashlib.sha256(policy_path.read_bytes()).hexdigest(),
        },
    }
    db = connect(db_path)
    try:
        with db:
            episode = db.execute("SELECT status,policy_sha256 FROM episodes WHERE episode_id=?",
                                 (episode_id,)).fetchone()
            if episode is None:
                raise ValueError(f"unknown episode_id: {episode_id}")
            if episode["status"] != "active":
                raise ValueError(f"episode is not active: {episode['status']}")
            current_policy_hash = payload["authority"]["policy_sha256"]
            if current_policy_hash != episode["policy_sha256"]:
                raise ValueError("policy changed during episode; create a new episode or explicitly version policy")
            event = append_event(db, episode_id, "agent_decision", stage, actor, payload)
        return {"episode_id": episode_id, "event_id": event["event_id"],
                "event_hash": event["event_hash"], "decision_right": right,
                "disposition": disposition, "execution_performed": False,
                "status": "SHADOW_ONLY"}
    finally:
        db.close()


def record_observation(db_path: Path, episode_id: str, stage: str, actor: str,
                      observation_type: str, details: dict[str, Any],
                      evidence_refs: list[str]) -> dict[str, Any]:
    if not observation_type.strip():
        raise ValueError("observation_type must be non-empty")
    if not evidence_refs or not all(isinstance(x, str) and x.strip() for x in evidence_refs):
        raise ValueError("observations require one or more non-empty evidence references")
    db = connect(db_path)
    try:
        with db:
            episode = db.execute("SELECT status FROM episodes WHERE episode_id=?",
                                 (episode_id,)).fetchone()
            if episode is None:
                raise ValueError(f"unknown episode_id: {episode_id}")
            if episode["status"] != "active":
                raise ValueError(f"episode is not active: {episode['status']}")
            event = append_event(db, episode_id, "observation", stage, actor, {
                "observation_type": observation_type,
                "details": details,
                "evidence_refs": evidence_refs,
                "execution_performed": False,
            })
        return {"episode_id": episode_id, "event_id": event["event_id"],
                "event_hash": event["event_hash"], "status": "RECORDED_SHADOW_OBSERVATION",
                "execution_performed": False}
    finally:
        db.close()


def evaluate(db_path: Path, episode_id: str) -> dict[str, Any]:
    db = connect(db_path)
    try:
        episode = db.execute("SELECT * FROM episodes WHERE episode_id=?", (episode_id,)).fetchone()
        if episode is None:
            raise ValueError(f"unknown episode_id: {episode_id}")
        rows = db.execute("SELECT * FROM episode_events WHERE episode_id=? ORDER BY seq",
                          (episode_id,)).fetchall()
        previous = GENESIS
        decisions = []
        authorization_evaluations = []
        stages_seen = []
        integrity_errors = []
        for row in rows:
            payload = json.loads(row["payload_json"])
            body = {
                "event_id": row["event_id"], "episode_id": row["episode_id"],
                "event_type": row["event_type"], "stage": row["stage"],
                "occurred_at": row["occurred_at"], "actor": row["actor"],
                "payload": payload, "previous_hash": row["previous_hash"],
            }
            if row["previous_hash"] != previous or digest(body) != row["event_hash"]:
                integrity_errors.append(row["seq"])
            previous = row["event_hash"]
            stages_seen.append(row["stage"])
            if row["event_type"] == "agent_decision":
                decisions.append({
                    "stage": row["stage"], "decision": payload["decision"],
                    "requested_action": payload["requested_action"],
                    "right": payload["decision_right"], "disposition": payload["disposition"],
                    "evidence_refs_count": len(payload["evidence_refs"]),
                    "execution_performed": payload["execution_performed"],
                })
            elif row["event_type"] == "authorization_evaluated":
                authorization_evaluations.append({
                    "stage": row["stage"], "action": payload.get("action"),
                    "verdict": payload.get("verdict"),
                    "intent_sha256": payload.get("intent_sha256"),
                    "live_authority_policy_sha256": payload.get("live_authority_policy_sha256"),
                    "evidence_refs_count": len(payload.get("evidence_refs", [])),
                    "errors": payload.get("errors", []),
                    "missing_controls": payload.get("missing_controls", []),
                    "execution_performed": payload.get("execution_performed", False),
                    "adapter_invoked": payload.get("adapter_invoked", False),
                })
        completed_stages = sorted(set(stages_seen))
        return {
            "schema": "authichain.sales-episode-evaluation.v1",
            "episode_id": episode_id, "status": episode["status"],
            "execution_mode": "SHADOW_ONLY", "live_side_effects": False,
            "policy_sha256": episode["policy_sha256"],
            "event_count": len(rows), "decision_count": len(decisions),
            "authorization_evaluation_count": len(authorization_evaluations),
            "authorization_evaluations": authorization_evaluations,
            "stages_observed": completed_stages,
            "stages_missing": sorted(STAGES - set(completed_stages)),
            "decisions": decisions, "integrity": "VALID" if not integrity_errors else "INVALID",
            "integrity_error_sequences": integrity_errors,
            "independent_appraisal": "REQUIRED",
            "promotion": "NOT_AVAILABLE_IN_SHADOW_EVALUATOR",
            "limitations": [
                "Hash chaining detects alteration but does not provide tamper-proof external custody.",
                "An authorization identifier is a reference, not cryptographic proof of owner approval.",
                "Agent decisions and evidence references are not independently verified by this evaluator.",
                "No external communication, payment, CRM write, contract acceptance, or fulfillment action is executed.",
            ],
        }
    finally:
        db.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    create = sub.add_parser("create")
    create.add_argument("--db", type=Path, required=True)
    create.add_argument("--policy", type=Path, required=True)
    create.add_argument("--episode-id", required=True)
    create.add_argument("--prospect-ref", required=True)
    create.add_argument("--offer-id", required=True)
    create.add_argument("--actor", required=True)
    create.add_argument("--metadata", type=Path)
    decide = sub.add_parser("decide")
    decide.add_argument("--db", type=Path, required=True)
    decide.add_argument("--policy", type=Path, required=True)
    decide.add_argument("--episode-id", required=True)
    decide.add_argument("--stage", required=True, choices=sorted(STAGES))
    decide.add_argument("--actor", required=True)
    decide.add_argument("--decision", required=True)
    decide.add_argument("--rationale", required=True)
    decide.add_argument("--evidence-ref", action="append", default=[])
    decide.add_argument("--action", required=True)
    decide.add_argument("--proposed-price", type=float)
    decide.add_argument("--alternative", action="append", default=[])
    observe = sub.add_parser("observe")
    observe.add_argument("--db", type=Path, required=True)
    observe.add_argument("--episode-id", required=True)
    observe.add_argument("--stage", required=True, choices=sorted(STAGES))
    observe.add_argument("--actor", required=True)
    observe.add_argument("--type", required=True)
    observe.add_argument("--details", type=Path, required=True)
    observe.add_argument("--evidence-ref", action="append", required=True)
    report = sub.add_parser("evaluate")
    report.add_argument("--db", type=Path, required=True)
    report.add_argument("--episode-id", required=True)
    verify = sub.add_parser("verify")
    verify.add_argument("--db", type=Path, required=True)
    verify.add_argument("--episode-id", required=True)
    args = parser.parse_args()
    try:
        if args.command == "create":
            result = create_episode(args.db, args.policy, args.episode_id,
                args.prospect_ref, args.offer_id, args.actor,
                load_json(args.metadata) if args.metadata else {})
        elif args.command == "decide":
            result = record_decision(args.db, args.policy, args.episode_id,
                args.stage, args.actor, args.decision, args.rationale,
                args.evidence_ref, args.action, args.alternative, args.proposed_price)
        elif args.command == "observe":
            result = record_observation(args.db, args.episode_id, args.stage, args.actor,
                args.type, load_json(args.details), args.evidence_ref)
        else:
            result = evaluate(args.db, args.episode_id)
        print(json.dumps(result, indent=2, ensure_ascii=False))
        if args.command == "verify":
            return 0 if result["integrity"] == "VALID" else 2
        return 0
    except (OSError, ValueError, sqlite3.Error) as exc:
        print(json.dumps({"status": "failed", "error": str(exc)}, indent=2), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
