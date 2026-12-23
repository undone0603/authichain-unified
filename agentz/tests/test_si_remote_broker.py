from __future__ import annotations

import base64
import io
import json
import uuid
from datetime import datetime, timedelta, timezone
from urllib.error import HTTPError
from email.message import Message

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import agentz.core.si_remote_broker as remote
from agentz.core.si_kernel import AuditRecorder, AuthorizationDenied, canonical_json, sha256_digest
from agentz.core.si_runtime import SIProductionRuntimeUnavailable


def b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode("ascii")


def public_b64(key: Ed25519PrivateKey) -> str:
    return b64(key.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    ))


class Response:
    status = 200

    def __init__(self, value):
        self.body = json.dumps(value, separators=(",", ":")).encode()
        self.headers = Message()
        self.headers["Content-Type"] = "application/json; charset=utf-8"
        self.closed = False

    def read(self, size=-1):
        return self.body[:size] if size >= 0 else self.body

    def close(self):
        self.closed = True


class BrokerFixture:
    def __init__(self, agent_key, broker_key, *, tamper_decision=False, tamper_ack=False, deny=False):
        self.agent_key = agent_key
        self.broker_key = broker_key
        self.tamper_decision = tamper_decision
        self.tamper_ack = tamper_ack
        self.deny = deny
        self.calls = []

    def open(self, request, timeout):
        self.calls.append(request.full_url)
        body = json.loads(request.data.decode())
        if not self._agent_signature_valid(body):
            raise AssertionError("AgentZ request signature was invalid")
        if request.full_url.endswith("/v1/authorize"):
            if self.deny:
                raise HTTPError(request.full_url, 403, "denied", {}, io.BytesIO(b'{"error":"policy denied"}'))
            now = datetime.now(timezone.utc)
            decision = {
                "protocol_version": "1",
                "request_id": body["request_id"],
                "task_id": body["task_envelope"]["task_id"],
                "delegation_jti": "delegation-fixture-0001",
                "agent_subject": body["agent_identity"]["subject"],
                "nonce_digest": "sha256:" + "1" * 64,
                "operation": body["action"]["operation"],
                "target": body["action"]["target"],
                "mode": body["action"]["mode"],
                "action_digest": sha256_digest({
                    "operation": body["action"]["operation"],
                    "target": body["action"]["target"],
                    "mode": body["action"]["mode"],
                    "request_digest": body["action"].get("request_digest"),
                }),
                "decision_id": str(uuid.uuid4()),
                "decision": "ALLOW",
                "reason": "fixture",
                "policy_version": "si-remote-policy-v1",
                "evaluated_at": now.isoformat().replace("+00:00", "Z"),
                "expires_at": (now + timedelta(seconds=25)).isoformat().replace("+00:00", "Z"),
                "dispatch_id": str(uuid.uuid4()),
                "receipt_id": "receipt-fixture-1",
                "receipt_digest": "sha256:" + "a" * 64,
            }
            signature = self.broker_key.sign(canonical_json({
                "domain_separator": "authichain-si-broker-decision/1",
                "decision": decision,
            }))
            signature = b64(signature)
            if self.tamper_decision:
                signature = b64(b"0" * 64)
            return Response({
                "decision": decision,
                "signature": signature,
                "keyId": remote._did_key(self.broker_key.public_key().public_bytes(
                    serialization.Encoding.Raw, serialization.PublicFormat.Raw
                )),
            })
        if request.full_url.endswith("/v1/dispatch/consume"):
            decision = body["decision"]
            now = datetime.now(timezone.utc)
            ack = {
                "protocol_version": "1",
                "dispatch_id": decision["dispatch_id"],
                "request_id": decision["request_id"],
                "redemption_request_id": body["request_id"],
                "agent_subject": body["agent_identity"]["subject"],
                "receipt_id": decision["receipt_id"],
                "action_digest": decision["action_digest"],
                "consumed_at": now.isoformat().replace("+00:00", "Z"),
                "expires_at": (now + timedelta(seconds=8)).isoformat().replace("+00:00", "Z"),
            }
            signature = self.broker_key.sign(canonical_json({
                "domain_separator": "authichain-si-broker-dispatch-ack/1",
                "ack": ack,
            }))
            if self.tamper_ack:
                signature = b"0" * 64
            return Response({
                "ack": ack, "signature": b64(signature),
                "keyId": remote._did_key(self.broker_key.public_key().public_bytes(
                    serialization.Encoding.Raw, serialization.PublicFormat.Raw
                )),
            })
        raise AssertionError("unexpected broker route")

    def _agent_signature_valid(self, body):
        signature = base64.b64decode(body.pop("agent_signature"))
        self.agent_key.public_key().verify(signature, canonical_json({
            "domain_separator": (
                "authichain-si-broker-request/1"
                if body.get("task_envelope") is not None
                else "authichain-si-dispatch-consume/1"
            ),
            "request": body,
        }))
        body["agent_signature"] = b64(signature)
        return True


