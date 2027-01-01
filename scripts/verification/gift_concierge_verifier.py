"""Independent Gift Concierge authorization & post-purchase reconciliation verifier.

Pure Python stdlib only — ZERO imports from `agentz` so AuthiChain can verify
purchase authorizations, spending ceilings, credential isolation, revocations,
and post-purchase settlement evidence independently of AgentZ.

Live checkout stays disabled by default (`live_checkout_enabled` must be False).
"""
from __future__ import annotations

import hashlib
import hmac
import json
from datetime import datetime, timezone
from typing import Any

MAX_INDIVIDUAL_GIFT_MINOR = 100_000  # USD 1,000.00
MAX_ACCUMULATED_BUDGET_MINOR = 500_000  # USD 5,000.00
MIN_ALLOCATION_BPS = 100  # 1%
MAX_ALLOCATION_BPS = 2_500  # 25%
MIN_RETURN_WINDOW_DAYS = 30

FORBIDDEN_CREDENTIAL_FIELDS = frozenset({
    "card_number",
    "cvv",
    "cvc",
    "pan",
    "bank_account",
    "routing_number",
    "reusable_payment_token",
    "stripe_secret",
    "private_key",
})

BOUND_APPROVAL_FIELDS = (
    "intent_id",
    "merchant",
    "product_url",
    "product_snapshot_sha256",
    "return_policy_sha256",
    "quantity",
    "approved_total_minor",
    "approval_mode",
    "mandate_id",
)


def canonical_digest(payload: dict[str, Any]) -> str:
    """Deterministic SHA-256 hex digest over canonical sorted-key JSON."""
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _find_forbidden_fields(obj: Any, path: str = "$") -> list[str]:
    hits: list[str] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            key_norm = str(k).strip().lower()
            child_path = f"{path}.{k}"
            if key_norm in FORBIDDEN_CREDENTIAL_FIELDS:
                hits.append(child_path)
            hits.extend(_find_forbidden_fields(v, child_path))
    elif isinstance(obj, list):
        for i, item in enumerate(obj):
            hits.extend(_find_forbidden_fields(item, f"{path}[{i}]"))
    return hits


