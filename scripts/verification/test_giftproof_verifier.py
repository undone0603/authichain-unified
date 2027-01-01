"""Unit tests for the zero-import independent GiftProof offline verifier."""
from __future__ import annotations

import ast
import copy
import unittest
from pathlib import Path

from scripts.verification.giftproof_verifier import _canonical, _sha256, verify_giftproof_bundle


def _build_valid_bundle() -> dict:
    events = []
    prev = "0" * 64
    specs = [
        ("work_accepted", "buyer", "buyer-1", None, {"work_reference": "job-1"}),
        ("payment_settled", "independent_verifier", "ver-1", 10_000, {"settlement_status": "settled"}),
        ("gift_fund_allocated", "owner", "owner-1", 8_000, {"policy": "pol-1"}),
        ("gift_proposed", "agent", "agent-1", 5_000, {"merchant": "m.example", "product_snapshot_sha256": "a" * 64}),
        ("gift_approved", "owner", "owner-1", 5_000, {"merchant": "m.example", "product_snapshot_sha256": "a" * 64}),
        ("purchase_settled", "commerce_adapter", "adp-1", 5_000, {"merchant": "m.example", "product_snapshot_sha256": "a" * 64}),
        ("fulfillment_confirmed", "fulfillment_verifier", "fv-1", None, {"tracking": "TRK-1"}),
    ]
    for idx, (etype, role, aid, amt, ev) in enumerate(specs, start=1):
        occurred = f"2026-12-28T02:0{idx}:00+00:00"
        ehash = _sha256(_canonical({
            "sequence": idx,
            "event_type": etype,
            "actor_role": role,
            "actor_id": aid,
            "amount_minor": amt,
            "evidence": ev,
            "occurred_at": occurred,
            "previous_hash": prev,
        }))
        events.append({
            "sequence": idx,
            "event_type": etype,
            "actor_role": role,
            "actor_id": aid,
            "amount_minor": amt,
            "evidence": ev,
            "occurred_at": occurred,
            "previous_hash": prev,
            "event_hash": ehash,
        })
        prev = ehash
    bundle = {
        "protocol": "giftproof/v1",
        "case_id": "case-1",
        "owner_id": "owner-1",
        "agent_id": "agent-1",
        "funding_origin": "earned_service",
        "event_count": len(events),
        "head_hash": prev,
        "events": events,
        "live_checkout_enabled": False,
        "independent_verification": False,
    }
    bundle["bundle_sha256"] = _sha256(_canonical(bundle))
    return bundle


class TestGiftProofVerifier(unittest.TestCase):
    def test_zero_agentz_imports(self) -> None:
        src = Path(__file__).resolve().parent / "giftproof_verifier.py"
        tree = ast.parse(src.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    self.assertFalse(alias.name.startswith("agentz"))
            elif isinstance(node, ast.ImportFrom):
                self.assertFalse((node.module or "").startswith("agentz"))

    def test_valid_bundle_passes(self) -> None:
        res = verify_giftproof_bundle(_build_valid_bundle())
        self.assertEqual(res["status"], "PASS")
        self.assertTrue(res["verified"])
        self.assertEqual(res["event_count"], 7)

    def test_tampered_event_fails(self) -> None:
        bad = copy.deepcopy(_build_valid_bundle())
        bad["events"][4]["amount_minor"] = 9_999
        res = verify_giftproof_bundle(bad)
        self.assertEqual(res["status"], "FAIL")
        self.assertIn("bundle_sha256_mismatch", res["reasons"])
        self.assertIn("event_hash_mismatch_at_5", res["reasons"])


if __name__ == "__main__":
    unittest.main()
