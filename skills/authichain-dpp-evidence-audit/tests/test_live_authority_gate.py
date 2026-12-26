import unittest
from datetime import datetime, timezone

from scripts.evidence_provenance.live_authority_gate import (
    ACTIONS, SCHEMA, VERDICT_CANDIDATE, VERDICT_DENY, VERDICT_REVIEW,
    authorize_intent, validate_policy,
)


class LiveAuthorityGateTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)
        self.policy = {
            "schema": SCHEMA, "enabled": True,
            "owner_authorization": {
                "authorization_id": "AUTH-250", "authorized_by": "owner:key-1",
                "approved_at": "2026-12-24T00:00:00Z", "expires_at": "2027-01-01T00:00:00Z",
                "signature_ref": "sig:owner-1", "verification_key_ref": "key:owner-1",
                "revocation_check_ref": "revocation:AUTH-250"
            },
            "activation": {
                "activation_reference": "activation:1", "activated_by": "owner:key-1",
                "activated_at": "2026-12-24T01:00:00Z",
                "independent_review_reference": "review:authority-policy-1"
            },
            "decision_rights": {action: "autonomous" for action in ACTIONS},
            "commercial_envelope": {
                "offer_id": "authichain-mcp-a2a-250", "currency": "USD",
                "minimum_price": 250, "maximum_price": 250,
                "scope_reference": "scope:250", "scope_sha256": "a" * 64,
                "spend_limit": 0, "new_paid_services_allowed": False
            },
            "allowed_counterparties": ["buyer:verified-1"],
            "allowed_channels": ["email"],
            "allowed_production_record_types": ["sales_episode_status"],
            "controls": {
                "require_counterparty_allowlist": True, "require_idempotency_key": True,
                "require_independent_appraisal": True, "require_revocation_check": True
            }
        }

    def callbacks(self):
        return {
            "owner_authorization_verifier": lambda policy, intent: True,
            "independent_appraiser": lambda action, intent: True,
            "revocation_checker": lambda ref: True,
            "now": self.now,
        }

    def test_inactive_template_cannot_authorize(self):
        policy = dict(self.policy, enabled=False)
        result = authorize_intent(policy, "send_message", {}, **self.callbacks())
        self.assertEqual(result["verdict"], VERDICT_DENY)
        self.assertFalse(result["execution_performed"])

    def test_policy_requires_separate_activation_record(self):
        policy = dict(self.policy)
        policy["activation"] = {}
        self.assertTrue(any("activation." in e for e in validate_policy(policy)))

    def test_missing_independent_controls_requires_review(self):
        result = authorize_intent(self.policy, "send_message", self.message_intent())
        self.assertEqual(result["verdict"], VERDICT_REVIEW)
        self.assertFalse(result["execution_performed"])

    def test_message_candidate_is_never_executable(self):
        result = authorize_intent(self.policy, "send_message", self.message_intent(), **self.callbacks())
        self.assertEqual(result["verdict"], VERDICT_CANDIDATE)
        self.assertFalse(result["execution_performed"])
        self.assertIn("intent_sha256", result)

    def test_offer_mismatch_is_denied(self):
        intent = self.message_intent()
        intent["offer_id"] = "different-offer"
        result = authorize_intent(self.policy, "send_message", intent, **self.callbacks())
        self.assertEqual(result["verdict"], VERDICT_DENY)
        self.assertTrue(any("offer_id" in e for e in result["errors"]))

    def test_non_allowlisted_counterparty_is_denied(self):
        intent = self.message_intent()
        intent["counterparty_ref"] = "buyer:unknown"
        result = authorize_intent(self.policy, "send_message", intent, **self.callbacks())
        self.assertEqual(result["verdict"], VERDICT_DENY)

    def test_payment_requires_independent_reconciliation(self):
        intent = {
            "offer_id": "authichain-mcp-a2a-250",
            "counterparty_ref": "buyer:verified-1", "payment_provider_ref": "provider:acct",
            "provider_receipt_ref": "receipt:1", "reconciliation_ref": "recon:1",
            "amount": 250, "currency": "USD", "reconciliation_status": "checkout_created",
            "idempotency_key": "pay:1", "evidence_refs": ["evidence:receipt"]
        }
        result = authorize_intent(self.policy, "accept_payment", intent, **self.callbacks())
        self.assertEqual(result["verdict"], VERDICT_DENY)
        self.assertTrue(any("reconciliation" in e for e in result["errors"]))

    def test_binding_terms_must_match_scope_digest(self):
        intent = {
            "offer_id": "authichain-mcp-a2a-250",
            "counterparty_ref": "buyer:verified-1", "legal_entity_ref": "entity:1",
            "representative_authority_ref": "authority:1", "terms_sha256": "b" * 64,
            "signature_evidence_ref": "signature:1", "scope_sha256": "c" * 64,
            "amount": 250, "currency": "USD", "idempotency_key": "contract:1",
            "evidence_refs": ["evidence:signature"]
        }
        result = authorize_intent(self.policy, "accept_binding_terms", intent, **self.callbacks())
        self.assertEqual(result["verdict"], VERDICT_DENY)
        self.assertTrue(any("scope" in e for e in result["errors"]))

    def test_production_write_requires_allowlisted_type_and_rollback(self):
        intent = {
            "offer_id": "authichain-mcp-a2a-250",
            "record_ref": "record:1", "record_type": "customer_master",
            "change_set_sha256": "d" * 64, "preimage_sha256": "e" * 64,
            "idempotency_key": "write:1", "rollback_plan_ref": "rollback:1",
            "validated_event_ref": "event:1", "rollback_test_ref": "rollback-test:1",
            "evidence_refs": ["evidence:validated-event"]
        }
        result = authorize_intent(self.policy, "write_production_record", intent, **self.callbacks())
        self.assertEqual(result["verdict"], VERDICT_DENY)
        self.assertTrue(any("not allowlisted" in e for e in result["errors"]))

    def message_intent(self):
        return {
            "offer_id": "authichain-mcp-a2a-250",
            "counterparty_ref": "buyer:verified-1", "recipient_ref": "contact:1",
            "channel": "email", "content_sha256": "f" * 64,
            "opt_out_check_ref": "suppression-check:1", "message_policy_ref": "message-policy:1",
            "idempotency_key": "message:1", "evidence_refs": ["evidence:qualified-lead"]
        }


if __name__ == "__main__":
    unittest.main()
