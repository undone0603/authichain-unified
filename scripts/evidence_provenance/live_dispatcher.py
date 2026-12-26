"""Fail-closed callable dispatcher for sales-episode side effects.

Authorization evaluation is always journaled first. A permit candidate is not
an execution token. Dispatch additionally requires a separately signed,
intent-bound release and independent signature/revocation callbacks. Both
module-level release switches are false in the submitted implementation.
"""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from scripts.evidence_provenance import live_authority_gate
from scripts.evidence_provenance.sales_authority_journal import (
    ADAPTER_EXECUTION_ENABLED,
    ProductionRecordWriteRequest,
    append_dispatch_event,
    record_authorization_evaluation,
)
from scripts.evidence_provenance.supabase_authority_record_adapter import (
    ADAPTER_ID,
    ADAPTER_VERSION,
    SupabaseAuthorityRecordAdapter,
)

LIVE_DISPATCH_RELEASE_ENABLED = False
RELEASE_SCHEMA = "authichain.dispatch-release.v1"


def _parse_utc(value: Any) -> datetime:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("timestamp missing")
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("timestamp must include timezone")
    return parsed.astimezone(timezone.utc)


def _release_binding_errors(
    release: dict[str, Any],
    *,
    episode_id: str,
    intent_sha256: str,
    policy_sha256: str,
    idempotency_key: str,
) -> list[str]:
    errors: list[str] = []
    if release.get("schema") != RELEASE_SCHEMA:
        errors.append("release schema mismatch")
    if release.get("enabled") is not True:
        errors.append("release is not explicitly enabled")
    expected = {
        "action": "write_production_record",
        "adapter_id": ADAPTER_ID,
        "adapter_version": ADAPTER_VERSION,
        "episode_id": episode_id,
        "intent_sha256": intent_sha256,
        "policy_sha256": policy_sha256,
        "idempotency_key": idempotency_key,
    }
    for key, value in expected.items():
        if release.get(key) != value:
            errors.append(f"release {key} does not bind to this dispatch")
    for key in (
        "release_reference", "independent_review_reference", "signature_ref",
        "verification_key_ref", "revocation_check_ref", "nonce",
    ):
        value = release.get(key)
        if not isinstance(value, str) or not value.strip() or value.startswith("REPLACE-"):
            errors.append(f"release {key} is missing")
    try:
        issued = _parse_utc(release.get("issued_at"))
        expires = _parse_utc(release.get("expires_at"))
        now = datetime.now(timezone.utc)
        if issued > now or expires <= now or expires <= issued:
            errors.append("release is not currently effective")
    except (TypeError, ValueError):
        errors.append("release timestamps are invalid")
    return errors


