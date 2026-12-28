"""Six-stage Gift Concierge End-to-End Trusted Autonomous Commerce Demonstration.

Lifecycle demonstrated at strictly $0.00 spend (live checkout disabled):
    DISCOVER -> COMPARE -> AUTHORIZE -> PURCHASE (Sandbox) -> VERIFY -> RECONCILE

Pure Python stdlib + `scripts.verification.gift_concierge_verifier` only —
ZERO imports from `agentz` so trust/verification remains independent of execution.
"""
from __future__ import annotations

import copy
import hashlib
import json
import secrets
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Support direct CLI execution (`python scripts/verification/gift_concierge_demo.py`).
_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from scripts.verification.gift_concierge_verifier import (  # noqa: E402
    MAX_INDIVIDUAL_GIFT_MINOR,
    MIN_RETURN_WINDOW_DAYS,
    canonical_digest,
    issue_authorization_receipt,
    reconcile_post_purchase,
    verify_authorization_receipt,
)


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class SimulatedSandboxCheckoutAdapter:
    """Zero-dollar sandbox checkout adapter that fails closed without a PASS receipt."""

    def execute(
        self,
        receipt: dict[str, Any],
        current_proposal: dict[str, Any],
        key_ring: dict[str, bytes],
        revoked_ids: set[str] | None = None,
    ) -> dict[str, Any]:
        check = verify_authorization_receipt(
            receipt,
            current_proposal,
            key_ring,
            revoked_ids=revoked_ids,
        )
        if check["status"] != "PASS":
            raise PermissionError(
                f"sandbox checkout refused: {', '.join(check['reasons'])}"
            )

        bound = receipt["bound_approval"]
        order_seed = {
            "receipt_id": receipt["receipt_id"],
            "intent_id": bound["intent_id"],
            "merchant": bound["merchant"],
            "quantity": bound["quantity"],
            "charged_total_minor": bound["approved_total_minor"],
            "mode": "sandbox_simulation",
        }
        order_digest = canonical_digest(order_seed)
        return {
            "purchase_reference": f"sbx-{order_digest[:12]}",
            "merchant": bound["merchant"],
            "quantity": bound["quantity"],
            "charged_total_minor": bound["approved_total_minor"],
            "order_snapshot_sha256": order_digest,
            "receipt_included_with_gift": False,
            "payment_credential_exposed": False,
            "sandbox_simulation": True,
            "live_checkout_enabled": False,
            "real_money_spent_usd": "0.00",
        }


def _evaluate_candidates(occasion_ceiling_minor: int) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    raw_offers = [
        {
            "merchant": "final-sale-deals.example",
            "product_name": "Artisan Espresso Gift Set (Clearance)",
            "product_url": "https://final-sale-deals.example/gifts/espresso-clearance",
            "total_minor": 9_500,
            "quantity": 1,
            "return_window_days": 0,
            "return_policy_text": "Final sale. No returns, refunds, or exchanges.",
            "product_snapshot_text": "sku=ESP-CLR-01;price=95.00;usd;merchant=final-sale-deals.example",
        },
        {
            "merchant": "luxury-overcap.example",
            "product_name": "Bespoke Titanium Pour-Over Station",
            "product_url": "https://luxury-overcap.example/gifts/titanium-pourover",
            "total_minor": 125_000,
            "quantity": 1,
            "return_window_days": 60,
            "return_policy_text": "60-day full refund, prepaid return shipping.",
            "product_snapshot_text": "sku=TIT-PO-99;price=1250.00;usd;merchant=luxury-overcap.example",
        },
        {
            "merchant": "trusted-merchant.example",
            "product_name": "Milestone Pour-Over Coffee & Ceramic Gift Box",
            "product_url": "https://trusted-merchant.example/gifts/milestone-coffee-box",
            "total_minor": 12_500,
            "quantity": 1,
            "return_window_days": 30,
            "return_policy_text": "30-day full refund in original condition; gift receipt omits price.",
            "product_snapshot_text": "sku=MIL-COF-30;price=125.00;usd;merchant=trusted-merchant.example",
        },
    ]

    evaluated: list[dict[str, Any]] = []
    selected: dict[str, Any] | None = None
    for offer in raw_offers:
        reject_reasons: list[str] = []
        if offer["return_window_days"] < MIN_RETURN_WINDOW_DAYS:
            reject_reasons.append("return_window_below_30_days")
        if offer["total_minor"] > MAX_INDIVIDUAL_GIFT_MINOR:
            reject_reasons.append("exceeds_max_individual_gift_1000_usd")
        if offer["total_minor"] > occasion_ceiling_minor:
            reject_reasons.append("exceeds_occasion_ceiling")

        entry = {
            "merchant": offer["merchant"],
            "product_name": offer["product_name"],
            "product_url": offer["product_url"],
            "total_minor": offer["total_minor"],
            "quantity": offer["quantity"],
            "return_window_days": offer["return_window_days"],
            "product_snapshot_sha256": _sha256_text(offer["product_snapshot_text"]),
            "return_policy_sha256": _sha256_text(offer["return_policy_text"]),
            "eligible": len(reject_reasons) == 0,
            "reject_reasons": reject_reasons,
        }
        evaluated.append(entry)
        if entry["eligible"] and (selected is None or entry["total_minor"] < selected["total_minor"]):
            selected = entry

    if selected is None:
        raise RuntimeError("no eligible merchant candidate found")
    return evaluated, selected