def setup(monkeypatch, tmp_path, *, tamper_decision=False, tamper_ack=False, deny=False):
    agent_key = Ed25519PrivateKey.generate()
    broker_key = Ed25519PrivateKey.generate()
    agent_public = agent_key.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    agent_did = remote._did_key(agent_public)
    monkeypatch.setattr(remote, "AGENT_ID", "agent:authichain:agentz")
    monkeypatch.setattr(remote, "DID_WEB", "did:web:authichain.com:agents:agentz")
    monkeypatch.setattr(remote, "DID_KEY", agent_did)
    actor = {
        "issuer": remote.DID_WEB, "subject": remote.AGENT_ID,
        "audience": "agentz", "key_id": agent_did,
    }
    opener = BrokerFixture(agent_key, broker_key, tamper_decision=tamper_decision, tamper_ack=tamper_ack, deny=deny)
    broker = remote.RemoteSIExecutionBroker(
        endpoint="https://broker.example",
        broker_public_key=public_b64(broker_key),
        actor=actor,
        private_key=agent_key,
        audit=AuditRecorder(tmp_path / "si-audit.jsonl"),
        opener=opener,
    )
    envelope = {
        "task_id": "task-fixture-0001",
        "requesting_principal": {"subject": "did:example:owner"},
    }
    return broker, actor, envelope, opener


def test_remote_broker_redeems_signed_one_use_dispatch_before_action(monkeypatch, tmp_path):
    broker, actor, envelope, opener = setup(monkeypatch, tmp_path)
    evidence = []
    invoked = []

    def action():
        invoked.append(True)
        evidence.append({"kind": "si_action_result", "status": "ok"})
        return {"status": "ok"}

    result, decision, receipt = broker.execute(
        envelope, operation="agentz.workflow.read", target="workflow.fixture",
        mode="read", actor=actor, action=action, evidence=evidence,
    )
    assert result == {"status": "ok"}
    assert decision.allowed is True
    assert invoked == [True]
    assert len(opener.calls) == 2
    assert receipt.receipt_digest.startswith("sha256:")
    assert any(x.get("kind") == "authichain_si_broker_receipt" for x in receipt.evidence)
    assert any(x.get("kind") == "si_action_result" for x in receipt.evidence)
    assert (tmp_path / "si-audit.jsonl").exists()


def test_invalid_broker_signature_never_invokes_action(monkeypatch, tmp_path):
    broker, actor, envelope, _ = setup(monkeypatch, tmp_path, tamper_decision=True)
    invoked = []
    with pytest.raises(SIProductionRuntimeUnavailable):
        broker.execute(
            envelope, operation="agentz.workflow.read", target="workflow.fixture",
            mode="read", actor=actor, action=lambda: invoked.append(True),
        )
    assert invoked == []


def test_broker_denial_never_invokes_action(monkeypatch, tmp_path):
    broker, actor, envelope, _ = setup(monkeypatch, tmp_path, deny=True)
    invoked = []
    with pytest.raises(AuthorizationDenied):
        broker.execute(
            envelope, operation="agentz.workflow.read", target="workflow.fixture",
            mode="read", actor=actor, action=lambda: invoked.append(True),
        )
    assert invoked == []


def test_remote_broker_requires_https(monkeypatch, tmp_path):
    broker, actor, _, _ = setup(monkeypatch, tmp_path)
    with pytest.raises(SIProductionRuntimeUnavailable):
        remote.RemoteSIExecutionBroker(
            endpoint="http://broker.example",
            broker_public_key=public_b64(broker.private_key),
            actor=actor, private_key=broker.private_key,
            audit=AuditRecorder(tmp_path / "unused.jsonl"),
        )


def test_remote_broker_rejects_a_different_agent_signing_key(monkeypatch, tmp_path):
    broker, actor, _, _ = setup(monkeypatch, tmp_path)
    other = Ed25519PrivateKey.generate()
    with pytest.raises(SIProductionRuntimeUnavailable):
        remote.RemoteSIExecutionBroker(
            endpoint="https://broker.example",
            broker_public_key=public_b64(broker.private_key),
            actor=actor, private_key=other,
            audit=AuditRecorder(tmp_path / "unused.jsonl"),
        )


def test_invalid_dispatch_ack_never_invokes_action(monkeypatch, tmp_path):
    broker, actor, envelope, _ = setup(monkeypatch, tmp_path, tamper_ack=True)
    invoked = []
    with pytest.raises(SIProductionRuntimeUnavailable):
        broker.execute(
            envelope, operation="agentz.workflow.read", target="workflow.fixture",
            mode="read", actor=actor, action=lambda: invoked.append(True),
        )
    assert invoked == []
