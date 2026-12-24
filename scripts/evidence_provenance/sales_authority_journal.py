#!/usr/bin/env python3
"""Journal authorization evaluations and define disabled commercial adapter contracts.

This module deliberately contains no adapter implementations or dispatcher.
Authorization results are appended to the existing sales-episode event chain.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Protocol, TypedDict

from scripts.evidence_provenance import live_authority_gate
from scripts.evidence_provenance.sales_episode import STAGES, append_event, connect

ADAPTER_EXECUTION_ENABLED = False


class AdapterReceipt(TypedDict, total=False):
    """Evidence returned by a future adapter after an independently authorized action."""
    adapter_id: str
    adapter_version: str
    idempotency_key: str
    external_receipt_ref: str
    provider_transaction_ref: str
    occurred_at: str
    request_sha256: str
    response_sha256: str
    before_image_sha256: str
    after_image_sha256: str
    rollback_receipt_ref: str


class MessageSendRequest(TypedDict):
    episode_id: str
    recipient_ref: str
    channel: str
    content_sha256: str
    idempotency_key: str
    policy_sha256: str
    evidence_refs: list[str]


class PaymentAcceptanceRequest(TypedDict):
    episode_id: str
    counterparty_ref: str
    amount: int
    currency: str
    provider_receipt_ref: str
    reconciliation_ref: str
    idempotency_key: str
    policy_sha256: str
    evidence_refs: list[str]


class BindingTermsAcceptanceRequest(TypedDict):
    episode_id: str
    counterparty_ref: str
    legal_entity_ref: str
    representative_authority_ref: str
    terms_sha256: str
    signature_evidence_ref: str
    scope_sha256: str
    amount: int
    currency: str
    idempotency_key: str
    policy_sha256: str
    evidence_refs: list[str]


class ProductionRecordWriteRequest(TypedDict):
    episode_id: str
    record_ref: str
    record_type: str
    change_set_sha256: str
    preimage_sha256: str
    validated_event_ref: str
    rollback_plan_ref: str
    rollback_test_ref: str
    idempotency_key: str
    policy_sha256: str
    evidence_refs: list[str]
    change_set: dict[str, Any]


class MessageAdapter(Protocol):
    """Future least-privilege message transport; no implementation ships here."""
    def send(self, request: MessageSendRequest) -> AdapterReceipt: ...


class PaymentAdapter(Protocol):
    """Future receipt reconciliation/ledger adapter; must never infer settlement from checkout."""
    def accept_reconciled_payment(self, request: PaymentAcceptanceRequest) -> AdapterReceipt: ...


class BindingTermsAdapter(Protocol):
    """Future adapter records acceptance of already signed, verified terms; it does not forge signatures."""
    def accept_signed_terms(self, request: BindingTermsAcceptanceRequest) -> AdapterReceipt: ...


class ProductionRecordAdapter(Protocol):
    """Future narrowly scoped writer with idempotency and tested compensation/rollback."""
    def apply_validated_change(self, request: ProductionRecordWriteRequest) -> AdapterReceipt: ...


def assert_live_execution_disabled() -> None:
    """Fail closed unless a separately reviewed release changes this code flag."""
    if not ADAPTER_EXECUTION_ENABLED:
        raise RuntimeError(
            "LIVE_EXECUTION_DISABLED: independent verification and a separately "
            "approved release are required"
        )


def record_authorization_evaluation(
    db_path: Path,
    episode_id: str,
    stage: str,
    actor: str,
    action: str,
    intent: dict[str, Any],
    policy: dict[str, Any],
    *,
    owner_authorization_verifier=None,
    independent_appraiser=None,
    revocation_checker=None,
) -> dict[str, Any]:
    """Evaluate a proposed action and append its result to the episode's hash chain.

    Callbacks are verification-only. This function never calls an adapter and
    stores digests/references rather than message bodies or contract contents.
    """
    if stage not in STAGES:
        raise ValueError(f"stage must be one of {sorted(STAGES)}")
    if not isinstance(actor, str) or not actor.strip():
        raise ValueError("actor must be non-empty")
    if not isinstance(intent, dict):
        raise ValueError("intent must be an object")

    try:
        evaluation = live_authority_gate.authorize_intent(
            policy,
            action,
            intent,
            owner_authorization_verifier=owner_authorization_verifier,
            independent_appraiser=independent_appraiser,
            revocation_checker=revocation_checker,
        )
    except Exception as exc:
        # Callback/provider errors are not positive verification.
        evaluation = {
            "verdict": live_authority_gate.VERDICT_REVIEW,
            "missing_controls": ["verification callback failed: " + type(exc).__name__],
            "execution_performed": False,
        }

    policy_sha256 = live_authority_gate.sha256(policy)
    intent_sha256 = live_authority_gate.sha256({"action": action, "intent": intent})
    verdict = evaluation.get("verdict", live_authority_gate.VERDICT_DENY)
    owner_auth = policy.get("owner_authorization")
    authorization_id = owner_auth.get("authorization_id") if isinstance(owner_auth, dict) else None
    payload = {
        "action": action,
        "verdict": verdict,
        "decision": "authorization_evaluated",
        "rationale": "Fail-closed evaluation; result is not an execution token.",
        "intent_sha256": intent_sha256,
        "live_authority_policy_sha256": policy_sha256,
        "authorization_id": authorization_id,
        "idempotency_key": intent.get("idempotency_key"),
        "evidence_refs": intent.get("evidence_refs", []),
        "errors": evaluation.get("errors", []),
        "missing_controls": evaluation.get("missing_controls", []),
        "permit_candidate": verdict == live_authority_gate.VERDICT_CANDIDATE,
        "execution_performed": False,
        "adapter_invoked": False,
        "adapter_receipt_ref": None,
    }

    db = connect(db_path)
    try:
        db.execute("BEGIN IMMEDIATE")
        episode = db.execute(
            "SELECT status,policy_sha256 FROM episodes WHERE episode_id=?",
            (episode_id,),
        ).fetchone()
        if episode is None:
            raise ValueError(f"unknown episode_id: {episode_id}")
        if episode["status"] != "active":
            raise ValueError(f"episode is not active: {episode['status']}")
        payload["episode_policy_sha256"] = episode["policy_sha256"]

        idempotency_key = payload["idempotency_key"]
        if isinstance(idempotency_key, str) and idempotency_key.strip():
            previous_rows = db.execute(
                """SELECT event_id,event_hash,payload_json
                   FROM episode_events
                   WHERE episode_id=? AND event_type='authorization_evaluated'
                   ORDER BY seq""",
                (episode_id,),
            ).fetchall()
            for previous_row in previous_rows:
                previous_payload = json.loads(previous_row["payload_json"])
                if previous_payload.get("idempotency_key") == idempotency_key:
                    if previous_payload.get("intent_sha256") == intent_sha256:
                        db.commit()
                        return {
                            "episode_id": episode_id,
                            "event_id": previous_row["event_id"],
                            "event_hash": previous_row["event_hash"],
                            "action": action,
                            "verdict": previous_payload.get("verdict"),
                            "execution_performed": False,
                            "adapter_invoked": False,
                            "idempotent_replay": True,
                        }
                    payload["verdict"] = live_authority_gate.VERDICT_DENY
                    payload["permit_candidate"] = False
                    payload["errors"] = list(payload["errors"]) + [
                        "idempotency_key was already used for a different intent"
                    ]
                    break

        event = append_event(
            db, episode_id, "authorization_evaluated", stage, actor, payload
        )
        db.commit()
        return {
            "episode_id": episode_id,
            "event_id": event["event_id"],
            "event_hash": event["event_hash"],
            "action": action,
            "verdict": payload["verdict"],
            "execution_performed": False,
            "adapter_invoked": False,
            "idempotent_replay": False,
        }
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def authorization_event_summary(db_path: Path, episode_id: str) -> list[dict[str, Any]]:
    """Read authorization events from the persistent episode journal."""
    db = connect(db_path)
    try:
        rows = db.execute(
            """SELECT event_id,occurred_at,actor,stage,payload_json,previous_hash,event_hash
               FROM episode_events
               WHERE episode_id=? AND event_type='authorization_evaluated'
               ORDER BY seq""",
            (episode_id,),
        ).fetchall()
        return [
            {
                "event_id": row["event_id"],
                "occurred_at": row["occurred_at"],
                "actor": row["actor"],
                "stage": row["stage"],
                "payload": json.loads(row["payload_json"]),
                "previous_hash": row["previous_hash"],
                "event_hash": row["event_hash"],
            }
            for row in rows
        ]
    finally:
        db.close()


def append_dispatch_event(
    db_path: Path,
    episode_id: str,
    stage: str,
    actor: str,
    idempotency_key: str,
    intent_sha256: str,
    decision: str,
    details: dict[str, Any],
) -> dict[str, Any]:
    """Append a dispatcher decision to the same per-episode hash chain."""
    if stage not in STAGES:
        raise ValueError(f"stage must be one of {sorted(STAGES)}")
    if not isinstance(actor, str) or not actor.strip():
        raise ValueError("actor must be non-empty")
    if not isinstance(decision, str) or not decision.strip():
        raise ValueError("decision must be non-empty")
    if not isinstance(intent_sha256, str) or len(intent_sha256) != 64:
        raise ValueError("intent_sha256 must be a SHA-256 digest")

    db = connect(db_path)
    try:
        db.execute("BEGIN IMMEDIATE")
        episode = db.execute(
            "SELECT status FROM episodes WHERE episode_id=?", (episode_id,)
        ).fetchone()
        if episode is None:
            raise ValueError(f"unknown episode_id: {episode_id}")
        if episode["status"] != "active":
            raise ValueError(f"episode is not active: {episode['status']}")

        if isinstance(idempotency_key, str) and idempotency_key.strip():
            rows = db.execute(
                """SELECT event_id,event_hash,payload_json
                   FROM episode_events
                   WHERE episode_id=? AND event_type='dispatch_decided'
                   ORDER BY seq""",
                (episode_id,),
            ).fetchall()
            for row in rows:
                prior = json.loads(row["payload_json"])
                if prior.get("idempotency_key") == idempotency_key:
                    if prior.get("intent_sha256") != intent_sha256:
                        payload = {
                            "decision": "IDEMPOTENCY_CONFLICT_DENIED",
                            "idempotency_key": idempotency_key,
                            "intent_sha256": intent_sha256,
                            "prior_intent_sha256": prior.get("intent_sha256"),
                            "execution_performed": False,
                            "adapter_invoked": False,
                        }
                        event = append_event(
                            db, episode_id, "dispatch_decided", stage, actor, payload
                        )
                        db.commit()
                        return {
                            "event_id": event["event_id"],
                            "event_hash": event["event_hash"],
                            "decision": payload["decision"],
                            "idempotency_conflict": True,
                        }
                    if prior.get("decision") == decision:
                        db.commit()
                        return {
                            "event_id": row["event_id"],
                            "event_hash": row["event_hash"],
                            "decision": decision,
                            "idempotent_replay": True,
                        }

        payload = {
            "decision": decision,
            "idempotency_key": idempotency_key,
            "intent_sha256": intent_sha256,
            "details": details,
            "execution_performed": decision == "DISPATCH_COMPLETED",
            "adapter_invoked": bool(details.get("adapter_invoked", False)),
        }
        event = append_event(
            db, episode_id, "dispatch_decided", stage, actor, payload
        )
        db.commit()
        return {
            "event_id": event["event_id"],
            "event_hash": event["event_hash"],
            "decision": decision,
            "idempotent_replay": False,
        }
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
