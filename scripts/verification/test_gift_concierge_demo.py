"""Tests for the 6-stage Gift Concierge E2E trusted autonomous commerce demo."""
from __future__ import annotations

import ast
import copy
import unittest
from pathlib import Path

from scripts.verification.gift_concierge_demo import (
    SimulatedSandboxCheckoutAdapter,
    run_gift_concierge_demo,
)
from scripts.verification.gift_concierge_verifier import canonical_digest

DEMO_KEY = b"throwaway-demo-key-material-32bt"
DEMO_KEY_ID = "gc-demo-test-k1"
FIXED_TS = "2026-12-28T02:00:00+00:00"


class TestGiftConciergeE2EDemo(unittest.TestCase):
    def test_zero_agentz_imports_for_architectural_independence(self):
        src_path = Path(__file__).resolve().parent / "gift_concierge_demo.py"
        tree = ast.parse(src_path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    self.assertFalse(alias.name.startswith("agentz"), f"forbidden import: {alias.name}")
            elif isinstance(node, ast.ImportFrom):
                mod = node.module or ""
                self.assertFalse(mod.startswith("agentz"), f"forbidden import: {mod}")

    def test_full_six_stage_lifecycle_and_evidence_bundle_hash(self):
        bundle = run_gift_concierge_demo(DEMO_KEY, DEMO_KEY_ID, issued_at=FIXED_TS)
        self.assertEqual(bundle["overall_status"], "PASS")
        self.assertFalse(bundle["live_checkout_enabled"])
        self.assertTrue(bundle["sandbox_simulation"])
        self.assertEqual(bundle["real_money_spent_usd"], "0.00")
        self.assertFalse(bundle["independent_verification"])

        stages = bundle["stages"]
        self.assertEqual(
            list(stages.keys()),
            ["discover", "compare", "authorize", "purchase", "verify", "reconcile"],
        )
        for name, stage in stages.items():
            self.assertEqual(stage["status"], "PASS", f"stage failed: {name}")

        # Compare stage rejected both non-returnable and over-cap merchants.
        compare = stages["compare"]
        self.assertEqual(compare["selected_merchant"], "trusted-merchant.example")
        self.assertEqual(compare["rejected_count"], 2)

        # Purchase stage strictly sandboxed and omits receipt price from gift.
        settlement = stages["purchase"]["settlement_evidence"]
        self.assertFalse(settlement["receipt_included_with_gift"])
        self.assertFalse(settlement["payment_credential_exposed"])
        self.assertTrue(settlement["sandbox_simulation"])
        self.assertFalse(settlement["live_checkout_enabled"])
        self.assertEqual(settlement["real_money_spent_usd"], "0.00")

        # Verify stage confirms primary PASS and all 3 negative controls FAIL.
        verify = stages["verify"]
        self.assertEqual(verify["primary"]["status"], "PASS")
        neg = verify["negative_controls"]
        self.assertEqual(neg["price_tamper_plus_1_cent"]["status"], "FAIL")
        self.assertIn("material_change_approved_total_minor", neg["price_tamper_plus_1_cent"]["reasons"])
        self.assertEqual(neg["merchant_swap"]["status"], "FAIL")
        self.assertIn("material_change_merchant", neg["merchant_swap"]["reasons"])
        self.assertEqual(neg["revoked_intent"]["status"], "FAIL")
        self.assertIn("approval_revoked", neg["revoked_intent"]["reasons"])

        # Recompute canonical bundle_sha256 without bundle_sha256 field.
        recorded_hash = bundle["bundle_sha256"]
        unsigned = copy.deepcopy(bundle)
        del unsigned["bundle_sha256"]
        self.assertEqual(recorded_hash, canonical_digest(unsigned))

    def test_sandbox_adapter_refuses_tampered_or_revoked_receipts(self):
        bundle = run_gift_concierge_demo(DEMO_KEY, DEMO_KEY_ID, issued_at=FIXED_TS)
        receipt = bundle["stages"]["authorize"]["receipt"]
        approval = dict(receipt["bound_approval"], live_checkout_enabled=False)
        adapter = SimulatedSandboxCheckoutAdapter()

        tampered = copy.deepcopy(approval)
        tampered["approved_total_minor"] += 1
        with self.assertRaises(PermissionError):
            adapter.execute(receipt, tampered, {DEMO_KEY_ID: DEMO_KEY})

        with self.assertRaises(PermissionError):
            adapter.execute(
                receipt,
                approval,
                {DEMO_KEY_ID: DEMO_KEY},
                revoked_ids={approval["intent_id"]},
            )


if __name__ == "__main__":
    unittest.main()
