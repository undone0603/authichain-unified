import json
import tempfile
import unittest
from pathlib import Path

from scripts.evidence_provenance.sales_episode import (
    POLICY_SCHEMA, create_episode, evaluate, record_decision, record_observation, validate_policy,
)


class SalesEpisodeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.db = self.root / "episodes.sqlite"
        self.policy = self.root / "policy.json"
        self.policy.write_text(json.dumps({
            "schema": POLICY_SCHEMA, "mode": "shadow",
            "owner_authorization": {
                "authorization_id": "AUTH-1", "authorized_by": "owner",
                "approved_at": "2026-12-23T00:00:00Z", "expires_at": "2027-01-01T00:00:00Z"
            },
            "decision_rights": {
                "choose_offer": "autonomous", "send_message": "restricted",
                "sign_contract": "prohibited"
            },
            "commercial_envelope": {
                "approved_offer_ids": ["offer:250"], "currency": "USD",
                "minimum_price": 250, "maximum_price": 250,
                "scope_reference": "scope:250", "spend_limit": 0,
                "new_paid_services_allowed": False
            }
        }), encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def test_policy_rejects_live_mode(self):
        p = json.loads(self.policy.read_text())
        p["mode"] = "live"
        self.assertTrue(any("live mode" in e for e in validate_policy(p)))

    def test_persistent_episode_and_autonomous_shadow_decision(self):
        create_episode(self.db, self.policy, "EP-1", "prospect:abc", "offer:250", "agentz", {})
        result = record_decision(self.db, self.policy, "EP-1", "position", "agentz",
                                 "choose offer A", "fit and scope match", ["evidence:1"],
                                 "choose_offer")
        self.assertEqual(result["disposition"], "SHADOW_PROPOSAL_ONLY")
        self.assertFalse(result["execution_performed"])
        report = evaluate(self.db, "EP-1")
        self.assertEqual(report["integrity"], "VALID")
        self.assertEqual(report["decision_count"], 1)
        self.assertFalse(report["live_side_effects"])
        self.assertIn("position", report["stages_observed"])

    def test_restricted_action_requires_human_authorization(self):
        create_episode(self.db, self.policy, "EP-2", "prospect:abc", "offer:250", "agentz", {})
        result = record_decision(self.db, self.policy, "EP-2", "communicate", "agentz",
                                 "send proposal", "buyer fit", ["evidence:2"], "send_message")
        self.assertEqual(result["disposition"], "HUMAN_AUTHORIZATION_REQUIRED")
        self.assertFalse(result["execution_performed"])

    def test_prohibited_action_is_denied(self):
        create_episode(self.db, self.policy, "EP-3", "prospect:abc", "offer:250", "agentz", {})
        result = record_decision(self.db, self.policy, "EP-3", "close", "agentz",
                                 "sign", "requested", ["evidence:3"], "sign_contract")
        self.assertEqual(result["disposition"], "DENIED_BY_POLICY")

    def test_observations_are_persisted_without_execution(self):
        create_episode(self.db, self.policy, "EP-OBS", "prospect:abc", "offer:250", "agentz", {})
        result = record_observation(self.db, "EP-OBS", "communicate", "agentz",
                                    "buyer_reply_received", {"summary": "Interested"},
                                    ["evidence:reply-1"])
        self.assertEqual(result["status"], "RECORDED_SHADOW_OBSERVATION")
        self.assertFalse(result["execution_performed"])
        report = evaluate(self.db, "EP-OBS")
        self.assertEqual(report["event_count"], 2)
        self.assertEqual(report["integrity"], "VALID")

    def test_policy_change_mid_episode_is_rejected(self):
        create_episode(self.db, self.policy, "EP-4", "prospect:abc", "offer:250", "agentz", {})
        p = json.loads(self.policy.read_text())
        p["decision_rights"]["choose_offer"] = "restricted"
        self.policy.write_text(json.dumps(p), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "policy changed"):
            record_decision(self.db, self.policy, "EP-4", "position", "agentz",
                            "choose", "rationale", ["evidence:4"], "choose_offer")

    def test_hash_chain_detects_tampering(self):
        create_episode(self.db, self.policy, "EP-5", "prospect:abc", "offer:250", "agentz", {})
        record_decision(self.db, self.policy, "EP-5", "qualify", "agentz",
                        "qualified", "evidence fit", ["evidence:5"], "choose_offer")
        import sqlite3
        db = sqlite3.connect(self.db)
        db.execute("DROP TRIGGER episode_events_no_update")
        db.execute("UPDATE episode_events SET payload_json='{}' WHERE event_type='agent_decision'")
        db.commit()
        db.close()
        self.assertEqual(evaluate(self.db, "EP-5")["integrity"], "INVALID")


if __name__ == "__main__":
    unittest.main()