def dispatch_production_record_change(
    *,
    db_path: Path,
    episode_id: str,
    stage: str,
    actor: str,
    policy: dict[str, Any],
    request: ProductionRecordWriteRequest,
    owner_authorization_verifier: Callable[..., bool] | None = None,
    independent_appraiser: Callable[..., bool] | None = None,
    revocation_checker: Callable[..., bool] | None = None,
    execution_release: dict[str, Any] | None = None,
    execution_release_verifier: Callable[..., bool] | None = None,
    execution_revocation_checker: Callable[..., bool] | None = None,
    adapter: SupabaseAuthorityRecordAdapter | None = None,
) -> dict[str, Any]:
    """Evaluate and journal a proposed DB write; never executes by default.

    A prior dispatch attempt for the same idempotency key is never retried
    automatically. An interrupted or uncertain attempt requires reconciliation.
    """
    intent = dict(request)
    evaluation = record_authorization_evaluation(
        db_path, episode_id, stage, actor, "write_production_record", intent, policy,
        owner_authorization_verifier=owner_authorization_verifier,
        independent_appraiser=independent_appraiser,
        revocation_checker=revocation_checker,
    )
    if evaluation.get("idempotent_replay"):
        return {**evaluation, "dispatch": "REPLAY_NOT_REEXECUTED"}

    intent_sha256 = live_authority_gate.sha256(
        {"action": "write_production_record", "intent": intent}
    )
    policy_sha256 = live_authority_gate.sha256(policy)
    idempotency_key = request.get("idempotency_key", "")

    preflight_errors = []
    if request.get("episode_id") != episode_id:
        preflight_errors.append("request episode_id does not match the journal episode")
    if request.get("policy_sha256") != live_authority_gate.sha256(policy):
        preflight_errors.append("request policy_sha256 does not match the active policy")
    if preflight_errors:
        event = append_dispatch_event(
            db_path, episode_id, stage, actor, idempotency_key, intent_sha256,
            "BLOCKED_INTENT_BINDING", {"errors": preflight_errors, "adapter_invoked": False},
        )
        return {**evaluation, "dispatch": "BLOCKED_INTENT_BINDING",
                "adapter_invoked": False, "errors": preflight_errors, "dispatch_event": event}

    if evaluation.get("verdict") != live_authority_gate.VERDICT_CANDIDATE:
        event = append_dispatch_event(
            db_path, episode_id, stage, actor, idempotency_key, intent_sha256,
            "BLOCKED_AUTHORIZATION", {"authorization_event_id": evaluation.get("event_id")},
        )
        return {**evaluation, "dispatch": "BLOCKED_AUTHORIZATION", "dispatch_event": event}

    if not ADAPTER_EXECUTION_ENABLED or not LIVE_DISPATCH_RELEASE_ENABLED:
        event = append_dispatch_event(
            db_path, episode_id, stage, actor, idempotency_key, intent_sha256,
            "BLOCKED_GLOBAL_RELEASE_DISABLED", {"adapter_invoked": False},
        )
        return {**evaluation, "dispatch": "BLOCKED_GLOBAL_RELEASE_DISABLED",
                "adapter_invoked": False, "dispatch_event": event}

    if not isinstance(execution_release, dict):
        release_errors = ["separate execution release is required"]
    else:
        release_errors = _release_binding_errors(
            execution_release, episode_id=episode_id, intent_sha256=intent_sha256,
            policy_sha256=policy_sha256, idempotency_key=idempotency_key,
        )
    if execution_release_verifier is None or execution_revocation_checker is None:
        release_errors.append("independent release signature and revocation callbacks are required")
    else:
        try:
            if execution_release_verifier(execution_release, {
                "episode_id": episode_id, "intent_sha256": intent_sha256,
                "policy_sha256": policy_sha256, "idempotency_key": idempotency_key,
                "adapter_id": ADAPTER_ID, "adapter_version": ADAPTER_VERSION,
            }) is not True:
                release_errors.append("execution release signature was not independently verified")
            if execution_revocation_checker(execution_release) is not True:
                release_errors.append("execution release revocation check did not pass")
        except Exception as exc:
            release_errors.append("execution release verification failed: " + type(exc).__name__)
    if release_errors:
        event = append_dispatch_event(
            db_path, episode_id, stage, actor, idempotency_key, intent_sha256,
            "BLOCKED_RELEASE_VERIFICATION", {"errors": release_errors, "adapter_invoked": False},
        )
        return {**evaluation, "dispatch": "BLOCKED_RELEASE_VERIFICATION",
                "adapter_invoked": False, "errors": release_errors, "dispatch_event": event}

    # Durable start marker precedes the external call. If the process dies
    # after the call, the idempotency key is held for manual reconciliation.
    started = append_dispatch_event(
        db_path, episode_id, stage, actor, idempotency_key, intent_sha256,
        "DISPATCH_STARTED", {"adapter_id": ADAPTER_ID, "adapter_version": ADAPTER_VERSION,
             "release_reference": execution_release.get("release_reference") if execution_release else None,
             "independent_review_reference": execution_release.get("independent_review_reference") if execution_release else None,
             "adapter_invoked": False},
    )
    adapter_call_started = False
    try:
        dispatch_request = dict(request)
        dispatch_request["authorization_event_ref"] = str(evaluation.get("event_id", ""))
        active_adapter = adapter or SupabaseAuthorityRecordAdapter.from_environment()
        adapter_call_started = True
        receipt = active_adapter.apply_validated_change(dispatch_request)
    except Exception as exc:
        failed = append_dispatch_event(
            db_path, episode_id, stage, actor, idempotency_key, intent_sha256,
            "DISPATCH_ERROR_REQUIRES_RECONCILIATION",
            {"error_type": type(exc).__name__, "adapter_invoked": adapter_call_started,
             "start_event_id": started.get("event_id")},
        )
        return {**evaluation, "dispatch": "ERROR_REQUIRES_RECONCILIATION",
                "adapter_invoked": adapter_call_started, "dispatch_event": failed}
    completed = append_dispatch_event(
        db_path, episode_id, stage, actor, idempotency_key, intent_sha256,
        "DISPATCH_COMPLETED", {"adapter_receipt": dict(receipt),
                               "start_event_id": started.get("event_id")},
    )
    return {**evaluation, "dispatch": "COMPLETED", "adapter_invoked": True,
            "adapter_receipt": dict(receipt), "dispatch_event": completed}
