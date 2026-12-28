"""Zero-import independent offline verifier for GiftProof audit bundles.

Pure Python stdlib ONLY — ZERO imports from `agentz` (AST-verified in tests).
A hash chain proves byte integrity relative to the genesis event; it does NOT
independently authenticate external actors or replace payment-provider proof.
"""
from __future__ import annotations

import copy
import hashlib
import json
from typing import Any

GENESIS = "0" * 64


def _canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def verify_giftproof_bundle(bundle: dict[str, Any]) -> dict[str, Any]:
    """Independently re-hash and validate a GiftProof audit export bundle."""
    reasons: list[str] = []
    if not isinstance(bundle, dict):
        return {
            "verified": False,
            "status": "FAIL",
            "reasons": ["invalid_bundle_type"],
            "event_count": 0,
            "head_hash": GENESIS,
            "verification_scope": "offline_independent_verifier",
            "independent_verification": False,
        }

    recorded_bundle_hash = bundle.get("bundle_sha256")
    unsigned = copy.deepcopy(bundle)
    unsigned.pop("bundle_sha256", None)
    if _sha256(_canonical(unsigned)) != recorded_bundle_hash:
        reasons.append("bundle_sha256_mismatch")

    events = bundle.get("events")
    if not isinstance(events, list):
        reasons.append("missing_events_list")
        events = []

    prev = GENESIS
    proposed: dict[str, Any] | None = None
    approved: dict[str, Any] | None = None
    for idx, ev in enumerate(events, start=1):
        if ev.get("sequence") != idx:
            reasons.append(f"sequence_mismatch_at_{idx}")
        if ev.get("previous_hash") != prev:
            reasons.append(f"broken_previous_hash_at_{idx}")
        expected_ev_hash = _sha256(_canonical({
            "sequence": ev.get("sequence"),
            "event_type": ev.get("event_type"),
            "actor_role": ev.get("actor_role"),
            "actor_id": ev.get("actor_id"),
            "amount_minor": ev.get("amount_minor"),
            "evidence": ev.get("evidence"),
            "occurred_at": ev.get("occurred_at"),
            "previous_hash": ev.get("previous_hash"),
        }))
        if ev.get("event_hash") != expected_ev_hash:
            reasons.append(f"event_hash_mismatch_at_{idx}")
        prev = str(ev.get("event_hash") or "")

        etype = ev.get("event_type")
        if etype == "work_rejected":
            reasons.append("terminal_work_rejected")
        elif etype == "authorization_revoked":
            reasons.append("terminal_authorization_revoked")
        elif etype == "gift_proposed":
            proposed = ev
        elif etype == "gift_approved":
            approved = ev
            if proposed is not None:
                if ev.get("amount_minor") != proposed.get("amount_minor"):
                    reasons.append("approved_amount_mismatch")
                if ev.get("evidence", {}).get("merchant") != proposed.get("evidence", {}).get("merchant"):
                    reasons.append("approved_merchant_mismatch")
                if ev.get("evidence", {}).get("product_snapshot_sha256") != proposed.get("evidence", {}).get("product_snapshot_sha256"):
                    reasons.append("approved_product_snapshot_mismatch")
        elif etype == "purchase_settled":
            if approved is None:
                reasons.append("purchase_without_approval")
            else:
                if ev.get("amount_minor") != approved.get("amount_minor"):
                    reasons.append("purchase_amount_mismatch")
                if ev.get("evidence", {}).get("merchant") != approved.get("evidence", {}).get("merchant"):
                    reasons.append("purchase_merchant_mismatch")
                if ev.get("evidence", {}).get("product_snapshot_sha256") != approved.get("evidence", {}).get("product_snapshot_sha256"):
                    reasons.append("purchase_product_snapshot_mismatch")

    if bundle.get("head_hash") != prev:
        reasons.append("head_hash_mismatch")

    ok = len(reasons) == 0
    return {
        "verified": ok,
        "status": "PASS" if ok else "FAIL",
        "event_count": len(events),
        "head_hash": prev,
        "reasons": reasons,
        "verification_scope": "offline_independent_verifier",
        "independent_verification": False,
    }
