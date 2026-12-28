"""Unit tests for the independent Gift Concierge authorization & reconciliation verifier."""
from __future__ import annotations

import ast
import copy
import hashlib
import unittest
from pathlib import Path

from scripts.verification.gift_concierge_verifier import (
    issue_authorization_receipt,
    reconcile_post_purchase,
    verify_authorization_receipt,
)

TEST_KEY = b"throwaway-test-key-material-32bt"
TEST_KEY_ID = "gc-test-k1"
KEY_RING = {TEST_KEY_ID: TEST_KEY}


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _base_approval() -> dict:
    return {
        "intent_id": "gift-intent-001",
        "merchant": "example-merchant.com",
        "product_url": "https://example-merchant.com/item/123",
        "product_snapshot_sha256": _sha("product-snapshot-v1"),
        "return_policy_sha256": _sha("return-policy-30d-full-refund"),
        "quantity": 1,
        "approved_total_minor": 12_500,  # $125.00
        "accumulated_budget_minor": 45_000,  # $450.00
        "allocation_bps": 1_000,  # 10%
        "return_window_days": 30,
        "approval_mode": "single_owner_approval",
        "mandate_id": None,
        "live_checkout_enabled": False,
    }


class TestGiftConciergeIndependentVerifier(unittest.TestCase):
    def test_zero_agentz_imports_for_architectural_independence(self):
        src_path = Path(__file__).resolve().parent / "gift_concierge_verifier.py"
        tree = ast.parse(src_path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    self.assertFalse(alias.name.startswith("agentz"), f"forbidden import: {alias.name}")
            elif isinstance(node, ast.ImportFrom):
                mod = node.module or ""
                self.assertFalse(mod.startswith("agentz"), f"forbidden import: {mod}")

    def test_valid_issuance_and_independent_verification(self):
        approval = _base_approval()
        receipt = issue_authorization_receipt(approval, TEST_KEY, TEST_KEY_ID)
        result = verify_authorization_receipt(receipt, approval, KEY_RING)
        self.assertEqual(result, {"verified": True, "status": "PASS", "reasons": []})
        self.assertFalse(receipt["live_checkout_enabled"])

    def test_material_change_invalidates_prior_approval(self):
        approval = _base_approval()
        receipt = issue_authorization_receipt(approval, TEST_KEY, TEST_KEY_ID)

        mutations = [
            ("merchant", "other-merchant.com"),
            ("product_url", "https://example-merchant.com/item/999"),
            ("product_snapshot_sha256", _sha("product-snapshot-v2")),
            ("return_policy_sha256", _sha("final-sale-no-returns")),
            ("quantity", 2),
            ("approved_total_minor", 12_501),
        ]
        for field, value in mutations:
            mutated = copy.deepcopy(approval)
            mutated[field] = value
            result = verify_authorization_receipt(receipt, mutated, KEY_RING)
            self.assertFalse(result["verified"], f"expected failure for {field}")
            self.assertEqual(result["status"], "FAIL")
            self.assertIn(f"material_change_{field}", result["reasons"])

    def test_spending_limits_and_checkout_gate_enforced(self):
        for field, bad_value in (
            ("approved_total_minor", 100_001),  # > $1,000
            ("accumulated_budget_minor", 500_001),  # > $5,000
            ("allocation_bps", 99),  # < 1%
            ("allocation_bps", 2_501),  # > 25%
            ("return_window_days", 14),  # < 30 days
            ("live_checkout_enabled", True),
        ):
            bad = _base_approval()
            bad[field] = bad_value
            with self.assertRaises(ValueError, msg=f"expected ValueError for {field}={bad_value}"):
                issue_authorization_receipt(bad, TEST_KEY, TEST_KEY_ID)

    def test_nested_payment_credentials_rejected(self):
        for cred_key in ("card_number", "cvv", "reusable_payment_token"):
            bad = _base_approval()
            bad["metadata"] = {"payment": {cred_key: "secret-value"}}
            with self.assertRaises(ValueError):
                issue_authorization_receipt(bad, TEST_KEY, TEST_KEY_ID)

    def test_revocation_forged_signature_and_unknown_key_rejected(self):
        approval = _base_approval()
        receipt = issue_authorization_receipt(approval, TEST_KEY, TEST_KEY_ID)

        revoked = verify_authorization_receipt(
            receipt, approval, KEY_RING, revoked_ids={"gift-intent-001"}
        )
        self.assertEqual(revoked["status"], "FAIL")
        self.assertIn("approval_revoked", revoked["reasons"])

        forged = copy.deepcopy(receipt)
        forged["signature"] = "0" * 64
        forged_res = verify_authorization_receipt(forged, approval, KEY_RING)
        self.assertEqual(forged_res["status"], "FAIL")
        self.assertIn("invalid_signature", forged_res["reasons"])

        unknown = verify_authorization_receipt(receipt, approval, {"other-key": TEST_KEY})
        self.assertEqual(unknown["status"], "FAIL")
        self.assertIn("unknown_key_id", unknown["reasons"])

    def test_post_purchase_reconciliation_pass_and_failures(self):
        approval = _base_approval()
        receipt = issue_authorization_receipt(approval, TEST_KEY, TEST_KEY_ID)

        ok_evidence = {
            "merchant": "example-merchant.com",
            "quantity": 1,
            "charged_total_minor": 12_500,
            "purchase_reference": "ord-2026-0001",
            "order_snapshot_sha256": _sha("order-receipt-0001"),
        }
        self.assertEqual(
            reconcile_post_purchase(receipt, ok_evidence, KEY_RING)["status"],
            "PASS",
        )

        overcharge = dict(ok_evidence, charged_total_minor=12_501)
        over_res = reconcile_post_purchase(receipt, overcharge, KEY_RING)
        self.assertEqual(over_res["status"], "FAIL")
        self.assertIn("overcharge_exceeds_approved_total", over_res["reasons"])

        wrong_merchant = dict(ok_evidence, merchant="evil-merchant.com")
        merch_res = reconcile_post_purchase(receipt, wrong_merchant, KEY_RING)
        self.assertEqual(merch_res["status"], "FAIL")
        self.assertIn("material_change_merchant", merch_res["reasons"])


if __name__ == "__main__":
    unittest.main()
