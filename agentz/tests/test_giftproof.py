"""GiftProof lifecycle tests; deterministic and payment-free."""
import unittest

from agentz.core.giftproof import GiftProofError, GiftProofLedger


class GiftProofTests(unittest.TestCase):
    def setUp(self):
        self.ledger = GiftProofLedger()

    def add(self, event, role, actor, evidence, amount=None):
        return self.ledger.append(
            event, actor_role=role, actor_id=actor, evidence=evidence,
            amount_minor=amount, occurred_at="2026-12-27T00:00:00+00:00",
        )

    def build_to_purchase(self):
        self.add("work_accepted", "buyer", "buyer:acme", {
            "work_reference": "job-17", "acceptance_reference": "accept-17",
            "deliverable_sha256": "a" * 64,
        })
        self.add("payment_settled", "independent_verifier", "verifier:base", {
            "source_type": "earned_service", "job_reference": "job-17",
            "provider": "example-provider", "transaction_reference": "tx-17",
            "proof_sha256": "b" * 64, "verifier_id": "verifier-1",
            "verification_method": "provider-and-settlement-reconciliation",
            "settlement_status": "settled",
        }, 5000)
        self.add("gift_fund_allocated", "owner", "owner-1", {
            "owner_authorization_reference": "mandate-1",
            "allocation_policy_sha256": "c" * 64,
        }, 3000)
        self.add("gift_proposed", "agent", "agentz-1", {
            "product_url": "https://shop.example/item",
            "product_snapshot_sha256": "d" * 64,
            "return_policy_sha256": "e" * 64,
        }, 2500)
        self.add("gift_approved", "owner", "owner-1", {
            "owner_approval_reference": "approval-1",
        }, 2500)
        self.add("purchase_settled", "commerce_adapter", "checkout-1", {
            "merchant_order_reference": "order-1", "payment_reference": "payment-1",
            "idempotency_key": "giftproof-case-1",
        }, 2500)

    def test_full_lifecycle_and_chain(self):
        self.build_to_purchase()
        self.add("fulfillment_confirmed", "fulfillment_verifier", "carrier-verifier", {
            "fulfillment_reference": "delivery-1",
            "fulfillment_evidence_sha256": "f" * 64,
        })
        result = self.ledger.verify_chain()
        self.assertTrue(result["valid"])
        self.assertEqual(result["event_count"], 7)
        self.assertEqual(self.ledger.state, "fulfillment_confirmed")

    def test_cannot_skip_buyer_acceptance_or_payment(self):
        with self.assertRaises(GiftProofError):
            self.add("gift_fund_allocated", "owner", "owner-1", {
                "owner_authorization_reference": "m1",
                "allocation_policy_sha256": "a" * 64,
            }, 1000)

    def test_contribution_is_not_misrepresented_as_earned_revenue(self):
        self.add("work_accepted", "buyer", "buyer-1", {
            "work_reference": "job-1", "acceptance_reference": "a1",
            "deliverable_sha256": "a" * 64,
        })
        with self.assertRaises(GiftProofError):
            self.add("payment_settled", "independent_verifier", "v1", {
                "source_type": "voluntary_contribution", "job_reference": "job-1",
                "provider": "provider", "transaction_reference": "tx",
                "proof_sha256": "b" * 64, "verifier_id": "v1",
                "verification_method": "reconcile", "settlement_status": "settled",
            }, 1000)

    def test_payment_must_be_settled(self):
        self.add("work_accepted", "buyer", "buyer-1", {
            "work_reference": "job-1", "acceptance_reference": "a1",
            "deliverable_sha256": "a" * 64,
        })
        with self.assertRaises(GiftProofError):
            self.add("payment_settled", "independent_verifier", "v1", {
                "source_type": "earned_service", "job_reference": "job-1",
                "provider": "provider", "transaction_reference": "tx",
                "proof_sha256": "b" * 64, "verifier_id": "v1",
                "verification_method": "reconcile", "settlement_status": "pending",
            }, 1000)

    def test_purchase_must_match_exact_owner_approved_total(self):
        self.add("work_accepted", "buyer", "buyer:acme", {
            "work_reference": "job-17", "acceptance_reference": "accept-17",
            "deliverable_sha256": "a" * 64,
        })
        self.add("payment_settled", "independent_verifier", "verifier:base", {
            "source_type": "earned_service", "job_reference": "job-17",
            "provider": "example-provider", "transaction_reference": "tx-17",
            "proof_sha256": "b" * 64, "verifier_id": "verifier-1",
            "verification_method": "provider-and-settlement-reconciliation",
            "settlement_status": "settled",
        }, 5000)
        self.add("gift_fund_allocated", "owner", "owner-1", {
            "owner_authorization_reference": "mandate-1",
            "allocation_policy_sha256": "c" * 64,
        }, 3000)
        self.add("gift_proposed", "agent", "agentz-1", {
            "product_url": "https://shop.example/item",
            "product_snapshot_sha256": "d" * 64,
            "return_policy_sha256": "e" * 64,
        }, 2500)
        self.add("gift_approved", "owner", "owner-1", {
            "owner_approval_reference": "approval-1",
        }, 2500)
        with self.assertRaises(GiftProofError):
            self.add("purchase_settled", "commerce_adapter", "checkout-1", {
                "merchant_order_reference": "order-1", "payment_reference": "payment-1",
                "idempotency_key": "giftproof-case-1",
            }, 2501)
        self.assertEqual(self.ledger.state, "gift_approved")
        self.assertTrue(self.ledger.verify_chain()["valid"])

    def test_hash_chain_detects_mutation(self):
        self.build_to_purchase()
        self.ledger.events[0].evidence["acceptance_reference"] = "tampered"
        self.assertFalse(self.ledger.verify_chain()["valid"])

    def test_wrong_actor_cannot_approve(self):
        self.add("work_accepted", "buyer", "buyer-1", {
            "work_reference": "job-1", "acceptance_reference": "a1",
            "deliverable_sha256": "a" * 64,
        })
        with self.assertRaises(GiftProofError):
            self.add("payment_settled", "agent", "agentz", {
                "source_type": "earned_service", "job_reference": "job-1",
                "provider": "provider", "transaction_reference": "tx",
                "proof_sha256": "b" * 64, "verifier_id": "v1",
                "verification_method": "reconcile", "settlement_status": "settled",
            }, 1000)


if __name__ == "__main__":
    unittest.main()