def _validate_policy_bounds(record: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    if _find_forbidden_fields(record):
        errors.append("forbidden_payment_credential_field")

    if record.get("live_checkout_enabled", False) is not False:
        errors.append("live_checkout_must_remain_disabled")

    qty = record.get("quantity")
    if not isinstance(qty, int) or isinstance(qty, bool) or qty < 1:
        errors.append("invalid_quantity")

    total = record.get("approved_total_minor")
    if not isinstance(total, int) or isinstance(total, bool) or total <= 0:
        errors.append("invalid_approved_total_minor")
    elif total > MAX_INDIVIDUAL_GIFT_MINOR:
        errors.append("exceeds_max_individual_gift_1000_usd")

    acc = record.get("accumulated_budget_minor")
    if acc is not None:
        if not isinstance(acc, int) or isinstance(acc, bool) or acc < 0:
            errors.append("invalid_accumulated_budget_minor")
        elif acc > MAX_ACCUMULATED_BUDGET_MINOR:
            errors.append("exceeds_max_accumulated_budget_5000_usd")

    bps = record.get("allocation_bps")
    if bps is not None:
        if not isinstance(bps, int) or isinstance(bps, bool) or not (MIN_ALLOCATION_BPS <= bps <= MAX_ALLOCATION_BPS):
            errors.append("allocation_bps_out_of_1_to_25_percent_range")

    ret_days = record.get("return_window_days")
    if ret_days is not None:
        if not isinstance(ret_days, int) or isinstance(ret_days, bool) or ret_days < MIN_RETURN_WINDOW_DAYS:
            errors.append("return_window_below_minimum_30_days")

    for req in ("intent_id", "merchant", "product_url", "product_snapshot_sha256", "return_policy_sha256"):
        val = record.get(req)
        if not isinstance(val, str) or not val.strip():
            errors.append(f"missing_{req}")

    return errors


def _bound_payload(record: dict[str, Any]) -> dict[str, Any]:
    return {field: record.get(field) for field in BOUND_APPROVAL_FIELDS}


def _sign_digest(digest_hex: str, signing_key: bytes) -> str:
    return hmac.new(signing_key, digest_hex.encode("ascii"), hashlib.sha256).hexdigest()


def issue_authorization_receipt(
    approval: dict[str, Any],
    signing_key: bytes,
    key_id: str,
    *,
    issued_at: str | None = None,
) -> dict[str, Any]:
    """Validate an owner approval and emit a tamper-evident detached HS256 receipt."""
    if not isinstance(signing_key, (bytes, bytearray)) or len(signing_key) < 16:
        raise ValueError("signing_key must be at least 16 bytes")
    if not isinstance(key_id, str) or not key_id.strip():
        raise ValueError("key_id must be a non-empty string")

    errors = _validate_policy_bounds(approval)
    if errors:
        raise ValueError(f"approval rejected: {', '.join(errors)}")

    bound = _bound_payload(approval)
    approval_sha256 = canonical_digest(bound)
    sig = _sign_digest(approval_sha256, bytes(signing_key))
    ts = issued_at or datetime.now(timezone.utc).isoformat()
    receipt_id = f"gcr-{approval_sha256[:16]}"

    return {
        "receipt_id": receipt_id,
        "alg": "HS256",
        "key_id": key_id,
        "issued_at": ts,
        "approval_sha256": approval_sha256,
        "bound_approval": bound,
        "signature": sig,
        "live_checkout_enabled": False,
        "verification_scope": "offline_independent_verifier",
    }


def verify_authorization_receipt(
    receipt: dict[str, Any],
    current_proposal: dict[str, Any],
    key_ring: dict[str, bytes],
    revoked_ids: set[str] | None = None,
) -> dict[str, Any]:
    """Independently verify receipt integrity, revocation, bounds, and exact proposal match."""
    reasons: list[str] = []
    revoked = revoked_ids or set()

    if not isinstance(receipt, dict) or not isinstance(current_proposal, dict):
        return {"verified": False, "status": "FAIL", "reasons": ["invalid_input_type"]}

    if _find_forbidden_fields(receipt) or _find_forbidden_fields(current_proposal):
        reasons.append("forbidden_payment_credential_field")

    if receipt.get("alg") != "HS256":
        reasons.append("unsupported_algorithm")

    key_id = receipt.get("key_id")
    key = key_ring.get(key_id) if isinstance(key_id, str) else None
    if key is None:
        reasons.append("unknown_key_id")

    receipt_id = receipt.get("receipt_id")
    bound = receipt.get("bound_approval")
    if not isinstance(bound, dict):
        reasons.append("missing_bound_approval")
        bound = {}

    intent_id = bound.get("intent_id")
    if (isinstance(receipt_id, str) and receipt_id in revoked) or (
        isinstance(intent_id, str) and intent_id in revoked
    ):
        reasons.append("approval_revoked")

    expected_digest = canonical_digest({field: bound.get(field) for field in BOUND_APPROVAL_FIELDS})
    if receipt.get("approval_sha256") != expected_digest:
        reasons.append("approval_digest_mismatch")

    if key is not None:
        expected_sig = _sign_digest(expected_digest, bytes(key))
        provided_sig = receipt.get("signature")
        if not isinstance(provided_sig, str) or not hmac.compare_digest(expected_sig, provided_sig):
            reasons.append("invalid_signature")

    reasons.extend(_validate_policy_bounds(current_proposal))

    for field in (
        "intent_id",
        "merchant",
        "product_url",
        "product_snapshot_sha256",
        "return_policy_sha256",
        "quantity",
        "approved_total_minor",
    ):
        if bound.get(field) != current_proposal.get(field):
            reasons.append(f"material_change_{field}")

    ok = len(reasons) == 0
    return {
        "verified": ok,
        "status": "PASS" if ok else "FAIL",
        "reasons": reasons,
    }


def reconcile_post_purchase(
    receipt: dict[str, Any],
    settlement_evidence: dict[str, Any],
    key_ring: dict[str, bytes],
    revoked_ids: set[str] | None = None,
) -> dict[str, Any]:
    """Reconcile post-purchase settlement evidence against the verified authorization receipt."""
    reasons: list[str] = []
    if not isinstance(receipt, dict) or not isinstance(settlement_evidence, dict):
        return {"verified": False, "status": "FAIL", "reasons": ["invalid_input_type"]}

    bound = receipt.get("bound_approval")
    if not isinstance(bound, dict):
        return {"verified": False, "status": "FAIL", "reasons": ["missing_bound_approval"]}

    proposal_check = {
        "intent_id": bound.get("intent_id"),
        "merchant": settlement_evidence.get("merchant"),
        "product_url": bound.get("product_url"),
        "product_snapshot_sha256": bound.get("product_snapshot_sha256"),
        "return_policy_sha256": bound.get("return_policy_sha256"),
        "quantity": settlement_evidence.get("quantity"),
        "approved_total_minor": bound.get("approved_total_minor"),
        "approval_mode": bound.get("approval_mode"),
        "mandate_id": bound.get("mandate_id"),
        "live_checkout_enabled": False,
    }
    auth_result = verify_authorization_receipt(receipt, proposal_check, key_ring, revoked_ids=revoked_ids)
    reasons.extend(auth_result["reasons"])

    if _find_forbidden_fields(settlement_evidence):
        reasons.append("forbidden_payment_credential_field_in_settlement")

    charged = settlement_evidence.get("charged_total_minor")
    approved = bound.get("approved_total_minor")
    if not isinstance(charged, int) or isinstance(charged, bool) or charged <= 0:
        reasons.append("invalid_charged_total_minor")
    elif isinstance(approved, int) and charged > approved:
        reasons.append("overcharge_exceeds_approved_total")

    for req in ("purchase_reference", "order_snapshot_sha256"):
        val = settlement_evidence.get(req)
        if not isinstance(val, str) or not val.strip():
            reasons.append(f"missing_{req}")

    ok = len(reasons) == 0
    return {
        "verified": ok,
        "status": "PASS" if ok else "FAIL",
        "reasons": reasons,
    }
