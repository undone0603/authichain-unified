#!/usr/bin/env python3
"""Fail-closed authorization gate for future sales side effects.

This module validates an intent and returns a permit candidate only. It has no
network, messaging, payment, contract-signing, CRM, or production-write adapter.
A caller must persist the result in the sales-episode journal and obtain a
separate reviewed implementation before any side effect can exist.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Any, Callable

SCHEMA = "authichain.live-commercial-authority.v1"
ACTIONS = {
    "send_message",
    "accept_payment",
    "accept_binding_terms",
    "write_production_record",
}
VERDICT_DENY = "DENIED"
VERDICT_REVIEW = "INDEPENDENT_REVIEW_REQUIRED"
VERDICT_CANDIDATE = "PERMIT_CANDIDATE_NOT_EXECUTABLE"


def canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def sha256(value: Any) -> str:
    raw = value if isinstance(value, bytes) else canonical(value).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _utc(value: Any, field: str) -> datetime:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field} must be a non-empty ISO-8601 timestamp")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError(f"{field} must be an ISO-8601 timestamp") from exc
    if parsed.tzinfo is None:
        raise ValueError(f"{field} must include a timezone")
    return parsed.astimezone(timezone.utc)


def validate_policy(policy: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    if policy.get("schema") != SCHEMA:
        errors.append(f"schema must equal {SCHEMA}")
    enabled = policy.get("enabled")
    if not isinstance(enabled, bool):
        errors.append("enabled must be a boolean")
    if enabled is True:
        activation = policy.get("activation")
        if not isinstance(activation, dict):
            errors.append("enabled policy requires a separately reviewed activation object")
        else:
            for key in ("activation_reference", "activated_by", "activated_at", "independent_review_reference"):
                value = activation.get(key)
                if not isinstance(value, str) or not value.strip() or value.startswith("REPLACE-"):
                    errors.append(f"activation.{key} must be completed")
    auth = policy.get("owner_authorization")
    required_auth = (
        "authorization_id", "authorized_by", "approved_at", "expires_at",
        "signature_ref", "verification_key_ref", "revocation_check_ref",
    )
    if not isinstance(auth, dict):
        errors.append("owner_authorization must be an object")
    else:
        for key in required_auth:
            value = auth.get(key)
            if not isinstance(value, str) or not value.strip() or value.startswith("REPLACE-"):
                errors.append(f"owner_authorization.{key} must be completed")
    envelope = policy.get("commercial_envelope")
    if not isinstance(envelope, dict):
        errors.append("commercial_envelope must be an object")
    else:
        if envelope.get("currency") != "USD":
            errors.append("initial commercial envelope currency must be USD")
        if envelope.get("minimum_price") != 250 or envelope.get("maximum_price") != 250:
            errors.append("initial commercial envelope must be exactly USD 250")
        if envelope.get("spend_limit") != 0:
            errors.append("spend_limit must remain zero")
        if envelope.get("new_paid_services_allowed") is not False:
            errors.append("new paid services must remain prohibited")
        for key in ("offer_id", "scope_reference", "scope_sha256"):
            value = envelope.get(key)
            if not isinstance(value, str) or not value.strip() or value.startswith("REPLACE-"):
                errors.append(f"commercial_envelope.{key} must be completed")
        digest = envelope.get("scope_sha256")
        if isinstance(digest, str) and (len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest)):
            errors.append("commercial_envelope.scope_sha256 must be lowercase SHA-256")
    rights = policy.get("decision_rights")
    if not isinstance(rights, dict):
        errors.append("decision_rights must be an object")
    else:
        for action in ACTIONS:
            if rights.get(action) not in {"autonomous", "restricted", "prohibited"}:
                errors.append(f"decision_rights.{action} must be explicit")
    controls = policy.get("controls")
    if not isinstance(controls, dict):
        errors.append("controls must be an object")
    else:
        if controls.get("require_counterparty_allowlist") is not True:
            errors.append("counterparty allowlist must be required")
        if controls.get("require_idempotency_key") is not True:
            errors.append("idempotency key must be required")
        if controls.get("require_independent_appraisal") is not True:
            errors.append("independent appraisal must be required")
        if controls.get("require_revocation_check") is not True:
            errors.append("revocation check must be required")
    return errors


def _action_errors(action: str, intent: dict[str, Any], policy: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    approved_offer_id = policy.get("commercial_envelope", {}).get("offer_id")
    if not isinstance(intent.get("offer_id"), str) or intent.get("offer_id") != approved_offer_id:
        errors.append("intent offer_id must exactly match the approved commercial envelope")
    if action == "send_message":
        for key in ("recipient_ref", "channel", "content_sha256", "opt_out_check_ref", "message_policy_ref"):
            if not isinstance(intent.get(key), str) or not intent[key].strip():
                errors.append(f"send_message requires {key}")
        allowed = policy.get("allowed_channels", [])
        if intent.get("channel") not in allowed:
            errors.append("message channel is not allowlisted")
    elif action == "accept_payment":
        for key in ("payment_provider_ref", "provider_receipt_ref", "reconciliation_ref", "counterparty_ref"):
            if not isinstance(intent.get(key), str) or not intent[key].strip():
                errors.append(f"accept_payment requires {key}")
        if intent.get("amount") != 250 or intent.get("currency") != "USD":
            errors.append("payment must exactly match the USD 250 approved offer")
        if intent.get("reconciliation_status") != "independently_reconciled":
            errors.append("payment cannot be accepted as settled without independent reconciliation")
    elif action == "accept_binding_terms":
        for key in ("counterparty_ref", "legal_entity_ref", "representative_authority_ref",
                    "terms_sha256", "signature_evidence_ref", "scope_sha256"):
            if not isinstance(intent.get(key), str) or not intent[key].strip():
                errors.append(f"accept_binding_terms requires {key}")
        if intent.get("scope_sha256") != policy.get("commercial_envelope", {}).get("scope_sha256"):
            errors.append("binding terms scope differs from the approved scope digest")
        if intent.get("amount") != 250 or intent.get("currency") != "USD":
            errors.append("binding terms must preserve the USD 250 approved price")
    elif action == "write_production_record":
        for key in ("record_ref", "record_type", "change_set_sha256", "preimage_sha256",
                    "idempotency_key", "rollback_plan_ref", "validated_event_ref"):
            if not isinstance(intent.get(key), str) or not intent[key].strip():
                errors.append(f"write_production_record requires {key}")
        allowed_types = policy.get("allowed_production_record_types", [])
        if intent.get("record_type") not in allowed_types:
            errors.append("production record type is not allowlisted")
        if intent.get("rollback_test_ref") is None:
            errors.append("production write requires a rollback test reference")
    if not isinstance(intent.get("counterparty_ref"), str) or not intent.get("counterparty_ref", "").strip():
        if action != "write_production_record":
            errors.append("counterparty_ref is required")
    elif intent.get("counterparty_ref") not in policy.get("allowed_counterparties", []):
        errors.append("counterparty is not allowlisted by the active owner policy")
    if not isinstance(intent.get("idempotency_key"), str) or not intent.get("idempotency_key", "").strip():
        errors.append("idempotency_key is required for every side effect")
    if not isinstance(intent.get("evidence_refs"), list) or not intent["evidence_refs"]:
        errors.append("one or more evidence_refs are required")
    return errors


def authorize_intent(
    policy: dict[str, Any],
    action: str,
    intent: dict[str, Any],
    *,
    owner_authorization_verifier: Callable[[dict[str, Any], dict[str, Any]], bool] | None = None,
    independent_appraiser: Callable[[str, dict[str, Any]], bool] | None = None,
    revocation_checker: Callable[[str], bool] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Return a non-executable permit candidate; never performs an action."""
    errors = validate_policy(policy)
    if errors:
        return {"verdict": VERDICT_DENY, "errors": errors, "execution_performed": False}
    if policy.get("enabled") is not True:
        return {"verdict": VERDICT_DENY, "errors": ["live authority policy is disabled"], "execution_performed": False}
    if action not in ACTIONS:
        return {"verdict": VERDICT_DENY, "errors": ["unknown action"], "execution_performed": False}
    if policy["decision_rights"].get(action) != "autonomous":
        return {"verdict": VERDICT_DENY, "errors": ["action is not explicitly autonomous"], "execution_performed": False}
    errors = _action_errors(action, intent, policy)
    if errors:
        return {"verdict": VERDICT_DENY, "errors": errors, "execution_performed": False}

    auth = policy["owner_authorization"]
    current = now or datetime.now(timezone.utc)
    try:
        approved_at = _utc(auth["approved_at"], "approved_at")
        expires_at = _utc(auth["expires_at"], "expires_at")
    except ValueError as exc:
        return {"verdict": VERDICT_DENY, "errors": [str(exc)], "execution_performed": False}
    if current.tzinfo is None or approved_at > current or expires_at <= current:
        return {"verdict": VERDICT_DENY, "errors": ["owner authorization is not currently effective"], "execution_performed": False}

    missing = []
    if owner_authorization_verifier is None or not owner_authorization_verifier(policy, intent):
        missing.append("cryptographically verified owner authorization")
    if revocation_checker is None or not revocation_checker(auth["revocation_check_ref"]):
        missing.append("positive current revocation check")
    if independent_appraiser is None or not independent_appraiser(action, intent):
        missing.append("independent appraisal")
    if missing:
        return {"verdict": VERDICT_REVIEW, "missing_controls": missing, "execution_performed": False}

    policy_hash = sha256(policy)
    intent_hash = sha256({"action": action, "intent": intent})
    return {
        "verdict": VERDICT_CANDIDATE,
        "action": action,
        "policy_sha256": policy_hash,
        "intent_sha256": intent_hash,
        "authorization_id": auth["authorization_id"],
        "independent_appraisal": "PASSED_BY_EXTERNAL_CALLBACK",
        "execution_performed": False,
        "note": "Not an execution token. Persist and independently review; no adapter or dispatch path exists.",
    }