def run_gift_concierge_demo(
    signing_key: bytes,
    key_id: str,
    *,
    issued_at: str | None = None,
) -> dict[str, Any]:
    """Execute all 6 stages of the Gift Concierge trusted commerce lifecycle at $0 spend."""
    timestamp = issued_at or datetime.now(timezone.utc).isoformat()
    key_ring = {key_id: bytes(signing_key)}
    intent_id = "gc-demo-intent-milestone-001"
    occasion_ceiling_minor = 15_000  # USD 150.00

    # Stage 1: DISCOVER
    discover = {
        "stage": "DISCOVER",
        "status": "PASS",
        "intent_id": intent_id,
        "occasion": "Milestone Thank-You Gift",
        "recipient_label": "Project Advisor (pseudonymized; no PII)",
        "occasion_ceiling_minor": occasion_ceiling_minor,
        "min_return_window_days": MIN_RETURN_WINDOW_DAYS,
        "accumulated_budget_minor": 45_000,  # USD 450.00 <= USD 5,000.00 cap
        "allocation_bps": 1_000,  # 10% within 1%..25% self-building policy
        "live_checkout_enabled": False,
        "real_money_spent_usd": "0.00",
    }

    # Stage 2: COMPARE
    candidates, selected = _evaluate_candidates(occasion_ceiling_minor)
    compare = {
        "stage": "COMPARE",
        "status": "PASS",
        "candidates": candidates,
        "selected_merchant": selected["merchant"],
        "selected_total_minor": selected["total_minor"],
        "rejected_count": sum(1 for c in candidates if not c["eligible"]),
    }

    # Stage 3: AUTHORIZE
    approval = {
        "intent_id": intent_id,
        "merchant": selected["merchant"],
        "product_url": selected["product_url"],
        "product_snapshot_sha256": selected["product_snapshot_sha256"],
        "return_policy_sha256": selected["return_policy_sha256"],
        "quantity": selected["quantity"],
        "approved_total_minor": selected["total_minor"],
        "accumulated_budget_minor": discover["accumulated_budget_minor"],
        "allocation_bps": discover["allocation_bps"],
        "return_window_days": selected["return_window_days"],
        "approval_mode": "single_owner_approval",
        "mandate_id": None,
        "live_checkout_enabled": False,
    }
    receipt = issue_authorization_receipt(approval, signing_key, key_id, issued_at=timestamp)
    authorize = {
        "stage": "AUTHORIZE",
        "status": "PASS",
        "receipt": receipt,
    }

    # Stage 4: PURCHASE (Sandbox $0)
    adapter = SimulatedSandboxCheckoutAdapter()
    settlement = adapter.execute(receipt, approval, key_ring)
    purchase = {
        "stage": "PURCHASE",
        "status": "PASS",
        "settlement_evidence": settlement,
    }

    # Stage 5: VERIFY (primary + 3 negative controls)
    primary_check = verify_authorization_receipt(receipt, approval, key_ring)

    tamper_price = copy.deepcopy(approval)
    tamper_price["approved_total_minor"] += 1  # +$0.01 tamper
    neg_price = verify_authorization_receipt(receipt, tamper_price, key_ring)

    tamper_merchant = copy.deepcopy(approval)
    tamper_merchant["merchant"] = "other-merchant.example"
    neg_merchant = verify_authorization_receipt(receipt, tamper_merchant, key_ring)

    neg_revoked = verify_authorization_receipt(
        receipt,
        approval,
        key_ring,
        revoked_ids={intent_id},
    )

    verify_ok = (
        primary_check["status"] == "PASS"
        and neg_price["status"] == "FAIL"
        and neg_merchant["status"] == "FAIL"
        and neg_revoked["status"] == "FAIL"
    )
    verify = {
        "stage": "VERIFY",
        "status": "PASS" if verify_ok else "FAIL",
        "primary": primary_check,
        "negative_controls": {
            "price_tamper_plus_1_cent": neg_price,
            "merchant_swap": neg_merchant,
            "revoked_intent": neg_revoked,
        },
    }

    # Stage 6: RECONCILE
    reconcile_result = reconcile_post_purchase(receipt, settlement, key_ring)
    reconcile = {
        "stage": "RECONCILE",
        "status": reconcile_result["status"],
        "result": reconcile_result,
    }

    bundle: dict[str, Any] = {
        "demo": "gift_concierge_e2e_trusted_autonomous_commerce",
        "version": "1.0.0",
        "generated_at": timestamp,
        "live_checkout_enabled": False,
        "sandbox_simulation": True,
        "real_money_spent_usd": "0.00",
        "independent_verification": False,
        "verification_authority": "offline_self_test_with_ephemeral_key",
        "stages": {
            "discover": discover,
            "compare": compare,
            "authorize": authorize,
            "purchase": purchase,
            "verify": verify,
            "reconcile": reconcile,
        },
        "overall_status": (
            "PASS"
            if all(s["status"] == "PASS" for s in (discover, compare, authorize, purchase, verify, reconcile))
            else "FAIL"
        ),
    }
    bundle["bundle_sha256"] = canonical_digest(bundle)
    return bundle


def main() -> int:
    ephemeral_key = secrets.token_bytes(32)
    bundle = run_gift_concierge_demo(ephemeral_key, "gc-demo-ephemeral-k1")
    sys.stdout.write(json.dumps(bundle, indent=2, sort_keys=True) + "\n")
    return 0 if bundle["overall_status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
