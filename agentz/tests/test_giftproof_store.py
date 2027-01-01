"""All 14 GiftProof lifecycle scenarios, tenant isolation, HMAC actor auth & offline verification."""
from __future__ import annotations

import unittest
from datetime import datetime, timedelta, timezone

from agentz.core.giftproof_store import ActorRegistry, DurableGiftProofStore, GiftProofStoreError
from scripts.verification.giftproof_verifier import verify_giftproof_bundle


def _iso_offset(hours: int) -> str:
    return (datetime.now(timezone.utc) + timedelta(hours=hours)).isoformat()


class TestGiftProofStore14Scenarios(unittest.TestCase):
    def setUp(self) -> None:
        self.reg = ActorRegistry()
        self.reg.register("buyer-1", "buyer", b"buyer-secret-key-material-1")
        self.reg.register("ver-1", "independent_verifier", b"verifier-secret-key-mat-1")
        self.reg.register("owner-1", "owner", b"owner-secret-key-material-1")
        self.reg.register("owner-2", "owner", b"owner-secret-key-material-2")
        self.reg.register("agent-1", "agent", b"agent-secret-key-material-1")
        self.reg.register("adp-1", "commerce_adapter", b"adapter-secret-key-mat-1")
        self.reg.register("fv-1", "fulfillment_verifier", b"fulfill-secret-key-mat-1")
        self.reg.register("prov-1", "payment_provider", b"provider-secret-key-mat-1")
        self.store = DurableGiftProofStore(":memory:", registry=self.reg)

    def tearDown(self) -> None:
        self.store.close()

    def _emit(self, case_id, etype, role, aid, ev, idem, amt=None, now=None):
        sig = self.reg.sign_envelope(aid, etype, ev)
        return self.store.append_event(
            case_id, etype, actor_role=role, actor_id=aid, actor_signature=sig,
            evidence=ev, idempotency_key=idem, amount_minor=amt, now=now,
        )

    def _advance_to_approved(self, case_id: str, exp_hours: int = 24, origin: str = "earned_service") -> None:
        self.store.create_case(case_id, "owner-1", "agent-1", funding_origin=origin)
        self._emit(case_id, "work_accepted", "buyer", "buyer-1", {"work_ref": "job-1"}, f"{case_id}-w")
        self._emit(
            case_id, "payment_settled", "independent_verifier", "ver-1",
            {"settlement_status": "settled", "verification_passed": True, "source_type": origin},
            f"{case_id}-s", amt=10_000,
        )
        self._emit(case_id, "gift_fund_allocated", "owner", "owner-1", {"policy": "pol-1"}, f"{case_id}-a", amt=8_000)
        self._emit(
            case_id, "gift_proposed", "agent", "agent-1",
            {"merchant": "trusted.example", "product_snapshot_sha256": "a" * 64},
            f"{case_id}-p", amt=5_000,
        )
        self._emit(
            case_id, "gift_approved", "owner", "owner-1",
            {"merchant": "trusted.example", "product_snapshot_sha256": "a" * 64, "approval_expires_at": _iso_offset(exp_hours)},
            f"{case_id}-g", amt=5_000,
        )

    def test_01_successful_earned_to_gift_and_offline_verify(self) -> None:
        self._advance_to_approved("c01")
        self._emit("c01", "purchase_settled", "commerce_adapter", "adp-1", {"merchant": "trusted.example", "product_snapshot_sha256": "a" * 64}, "c01-buy", amt=5_000)
        self._emit("c01", "fulfillment_confirmed", "fulfillment_verifier", "fv-1", {"tracking": "TRK-1"}, "c01-ful")
        bundle = self.store.export_audit_bundle("owner-1", "c01")
        self.assertEqual(verify_giftproof_bundle(bundle)["status"], "PASS")
        with self.assertRaises(PermissionError):
            self.store.export_audit_bundle("owner-2", "c01")

    def test_02_buyer_rejects_work(self) -> None:
        self.store.create_case("c02", "owner-1", "agent-1")
        self._emit("c02", "work_rejected", "buyer", "buyer-1", {"reason": "incomplete"}, "c02-r")
        with self.assertRaises(GiftProofStoreError):
            self._emit("c02", "payment_settled", "independent_verifier", "ver-1", {"settlement_status": "settled", "verification_passed": True, "source_type": "earned_service"}, "c02-s", amt=5_000)

    def test_03_pending_payment_rejected(self) -> None:
        self.store.create_case("c03", "owner-1", "agent-1")
        self._emit("c03", "work_accepted", "buyer", "buyer-1", {"work_ref": "j"}, "c03-w")
        with self.assertRaises(GiftProofStoreError):
            self._emit("c03", "payment_settled", "independent_verifier", "ver-1", {"settlement_status": "pending", "verification_passed": True, "source_type": "earned_service"}, "c03-s", amt=5_000)

    def test_04_failed_settlement_verification_rejected(self) -> None:
        self.store.create_case("c04", "owner-1", "agent-1")
        self._emit("c04", "work_accepted", "buyer", "buyer-1", {"work_ref": "j"}, "c04-w")
        with self.assertRaises(GiftProofStoreError):
            self._emit("c04", "payment_settled", "independent_verifier", "ver-1", {"settlement_status": "settled", "verification_passed": False, "source_type": "earned_service"}, "c04-s", amt=5_000)

    def test_05_owner_revokes_authorization(self) -> None:
        self._advance_to_approved("c05")
        self._emit("c05", "authorization_revoked", "owner", "owner-1", {"reason": "changed mind"}, "c05-rev")
        with self.assertRaises(GiftProofStoreError):
            self._emit("c05", "purchase_settled", "commerce_adapter", "adp-1", {"merchant": "trusted.example", "product_snapshot_sha256": "a" * 64}, "c05-buy", amt=5_000)

    def test_06_product_price_change_rejected(self) -> None:
        self._advance_to_approved("c06")
        with self.assertRaises(GiftProofStoreError):
            self._emit("c06", "purchase_settled", "commerce_adapter", "adp-1", {"merchant": "trusted.example", "product_snapshot_sha256": "a" * 64}, "c06-buy", amt=5_001)

    def test_07_merchant_and_product_substitution_rejected(self) -> None:
        self._advance_to_approved("c07")
        with self.assertRaises(GiftProofStoreError):
            self._emit("c07", "purchase_settled", "commerce_adapter", "adp-1", {"merchant": "evil.example", "product_snapshot_sha256": "a" * 64}, "c07-buy", amt=5_000)
        with self.assertRaises(GiftProofStoreError):
            self._emit("c07", "purchase_settled", "commerce_adapter", "adp-1", {"merchant": "trusted.example", "product_snapshot_sha256": "b" * 64}, "c07-buy2", amt=5_000)

    def test_08_duplicate_purchase_rejected(self) -> None:
        self._advance_to_approved("c08")
        self._emit("c08", "purchase_settled", "commerce_adapter", "adp-1", {"merchant": "trusted.example", "product_snapshot_sha256": "a" * 64}, "c08-dup", amt=5_000)
        with self.assertRaises(GiftProofStoreError):
            self._emit("c08", "purchase_settled", "commerce_adapter", "adp-1", {"merchant": "trusted.example", "product_snapshot_sha256": "a" * 64}, "c08-dup", amt=5_000)

    def test_09_payment_succeeds_order_creation_fails_then_refund(self) -> None:
        self._advance_to_approved("c09")
        self._emit("c09", "purchase_settled", "commerce_adapter", "adp-1", {"merchant": "trusted.example", "product_snapshot_sha256": "a" * 64}, "c09-buy", amt=5_000)
        self._emit("c09", "order_creation_failed", "commerce_adapter", "adp-1", {"reason": "timeout"}, "c09-ocf")
        self._emit("c09", "purchase_refunded", "payment_provider", "prov-1", {"ref": "rf-1"}, "c09-rf", amt=5_000)

    def test_10_order_succeeds_fulfillment_fails_then_refund(self) -> None:
        self._advance_to_approved("c10")
        self._emit("c10", "purchase_settled", "commerce_adapter", "adp-1", {"merchant": "trusted.example", "product_snapshot_sha256": "a" * 64}, "c10-buy", amt=5_000)
        self._emit("c10", "fulfillment_failed", "fulfillment_verifier", "fv-1", {"reason": "lost"}, "c10-ff")
        self._emit("c10", "purchase_refunded", "payment_provider", "prov-1", {"ref": "rf-2"}, "c10-rf", amt=5_000)

    def test_11_and_12_partial_then_full_refund(self) -> None:
        self._advance_to_approved("c11")
        self._emit("c11", "purchase_settled", "commerce_adapter", "adp-1", {"merchant": "trusted.example", "product_snapshot_sha256": "a" * 64}, "c11-buy", amt=5_000)
        self._emit("c11", "purchase_partially_refunded", "payment_provider", "prov-1", {"ref": "pr-1"}, "c11-pr", amt=2_000)
        self._emit("c11", "purchase_refunded", "payment_provider", "prov-1", {"ref": "fr-1"}, "c11-fr", amt=3_000)

    def test_13_compromised_agent_quarantined(self) -> None:
        self.store.create_case("c13", "owner-1", "agent-1")
        self._emit("c13", "work_accepted", "buyer", "buyer-1", {"work_ref": "j"}, "c13-w")
        self._emit("c13", "payment_settled", "independent_verifier", "ver-1", {"settlement_status": "settled", "verification_passed": True, "source_type": "earned_service"}, "c13-s", amt=5_000)
        self._emit("c13", "gift_fund_allocated", "owner", "owner-1", {"policy": "p"}, "c13-a", amt=5_000)
        self.reg.quarantine_agent("agent-1")
        with self.assertRaises(PermissionError):
            self._emit("c13", "gift_proposed", "agent", "agent-1", {"merchant": "trusted.example", "product_snapshot_sha256": "a" * 64}, "c13-p", amt=3_000)

    def test_14_expired_owner_approval_rejected(self) -> None:
        self._advance_to_approved("c14", exp_hours=1)
        future_now = datetime.now(timezone.utc) + timedelta(hours=5)
        with self.assertRaises(GiftProofStoreError):
            self._emit("c14", "purchase_settled", "commerce_adapter", "adp-1", {"merchant": "trusted.example", "product_snapshot_sha256": "a" * 64}, "c14-buy", amt=5_000, now=future_now)

    def test_funding_origin_isolation_and_forged_actor_rejected(self) -> None:
        self.store.create_case("cf1", "owner-1", "agent-1", funding_origin="voluntary_contribution")
        self._emit("cf1", "work_accepted", "buyer", "buyer-1", {"work_ref": "j"}, "cf1-w")
        with self.assertRaises(GiftProofStoreError):
            self._emit("cf1", "payment_settled", "independent_verifier", "ver-1", {"settlement_status": "settled", "verification_passed": True, "source_type": "earned_service"}, "cf1-s", amt=5_000)
        with self.assertRaises(PermissionError):
            self.store.append_event("cf1", "payment_settled", actor_role="independent_verifier", actor_id="ver-1", actor_signature="0" * 64, evidence={"settlement_status": "settled", "verification_passed": True, "source_type": "voluntary_contribution"}, idempotency_key="cf1-bad", amount_minor=5_000)


if __name__ == "__main__":
    unittest.main()
