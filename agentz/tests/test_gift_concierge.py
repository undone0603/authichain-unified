"""Gift concierge tests: all runs are local, synthetic and payment-free."""
import json
import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from agentz.core.browser_executor import browser_subprocess_env
from agentz.core.gift_concierge import (
    GiftError,
    GiftIntentStore,
    GiftPurchaseAdapterUnavailable,
    GiftPurchaseBlocked,
    _sha256,
    build_gift_search_url,
    execute_gift_purchase,
    validate_public_https_url,
)


class GiftConciergeTests(unittest.TestCase):
    def setUp(self):
        self.store = GiftIntentStore(":memory:")

    def tearDown(self):
        self.store.close()

    def create_intent(self, *, host="shop.example", item="8.00", shipping="0.00", tax="0.00"):
        product = "<h1>Sample gift item</h1><p>Public listing snapshot</p>"
        policy = "<h1>Returns</h1><p>Full refund including taxes and shipping. Free returns. No restocking fee. Not final sale. 30 days.</p>"
        return self.store.create(
            title="Sample gift",
            product_url=f"https://{host}/product/one",
            product_snapshot=product,
            product_snapshot_sha256=_sha256(product),
            item_price_usd=item,
            shipping_usd=shipping,
            tax_usd=tax,
            return_policy_url=f"https://{host}/returns",
            return_policy_snapshot=policy,
            return_policy_sha256=_sha256(policy),
        )

    def review(self, intent, *, all_terms=True):
        return self.store.review_returnability(
            intent.intent_id,
            policy_sha256=intent.return_policy_sha256,
            full_total_refund=all_terms,
            free_return_shipping=all_terms,
            no_restocking_fee=all_terms,
            no_final_sale=all_terms,
            return_window_days=30,
        )

    def test_search_builds_public_query_without_owner_history(self):
        query, url = build_gift_search_url(
            occasion="birthday",
            interests=["books", "gardening"],
            budget_usd="40.00",
        )
        self.assertIn("gift ideas for the owner", query)
        self.assertIn("books", query)
        self.assertTrue(url.startswith("https://html.duckduckgo.com/html/?"))
        self.assertNotIn("owner_context", query)

    def test_owner_context_requires_explicit_opt_in(self):
        with self.assertRaises(GiftError):
            build_gift_search_url(
                occasion="birthday",
                interests=[],
                owner_context="Likes woodworking",
                owner_context_opt_in=False,
            )
        query, _ = build_gift_search_url(
            occasion="birthday",
            interests=[],
            owner_context="Likes woodworking",
            owner_context_opt_in=True,
        )
        self.assertIn("woodworking", query)

    def test_public_url_validation_blocks_private_targets(self):
        with self.assertRaises(GiftError):
            validate_public_https_url("http://shop.example/item")
        with self.assertRaises(GiftError):
            validate_public_https_url("https://127.0.0.1/item")
        with self.assertRaises(GiftError):
            validate_public_https_url("https://user:pass@shop.example/item")

    def test_snapshot_hash_mismatch_is_rejected(self):
        with self.assertRaises(GiftError):
            self.store.create(
                title="Gift",
                product_url="https://shop.example/p",
                product_snapshot="<h1>Product</h1>",
                product_snapshot_sha256="0" * 64,
                item_price_usd="5.00",
                shipping_usd="0",
                tax_usd="0",
                return_policy_url="https://shop.example/returns",
                return_policy_snapshot="<h1>Returns</h1>",
                return_policy_sha256=_sha256("<h1>Returns</h1>"),
            )

    def test_exact_snapshots_are_retained_and_owner_only_receipt_is_not_included(self):
        intent = self.create_intent()
        evidence = self.store.get_private_evidence(intent.intent_id)
        self.assertEqual(evidence["product_source"]["snapshot"], "<h1>Sample gift item</h1><p>Public listing snapshot</p>")
        self.assertEqual(evidence["return_policy_source"]["sha256"], intent.return_policy_sha256)
        self.assertFalse(evidence["gift_receipt_included_with_package"])
        self.assertTrue(evidence["private_evidence_retained_for_return"])

    def test_non_returnable_or_unknown_terms_cannot_be_approved_for_purchase(self):
        intent = self.create_intent()
        reviewed = self.review(intent, all_terms=False)
        self.assertEqual(reviewed.returnability_state, "rejected")
        with self.assertRaises(GiftPurchaseBlocked):
            self.store.approve_one(intent.intent_id, approved_total_usd="8.00")

    def test_full_refund_review_and_exact_total_single_approval(self):
        intent = self.create_intent(item="8.00", shipping="1.00", tax="0.72")
        reviewed = self.review(intent)
        self.assertEqual(reviewed.returnability_state, "approved")
        self.assertEqual(reviewed.total_minor, 972)
        with self.assertRaises(GiftPurchaseBlocked):
            self.store.approve_one(intent.intent_id, approved_total_usd="9.71")
        approved = self.store.approve_one(intent.intent_id, approved_total_usd="9.72")
        self.assertEqual(approved.state, "approved")
        self.assertEqual(approved.approval_mode, "single")

    def test_zero_budget_revokes_and_missing_mandate_does_not_authorize(self):
        intent = self.create_intent()
        self.review(intent)
        with self.assertRaises(GiftPurchaseBlocked):
            self.store.authorize_under_mandate(intent.intent_id)
        result = self.store.set_mandate(
            max_total_usd="0", max_per_gift_usd="0", max_gifts=1,
            merchant_allowlist=[], policy_hash_allowlist=[], expires_at="",
        )
        self.assertIsNone(result)

    def test_standing_mandate_caps_total_item_count_and_merchants(self):
        one = self.create_intent(item="8.00")
        self.review(one)
        expiry = (datetime.now(timezone.utc) + timedelta(days=5)).isoformat()
        mandate = self.store.set_mandate(
            max_total_usd="20.00",
            max_per_gift_usd="10.00",
            max_gifts=1,
            merchant_allowlist=["shop.example"],
            policy_hash_allowlist=[one.return_policy_sha256],
            expires_at=expiry,
        )
        self.assertTrue(mandate.active)
        reserved = self.store.authorize_under_mandate(one.intent_id)
        self.assertEqual(reserved.approval_mode, "mandate")
        two = self.create_intent(item="5.00")
        self.review(two)
        with self.assertRaises(GiftPurchaseBlocked):
            self.store.authorize_under_mandate(two.intent_id)

    def test_standing_mandate_refuses_unapproved_merchant(self):
        intent = self.create_intent(host="another.example", item="8.00")
        self.review(intent)
        expiry = (datetime.now(timezone.utc) + timedelta(days=5)).isoformat()
        with self.assertRaises(GiftError):
            self.store.set_mandate(
                max_total_usd="20.00",
                max_per_gift_usd="10.00",
                max_gifts=2,
                merchant_allowlist=["shop.example"],
                policy_hash_allowlist=[intent.return_policy_sha256],
                expires_at=expiry,
            )
        with self.assertRaises(GiftPurchaseBlocked):
            self.store.authorize_under_mandate(intent.intent_id)

    def test_purchase_is_blocked_when_no_tokenized_adapter_exists(self):
        intent = self.create_intent()
        self.review(intent)
        self.store.approve_one(intent.intent_id, approved_total_usd="8.00")
        with self.assertRaises(GiftPurchaseAdapterUnavailable):
            execute_gift_purchase(self.store, intent.intent_id, adapter=None)
        self.assertEqual(self.store.get(intent.intent_id).state, "approved")

    def test_adapter_receives_no_gift_receipt_and_uses_idempotency(self):
        intent = self.create_intent()
        self.review(intent)
        self.store.approve_one(intent.intent_id, approved_total_usd="8.00")
        captured = {}

        class Adapter:
            def checkout(self, value, *, idempotency_key, include_gift_receipt=False):
                captured["idempotency_key"] = idempotency_key
                captured["include_gift_receipt"] = include_gift_receipt
                captured["intent_id"] = value.intent_id
                return {
                    "final_total_usd": "8.00",
                    "order_reference": "private-order-ref",
                    "payment_reference": "private-payment-ref",
                    "tracking_reference": "tracking-ref",
                    "return_by_at": "2027-02-01T00:00:00+00:00",
                    "order_receipt_snapshot": "<order><id>private-order-ref</id><total>8.00</total></order>",
                }

        current_policy = self.store.get_private_evidence(intent.intent_id)["return_policy_source"]["snapshot"]
        purchased = execute_gift_purchase(
            self.store, intent.intent_id, adapter=Adapter(),
            current_policy_snapshot=current_policy,
        )
        self.assertEqual(purchased.state, "purchased")
        self.assertFalse(captured["include_gift_receipt"])
        self.assertEqual(captured["idempotency_key"], "agentz-gift-" + intent.intent_id)
        packet = self.store.get_private_evidence(intent.intent_id)
        self.assertTrue(packet["evidence_complete_for_order"])
        self.assertFalse(packet["gift_receipt_included_with_package"])
        self.assertFalse(packet["merchant_order_receipt"]["included_with_gift"])
        self.assertTrue(packet["merchant_order_receipt"]["retained_privately"])
        self.assertEqual(
            packet["merchant_order_receipt"]["snapshot"],
            "<order><id>private-order-ref</id><total>8.00</total></order>",
        )
        self.assertEqual(
            packet["merchant_order_receipt"]["sha256"],
            _sha256("<order><id>private-order-ref</id><total>8.00</total></order>"),
        )

    def test_changed_return_policy_revokes_prior_purchase_approval(self):
        intent = self.create_intent()
        self.review(intent)
        self.store.approve_one(intent.intent_id, approved_total_usd="8.00")
        with self.assertRaises(GiftPurchaseBlocked):
            execute_gift_purchase(
                self.store,
                intent.intent_id,
                adapter=object(),
                current_policy_snapshot="<h1>Changed return policy</h1>",
            )
        updated = self.store.get(intent.intent_id)
        self.assertEqual(updated.state, "proposed")
        self.assertEqual(updated.returnability_state, "unreviewed")

    def test_browser_subprocess_never_receives_owner_or_payment_secrets(self):
        with patch.dict(os.environ, {
            "AGENT_SECRET_GIFT_OWNER": "owner-secret",
            "AGENT_SECRET": "operator-secret",
            "STRIPE_SECRET_KEY": "stripe-secret",
            "PAYMENT_VAULT_TOKEN": "vault-token",
            "CARD_NUMBER": "4111111111111111",
            "AGENTZ_BROWSER_CDP_URL": "http://127.0.0.1:9333",
        }):
            child_env = browser_subprocess_env()
        for key in (
            "AGENT_SECRET_GIFT_OWNER", "AGENT_SECRET", "STRIPE_SECRET_KEY",
            "PAYMENT_VAULT_TOKEN", "CARD_NUMBER",
        ):
            self.assertNotIn(key, child_env)
        self.assertIn("AGENTZ_BROWSER_CDP_URL", child_env)


