import json
import tempfile
import unittest
from pathlib import Path

from scripts.evidence_provenance.sales_episode import create_episode, evaluate
from scripts.evidence_provenance.live_authority_gate import ACTIONS, SCHEMA
from scripts.evidence_provenance.sales_authority_journal import (
    ADAPTER_EXECUTION_ENABLED,
    assert_live_execution_disabled,
    authorization_event_summary,
    record_authorization_evaluation,
)


class SalesAuthorityJournalTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.db = self.root / "episodes.sqlite"
        self.episode_policy = self.root / "episode-policy.json"
        self.episode_policy.write_text(json.dumps({
            "schema": "authichain.commercial-authority-policy.v1",
            "mode": "shadow",
            "owner_authorization": {
                "authorization_id": "shadow-auth", "authorized_by": "owner",
                "approved_at": "2026-12-01T00:00:00Z", "expires_at": "2027-01-01T00:00:00Z"
            },
            "decision_rights": {"qualify": "autonomous"},
            "commercial_envelope": {
                "approved_offer_ids": ["offer:250"], "minimum_price": 250,
                "maximum_price": 250, "currency": "USD", "scope_reference": "scope:250",
                "spend_limit": 0, "new_paid_services_allowed": False
            }
        }), encoding="utf-8")
        self.live_policy = {
            "schema": SCHEMA, "enabled": False,
            "owner_authorization": {},
            "decision_rights": {action: "restricted" for action in ACTIONS},
            "commercial_envelope": {
                "offer_id": "offer:250", "currency": "USD", "minimum_price": 250,
                "maximum_price": 250, "scope_reference": "scope:250",
                "scope_sha256": "a" * 64, "spend_limit": 0,
                "new_paid_services_allowed": False
            },
            "allowed_counterparties": [], "allowed_channels": [],
            "allowed_production_record_types": [],
            "controls": {
                "require_counterparty_allowlist": True, "require_idempotency_key": True,
                "require_independent_appraisal": True, "require_revocation_check": True
            }
        }
        create_episode(self.db, self.episode_policy, "EP-AUTH", "prospect:1",
                       "offer:250", "agentz", {})

    def tearDown(self):
        self.tmp.cleanup()

    def test_disabled_policy_evaluation_is_persisted(self):
        intent = {
            "offer_id": "offer:250",
            "counterparty_ref": "buyer:1", "recipient_ref": "contact:1",
            "channel": "email", "content_sha256": "b" * 64,
            "opt_out_check_ref": "suppression:1", "message_policy_ref": "message-policy:1",
            "idempotency_key": "msg:1", "evidence_refs": ["evidence:lead:1"]
        }
        result = record_authorization_evaluation(
            self.db, "EP-AUTH", "communicate", "agentz", "send_message",
            intent, self.live_policy
        )
        self.assertEqual(result["verdict"], "DENIED")
        self.assertFalse(result["execution_performed"])
        self.assertFalse(result["adapter_invoked"])
        entries = authorization_event_summary(self.db, "EP-AUTH")
        self.assertEqual(len(entries), 1)
        payload = entries[0]["payload"]
        self.assertEqual(payload["action"], "send_message")
        self.assertEqual(payload["verdict"], "DENIED")
        self.assertEqual(payload["evidence_refs"], ["evidence:lead:1"])
        self.assertFalse(payload["execution_performed"])
        self.assertFalse(payload["adapter_invoked"])
        report = evaluate(self.db, "EP-AUTH")
        self.assertEqual(report["integrity"], "VALID")
        self.assertEqual(report["authorization_evaluation_count"], 1)
        self.assertEqual(report["authorization_evaluations"][0]["action"], "send_message")

    def test_same_intent_idempotent_replay_returns_original_journal_event(self):
        intent = {
            "offer_id": "offer:250",
            "counterparty_ref": "buyer:1", "recipient_ref": "contact:1",
            "channel": "email", "content_sha256": "b" * 64,
            "opt_out_check_ref": "suppression:1", "message_policy_ref": "message-policy:1",
            "idempotency_key": "msg:replay-1", "evidence_refs": ["evidence:lead:1"]
        }
        first = record_authorization_evaluation(
            self.db, "EP-AUTH", "communicate", "agentz", "send_message",
            intent, self.live_policy
        )
        second = record_authorization_evaluation(
            self.db, "EP-AUTH", "communicate", "agentz", "send_message",
            intent, self.live_policy
        )
        self.assertEqual(first["event_id"], second["event_id"])
        self.assertTrue(second["idempotent_replay"])
        self.assertEqual(len(authorization_event_summary(self.db, "EP-AUTH")), 1)

    def test_reused_idempotency_key_with_changed_intent_is_denied(self):
        first_intent = {
            "offer_id": "offer:250",
            "counterparty_ref": "buyer:1", "recipient_ref": "contact:1",
            "channel": "email", "content_sha256": "b" * 64,
            "opt_out_check_ref": "suppression:1", "message_policy_ref": "message-policy:1",
            "idempotency_key": "msg:conflict-1", "evidence_refs": ["evidence:lead:1"]
        }
        second_intent = dict(first_intent, content_sha256="c" * 64)
        record_authorization_evaluation(
            self.db, "EP-AUTH", "communicate", "agentz", "send_message",
            first_intent, self.live_policy
        )
        result = record_authorization_evaluation(
            self.db, "EP-AUTH", "communicate", "agentz", "send_message",
            second_intent, self.live_policy
        )
        self.assertEqual(result["verdict"], "DENIED")
        self.assertFalse(result["execution_performed"])
        self.assertTrue(any("different intent" in error for error in authorization_event_summary(self.db, "EP-AUTH")[-1]["payload"]["errors"]))

    def test_verification_callback_failure_is_review_and_persisted(self):
        policy = dict(self.live_policy)
        policy["enabled"] = True
        policy["activation"] = {
            "activation_reference": "activation:1", "activated_by": "owner",
            "activated_at": "2026-12-22T00:00:00Z",
            "independent_review_reference": "review:1"
        }
        policy["owner_authorization"] = {
            "authorization_id": "AUTH-1", "authorized_by": "owner",
            "approved_at": "2026-12-22T00:00:00Z", "expires_at": "2027-01-01T00:00:00Z",
            "signature_ref": "sig:1", "verification_key_ref": "key:1",
            "revocation_check_ref": "rev:1"
        }
        policy["decision_rights"] = {action: "autonomous" for action in ACTIONS}
        policy["allowed_counterparties"] = ["buyer:1"]
        policy["allowed_channels"] = ["email"]
        intent = {
            "offer_id": "offer:250",
            "counterparty_ref": "buyer:1", "recipient_ref": "contact:1",
            "channel": "email", "content_sha256": "b" * 64,
            "opt_out_check_ref": "suppression:1", "message_policy_ref": "message-policy:1",
            "idempotency_key": "msg:2", "evidence_refs": ["evidence:lead:1"]
        }
        def broken(*_args):
            raise OSError("verification unavailable")
        result = record_authorization_evaluation(
            self.db, "EP-AUTH", "communicate", "agentz", "send_message",
            intent, policy, owner_authorization_verifier=broken,
            independent_appraiser=lambda *_: True, revocation_checker=lambda *_: True
        )
        self.assertEqual(result["verdict"], "INDEPENDENT_REVIEW_REQUIRED")
        self.assertFalse(result["adapter_invoked"])
        self.assertIn("callback failed", authorization_event_summary(self.db, "EP-AUTH")[-1]["payload"]["missing_controls"][0])

    def test_live_dispatch_remains_hard_disabled(self):
        self.assertFalse(ADAPTER_EXECUTION_ENABLED)
        with self.assertRaisesRegex(RuntimeError, "LIVE_EXECUTION_DISABLED"):
            assert_live_execution_disabled()

    def test_adapter_interface_contracts_are_protocols_only(self):
        from scripts.evidence_provenance.sales_authority_journal import (
            MessageAdapter, PaymentAdapter, BindingTermsAdapter, ProductionRecordAdapter
        )
        self.assertTrue(all(getattr(x, "_is_protocol", False) for x in (
            MessageAdapter, PaymentAdapter, BindingTermsAdapter, ProductionRecordAdapter
        )))


if __name__ == "__main__":
    unittest.main()
