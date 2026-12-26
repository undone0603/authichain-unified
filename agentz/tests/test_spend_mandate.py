"""Signed spend mandate tests. All runs are local, synthetic and payment-free."""
import base64
import json
import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from agentz.core.spend_mandate import (
    AGENT_ID,
    SCHEMA,
    SpendDenied,
    SpendMandateError,
    SpendMandateStore,
    canonical_payload,
    executor_attestation_payload,
)


class SpendMandateTests(unittest.TestCase):
    def setUp(self):
        self.store = SpendMandateStore(":memory:")
        self.private = Ed25519PrivateKey.generate()
        self.public_pem = self.private.public_key().public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        ).decode("ascii")
        self.executor_private = Ed25519PrivateKey.generate()
        self.executor_public_pem = self.executor_private.public_key().public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        ).decode("ascii")
        self.env = patch.dict(
            os.environ,
            {
                "AGENTZ_SPEND_OWNER_PUBLIC_KEY_PEM": self.public_pem,
                "AGENTZ_SPEND_EXECUTOR_PUBLIC_KEY_PEM": self.executor_public_pem,
            },
        )
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.store.close()

    def mandate_payload(self, **overrides):
        now = datetime.now(timezone.utc)
        payload = {
            "schema": SCHEMA,
            "mandate_id": "mandate-test-00000001",
            "issuer": "owner",
            "agent_id": AGENT_ID,
            "currency": "USD",
            "funding_account_ref": "tinyfish:account-main",
            "max_total_minor": 1200,
            "max_daily_minor": 1000,
            "max_per_transaction_minor": 500,
            "max_transactions": 5,
            "provider_allowlist": ["agent.tinyfish.ai"],
            "purpose_allowlist": ["acquisition_research", "checkout_verification"],
            "not_before": (now - timedelta(seconds=5)).isoformat(),
            "expires_at": (now + timedelta(days=1)).isoformat(),
            "funding_mode": "prepaid_balance",
            "allow_auto_reload": False,
            "allow_recurring": False,
            "allow_transfers": False,
            "allow_credit": False,
        }
        payload.update(overrides)
        return payload

    def sign(self, payload):
        return base64.b64encode(self.private.sign(canonical_payload(payload))).decode("ascii")

    def activate(self, **overrides):
        payload = self.mandate_payload(**overrides)
        result = self.store.activate(payload, self.sign(payload))
        return payload, result

    def sign_executor(self, reservation, *, outcome, verified_at, provider_transaction_ref=None, receipt_sha256=None, settled_amount_minor=None, reason=None):
        payload = executor_attestation_payload(
            reservation,
            outcome=outcome,
            verified_at=verified_at,
            provider_transaction_ref=provider_transaction_ref,
            receipt_sha256=receipt_sha256,
            settled_amount_minor=settled_amount_minor,
            reason=reason,
        )
        return base64.b64encode(self.executor_private.sign(canonical_payload(payload))).decode("ascii")

    def prepare_execution(self, reservation, claim_id="tinyfish-claim-000001"):
        claimed = self.store.claim_execution(
            reservation["reservation_id"],
            claim_id=claim_id,
        )
        return self.store.bind_provider_run(
            reservation["reservation_id"],
            claim_id=claim_id,
            provider_run_id="run_test_123",
        )

    def reserve(self, key="run-000000000000001", amount=300, **overrides):
        args = {
            "provider": "agent.tinyfish.ai",
            "purpose": "acquisition_research",
            "amount_minor": amount,
            "currency": "USD",
            "idempotency_key": key,
        }
        args.update(overrides)
        return self.store.reserve(**args)

    def test_owner_ed25519_signature_activates_bounded_prepaid_mandate(self):
        payload, result = self.activate()
        self.assertEqual(result["mandate"]["mandate_id"], payload["mandate_id"])
        self.assertEqual(len(result["owner_key_fingerprint"]), 64)
        self.assertTrue(result["active"])
        self.assertEqual(self.store.summary()["reserved_or_settled_minor"], 0)

    def test_invalid_signature_and_missing_owner_key_fail_closed(self):
        payload = self.mandate_payload()
        with self.assertRaises(SpendDenied):
            self.store.activate(payload, base64.b64encode(b"x" * 64).decode("ascii"))
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(SpendMandateError):
                self.store.activate(payload, self.sign(payload))

    def test_signed_payload_mutation_is_rejected(self):
        payload = self.mandate_payload()
        signature = self.sign(payload)
        payload["max_total_minor"] += 1
        with self.assertRaises(SpendDenied):
            self.store.activate(payload, signature)

    def test_provider_and_purpose_allowlists_are_enforced(self):
        self.activate()
        with self.assertRaises(SpendDenied):
            self.reserve(provider="other.example")
        with self.assertRaises(SpendDenied):
            self.reserve(purpose="protocol_testing")

    def test_per_transaction_daily_and_total_caps_are_enforced(self):
        self.activate()
        with self.assertRaises(SpendDenied):
            self.reserve(key="run-oversize-000001", amount=501)
        self.reserve(key="run-first-00000001", amount=400)
        self.reserve(key="run-second-0000001", amount=400)
        with self.assertRaises(SpendDenied):
            self.reserve(key="run-daily-00000001", amount=250)
        self.assertEqual(self.store.summary()["today_minor"], 800)

    def test_idempotency_returns_same_reservation_and_rejects_parameter_reuse(self):
        self.activate()
        first = self.reserve()
        replay = self.reserve()
        self.assertEqual(first["reservation_id"], replay["reservation_id"])
        with self.assertRaises(SpendDenied):
            self.reserve(amount=301)

    def test_release_only_returns_reserved_budget_after_executor_action(self):
        self.activate()
        first = self.reserve()
        verified_at = datetime.now(timezone.utc).isoformat()
        signature = self.sign_executor(
            first,
            outcome="not_charged",
            verified_at=verified_at,
            reason="provider confirmed no charge",
        )
        released = self.store.release(
            first["reservation_id"],
            reason="provider confirmed no charge",
            verified_at=verified_at,
            executor_signature_b64=signature,
        )
        self.assertEqual(released["state"], "released")
        with self.assertRaises(SpendDenied):
            self.store.release(
                first["reservation_id"],
                reason="duplicate release",
                verified_at=verified_at,
                executor_signature_b64=signature,
            )
        with self.assertRaises(SpendDenied):
            self.reserve(key="run-000000000000001", amount=300)
        second = self.reserve(key="run-after-release-0001", amount=300)
        self.assertEqual(second["state"], "reserved")

    def test_settlement_retains_spent_budget_and_requires_receipt_hash(self):
        self.activate()
        reservation = self.prepare_execution(self.reserve())
        verified_at = datetime.now(timezone.utc).isoformat()
        with self.assertRaises(SpendMandateError):
            self.store.settle(
                reservation["reservation_id"],
                provider_transaction_ref="run_test_123",
                receipt_sha256="not-a-hash",
                settled_amount_minor=300,
                verified_at=verified_at,
                executor_signature_b64="invalid",
            )
        signature = self.sign_executor(
            reservation,
            outcome="settled",
            verified_at=verified_at,
            provider_transaction_ref="run_test_123",
            receipt_sha256="a" * 64,
            settled_amount_minor=250,
        )
        settled = self.store.settle(
            reservation["reservation_id"],
            provider_transaction_ref="run_test_123",
            receipt_sha256="a" * 64,
            settled_amount_minor=250,
            verified_at=verified_at,
            executor_signature_b64=signature,
        )
        self.assertEqual(settled["state"], "settled")
        self.assertEqual(settled["settled_amount_minor"], 250)
        self.assertEqual(self.store.summary()["reserved_or_settled_minor"], 250)
        verified_again = datetime.now(timezone.utc).isoformat()
        release_signature = self.sign_executor(
            settled,
            outcome="not_charged",
            verified_at=verified_again,
            reason="cannot undo settlement",
        )
        with self.assertRaises(SpendDenied):
            self.store.release(
                reservation["reservation_id"],
                reason="cannot undo settlement",
                verified_at=verified_again,
                executor_signature_b64=release_signature,
            )

    def test_settlement_without_the_separate_executor_signature_is_refused(self):
        self.activate()
        reservation = self.prepare_execution(self.reserve())
        with self.assertRaises(SpendDenied):
            self.store.settle(
                reservation["reservation_id"],
                provider_transaction_ref="run_test_123",
                receipt_sha256="a" * 64,
                settled_amount_minor=250,
                verified_at=datetime.now(timezone.utc).isoformat(),
                executor_signature_b64=base64.b64encode(b"x" * 64).decode("ascii"),
            )

    def test_reservation_is_bound_to_the_exact_owner_authorized_prepaid_account(self):
        self.activate()
        reservation = self.reserve()
        self.assertEqual(reservation["funding_account_ref"], "tinyfish:account-main")
        self.assertEqual(reservation["amount_minor"], 300)

    def test_execution_claim_is_one_shot_and_run_id_cannot_be_replaced(self):
        self.activate()
        reservation = self.reserve()
        claim_id = "tinyfish-claim-000001"
        claimed = self.store.claim_execution(
            reservation["reservation_id"], claim_id=claim_id
        )
        self.assertEqual(claimed["execution_claim_id"], claim_id)
        with self.assertRaises(SpendDenied):
            self.store.claim_execution(
                reservation["reservation_id"], claim_id=claim_id
            )
        bound = self.store.bind_provider_run(
            reservation["reservation_id"],
            claim_id=claim_id,
            provider_run_id="run_test_123",
        )
        self.assertEqual(bound["provider_run_id"], "run_test_123")
        with self.assertRaises(SpendDenied):
            self.store.bind_provider_run(
                reservation["reservation_id"],
                claim_id=claim_id,
                provider_run_id="run_test_other",
            )

    def test_claimed_or_ambiguous_execution_cannot_be_released(self):
        self.activate()
        reservation = self.reserve()
        self.store.claim_execution(
            reservation["reservation_id"], claim_id="tinyfish-claim-000002"
        )
        with self.assertRaises(SpendDenied):
            self.store.release(
                reservation["reservation_id"],
                reason="outcome unknown",
                verified_at=datetime.now(timezone.utc).isoformat(),
                executor_signature_b64="not-used",
            )

    def test_settlement_cost_must_be_within_reservation(self):
        self.activate()
        reservation = self.prepare_execution(self.reserve())
        verified_at = datetime.now(timezone.utc).isoformat()
        receipt_hash = "b" * 64
        signature = self.sign_executor(
            reservation,
            outcome="settled",
            verified_at=verified_at,
            provider_transaction_ref="run_test_123",
            receipt_sha256=receipt_hash,
            settled_amount_minor=301,
        )
        with self.assertRaises(SpendDenied):
            self.store.settle(
                reservation["reservation_id"],
                provider_transaction_ref="run_test_123",
                receipt_sha256=receipt_hash,
                settled_amount_minor=301,
                verified_at=verified_at,
                executor_signature_b64=signature,
            )

    def test_no_charge_release_requires_provider_run_and_executor_attestation(self):
        self.activate()
        reservation = self.reserve()
        claimed = self.store.claim_execution(
            reservation["reservation_id"],
            claim_id="tinyfish-claim-nocharge-01",
        )
        with self.assertRaises(SpendDenied):
            self.store.release(
                reservation["reservation_id"],
                reason="not charged",
                verified_at=datetime.now(timezone.utc).isoformat(),
                executor_signature_b64="invalid",
            )
        bound = self.store.bind_provider_run(
            reservation["reservation_id"],
            claim_id="tinyfish-claim-nocharge-01",
            provider_run_id="run_failed_zero_steps",
            wallet_before_balance="12.00",
            wallet_before_as_of=datetime.now(timezone.utc).isoformat(),
            wallet_step_rate_usd="0.016",
        )
        verified_at = datetime.now(timezone.utc).isoformat()
        reason = "provider terminal failure; zero steps; wallet unchanged"
        signature = self.sign_executor(
            bound,
            outcome="not_charged",
            verified_at=verified_at,
            reason=reason,
        )
        released = self.store.release(
            reservation["reservation_id"],
            reason=reason,
            verified_at=verified_at,
            executor_signature_b64=signature,
        )
        self.assertEqual(released["state"], "released")
        self.assertEqual(released["provider_run_id"], "run_failed_zero_steps")

    def test_provider_run_wallet_snapshot_is_immutable(self):
        self.activate()
        reservation = self.reserve()
        claim_id = "tinyfish-claim-snapshot-01"
        self.store.claim_execution(reservation["reservation_id"], claim_id=claim_id)
        args = {
            "claim_id": claim_id,
            "provider_run_id": "run_wallet_snapshot",
            "wallet_before_balance": "12.00",
            "wallet_before_as_of": datetime.now(timezone.utc).isoformat(),
            "wallet_step_rate_usd": "0.016",
        }
        self.store.bind_provider_run(reservation["reservation_id"], **args)
        with self.assertRaises(SpendDenied):
            self.store.bind_provider_run(
                reservation["reservation_id"],
                **{**args, "wallet_before_balance": "11.99"},
            )

    def test_revocation_blocks_new_reservations_but_keeps_history(self):
        self.activate()
        reservation = self.reserve()
        self.store.revoke()
        self.assertFalse(self.store.summary()["active"])
        with self.assertRaises(SpendDenied):
            self.reserve(key="run-after-revoke-00001")
        self.assertIsNotNone(self.store.get_reservation(reservation["reservation_id"]))

    def test_changed_owner_public_key_invalidates_existing_mandate(self):
        self.activate()
        new_private = Ed25519PrivateKey.generate()
        new_pem = new_private.public_key().public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        ).decode("ascii")
        with patch.dict(os.environ, {"AGENTZ_SPEND_OWNER_PUBLIC_KEY_PEM": new_pem}):
            with self.assertRaises(SpendDenied):
                self.reserve()

    def test_disabled_credit_recurring_transfers_and_autoreload_are_rejected(self):
        for field in (
            "allow_auto_reload", "allow_recurring", "allow_transfers", "allow_credit"
        ):
            payload = self.mandate_payload(**{field: True})
            with self.assertRaises(SpendMandateError):
                self.store.activate(payload, self.sign(payload))

    def test_mandate_lifetime_and_budget_bounds_are_enforced(self):
        too_long = self.mandate_payload(
            expires_at=(datetime.now(timezone.utc) + timedelta(days=8)).isoformat()
        )
        with self.assertRaises(SpendMandateError):
            self.store.activate(too_long, self.sign(too_long))
        too_large = self.mandate_payload(max_total_minor=100_001)
        with self.assertRaises(SpendMandateError):
            self.store.activate(too_large, self.sign(too_large))


if __name__ == "__main__":
    unittest.main()