if __name__ == "__main__":
    unittest.main()


    def test_active_budget_reuses_only_exact_owner_reviewed_merchant_policy(self):
        first = self.create_intent(item="8.00")
        self.review(first)
        expiry = (datetime.now(timezone.utc) + timedelta(days=5)).isoformat()
        self.store.set_budget_builder_policy(
            pay_to="0x" + "b" * 40,
            allocation_bps=1000,
            max_total_usd="25.00",
            max_per_gift_usd="10.00",
            max_gifts=3,
            merchant_allowlist=["shop.example"],
            policy_hash_allowlist=[first.return_policy_sha256],
            excluded_payers=[],
            approved_payers=["0x" + "c" * 40],
            min_confirmations=64,
            expires_at=expiry,
        )
        second = self.create_intent(item="7.00")
        self.assertEqual(second.returnability_state, "approved")
        self.assertEqual(second.return_window_days, 30)
        self.assertTrue(second.full_total_refund)
        self.assertTrue(second.free_return_shipping)
        self.assertTrue(second.no_restocking_fee)
        self.assertTrue(second.no_final_sale)

        changed_policy = "<h1>Returns changed</h1><p>Terms not reviewed.</p>"
        unapproved = self.store.create(
            title="Changed policy item",
            product_url="https://shop.example/product/new",
            product_snapshot="<h1>New item</h1>",
            product_snapshot_sha256=_sha256("<h1>New item</h1>"),
            item_price_usd="5.00",
            shipping_usd="0.00",
            tax_usd="0.00",
            return_policy_url="https://shop.example/returns",
            return_policy_snapshot=changed_policy,
            return_policy_sha256=_sha256(changed_policy),
        )
        self.assertEqual(unapproved.returnability_state, "unreviewed")

    def test_earned_budget_only_credits_synthetic_verified_external_settlement(self):
        intent = self.create_intent(item="8.00")
        self.review(intent)
        pay_to = "0x" + "b" * 40
        payer = "0x" + "c" * 40
        expiry = (datetime.now(timezone.utc) + timedelta(days=5)).isoformat()
        policy = self.store.set_budget_builder_policy(
            pay_to=pay_to,
            allocation_bps=2000,
            max_total_usd="25.00",
            max_per_gift_usd="10.00",
            max_gifts=3,
            merchant_allowlist=["shop.example"],
            policy_hash_allowlist=[intent.return_policy_sha256],
            excluded_payers=[],
            approved_payers=[payer],
            min_confirmations=64,
            expires_at=expiry,
        )
        self.assertTrue(policy.active)
        synthetic_proof = {
            "proven": True,
            "chain": "base (eip155:8453)",
            "usdc_contract": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            "pay_to": pay_to,
            "payer": payer,
            "tx_hash": "0x" + "1" * 64,
            "block_number": 123456,
            "block_hash": "0x" + "2" * 64,
            "confirmations": 64,
            "amount_usdc": 50.0,
            "checks": {
                "receipt_status_success": True,
                "block_hash_matches": True,
                "single_usdc_transfer_to_pay_to": True,
                "eip3009_authorization_used_by_payer": True,
            },
        }
        summary = self.store._credit_verified_settlement_evidence(synthetic_proof)
        self.assertEqual(summary["earned_budget_usd"], "10.00")
        self.assertEqual(summary["available_usd"], "10.00")
        private_budget_evidence = self.store.get_private_budget_evidence()
        self.assertEqual(len(private_budget_evidence["settlements"]), 1)
        self.assertEqual(
            private_budget_evidence["settlements"][0]["proof"]["tx_hash"],
            synthetic_proof["tx_hash"],
        )
        self.assertEqual(
            private_budget_evidence["settlements"][0]["proof_sha256"],
            _sha256(json.dumps(synthetic_proof, sort_keys=True, separators=(",", ":"))),
        )
        reserved = self.store.authorize_from_earned_budget(intent.intent_id)
        self.assertEqual(reserved.state, "approved")
        self.assertEqual(reserved.approval_mode, "earned_budget")
        self.assertEqual(
            self.store.earned_budget_summary()["available_usd"],
            "2.00",
        )

    def test_earned_budget_rejects_duplicate_or_synthetic_unverified_proof(self):
        intent = self.create_intent(item="8.00")
        self.review(intent)
        pay_to = "0x" + "b" * 40
        payer = "0x" + "c" * 40
        expiry = (datetime.now(timezone.utc) + timedelta(days=5)).isoformat()
        self.store.set_budget_builder_policy(
            pay_to=pay_to,
            allocation_bps=2000,
            max_total_usd="25.00",
            max_per_gift_usd="10.00",
            max_gifts=3,
            merchant_allowlist=["shop.example"],
            policy_hash_allowlist=[intent.return_policy_sha256],
            excluded_payers=[],
            approved_payers=[payer],
            min_confirmations=64,
            expires_at=expiry,
        )
        proof = {
            "proven": True,
            "chain": "base (eip155:8453)",
            "usdc_contract": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            "pay_to": pay_to,
            "payer": payer,
            "tx_hash": "0x" + "3" * 64,
            "block_number": 123456,
            "block_hash": "0x" + "4" * 64,
            "confirmations": 64,
            "amount_usdc": 50.0,
            "checks": {
                "receipt_status_success": True,
                "block_hash_matches": True,
                "single_usdc_transfer_to_pay_to": True,
                "eip3009_authorization_used_by_payer": True,
            },
        }
        self.store._credit_verified_settlement_evidence(proof)
        with self.assertRaises(GiftPurchaseBlocked):
            self.store._credit_verified_settlement_evidence(proof)
        invalid = dict(proof, tx_hash="0x" + "5" * 64, proven=False)
        with self.assertRaises(GiftPurchaseBlocked):
            self.store._credit_verified_settlement_evidence(invalid)

    def test_earned_budget_rejects_payer_outside_owner_allowlist(self):
        intent = self.create_intent(item="8.00")
        self.review(intent)
        pay_to = "0x" + "b" * 40
        expiry = (datetime.now(timezone.utc) + timedelta(days=5)).isoformat()
        self.store.set_budget_builder_policy(
            pay_to=pay_to,
            allocation_bps=2000,
            max_total_usd="25.00",
            max_per_gift_usd="10.00",
            max_gifts=3,
            merchant_allowlist=["shop.example"],
            policy_hash_allowlist=[intent.return_policy_sha256],
            excluded_payers=[],
            approved_payers=["0x" + "c" * 40],
            min_confirmations=64,
            expires_at=expiry,
        )
        proof = {
            "proven": True,
            "chain": "base (eip155:8453)",
            "usdc_contract": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            "pay_to": pay_to,
            "payer": "0x" + "d" * 40,
            "tx_hash": "0x" + "6" * 64,
            "block_number": 123456,
            "block_hash": "0x" + "7" * 64,
            "confirmations": 64,
            "amount_usdc": 50.0,
            "checks": {
                "receipt_status_success": True,
                "block_hash_matches": True,
                "single_usdc_transfer_to_pay_to": True,
                "eip3009_authorization_used_by_payer": True,
            },
        }
        with self.assertRaises(GiftPurchaseBlocked):
            self.store._credit_verified_settlement_evidence(proof)
