"""Cross-language SI broker contract tests using the shared JSON vector."""
from __future__ import annotations

import json
import unittest
from pathlib import Path

from agentz.core.si_kernel import sha256_digest
from agentz.core.si_remote import RemoteBrokerError, RemoteExecutionBroker

FIXTURE = Path(__file__).parents[1] / "fixtures" / "si_remote_broker_conformance_v1.json"


class TestSIRemoteBrokerConformance(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.vector = json.loads(FIXTURE.read_text(encoding="utf-8"))
        cls.owner = cls.vector["owner_envelope"]
        cls.request = cls.vector["agent_request"]

    def test_request_digest_is_canonical(self):
        self.assertEqual(
            sha256_digest(self.request["request_payload"]),
            self.vector["expected_digests"]["request_digest"],
        )

    def test_action_digest_uses_broker_canonical_fields(self):
        request_digest = sha256_digest(self.request["request_payload"])
        action = {key: self.request[key] for key in self.vector["action_digest_fields"]
                  if key != "request_digest"}
        action["request_digest"] = request_digest
        self.assertEqual(
            set(action),
            {"task_id", "operation", "target", "mode", "request_digest"},
        )
        self.assertEqual(
            sha256_digest(action),
            self.vector["expected_digests"]["action_digest"],
        )

    def test_agent_request_binds_owner_grant_identifiers(self):
        guard = self.owner["replay_guard"]
        self.assertEqual(self.request["grant_jti"], guard["jti"])
        self.assertEqual(self.request["grant_nonce"], guard["nonce"])
        self.assertEqual(self.request["delegation_jti"], self.owner["delegation_jti"])
        self.assertNotEqual(self.request["jti"], guard["jti"])
        self.assertTrue(guard["single_use"])

    def test_payload_or_action_mutation_changes_digest(self):
        request_digest = sha256_digest(self.request["request_payload"])
        original = {
            "task_id": self.request["task_id"],
            "operation": self.request["operation"],
            "target": self.request["target"],
            "mode": self.request["mode"],
            "request_digest": request_digest,
        }
        for field, changed in (
            ("task_id", "task-conformance-002"),
            ("operation", "github.write"),
            ("target", "github:other/repo"),
            ("mode", "write"),
        ):
            mutated = dict(original, **{field: changed})
            self.assertNotEqual(sha256_digest(original), sha256_digest(mutated), field)
        changed_payload = dict(self.request["request_payload"], path="different.md")
        self.assertNotEqual(request_digest, sha256_digest(changed_payload))


def test_remote_client_requires_v2_task_grant_and_separate_delegation():
    import base64
    broker = RemoteExecutionBroker(
        "https://broker.example",
        "unit-service-token",
        base64.b64encode(bytes(32)).decode("ascii"),
        lambda claims: "unused",
    )
    common = dict(
        owner_envelope_jws="owner.jws",
        agent_attestation_jws="attestation.jws",
        operation="github.read_public_probe",
        target="github:undone0603/authichain-unified",
        mode="read",
        actor={"subject": "did:key:agentz", "audience": "authichain-si-broker"},
        action=lambda: {"ok": True},
        request_payload={"url": "https://github.com/undone0603/authichain-unified"},
        plan_digest="sha256:" + "a" * 64,
        risk_level="low",
    )
    with unittest.TestCase().assertRaises(RemoteBrokerError):
        broker.execute_signed({"task_id": "legacy-task"}, **common)
    with unittest.TestCase().assertRaises(RemoteBrokerError):
        broker.execute_signed({
            "schema_version": "2.0.0",
            "task_id": "task-v2",
            "delegation_jti": "standing-jti",
            "replay_guard": {"jti": "task-jti", "nonce": "task-nonce", "single_use": True},
        }, **common)


if __name__ == "__main__":
    unittest.main()
