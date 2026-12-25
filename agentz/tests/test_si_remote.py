from __future__ import annotations

import base64
import json
from datetime import datetime, timedelta, timezone

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from agentz.core.si_remote import (
    RemoteExecutionBroker,
    RemoteBrokerError,
    RemoteReceiptUnavailable,
)


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def sign_jws(payload: dict, key: Ed25519PrivateKey) -> str:
    header = b64url(b'{"alg":"EdDSA","typ":"JWT"}')
    body = b64url(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode())
    message = (header + "." + body).encode("ascii")
    return header + "." + body + "." + b64url(key.sign(message))


def decode_jws_payload(token: str) -> dict:
    part = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * ((4 - len(part) % 4) % 4)))


def broker_fixture(monkeypatch):
    key = Ed25519PrivateKey.generate()
    public = key.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    public_b64 = base64.b64encode(public).decode()
    agent_payloads = []
    def agent_signer(payload):
        agent_payloads.append(payload)
        return "agent-jws-fixture"

    broker = RemoteExecutionBroker(
        "https://si-broker.example.test",
        "fixture-service-token",
        public_b64,
        agent_signer,
    )
    now = datetime.now(timezone.utc)
    base_grant = {
        "typ": "si-execution-grant",
        "receipt_id": "receipt-001",
        "task_id": "task-0001",
        "authorization_jti": "",
        "action_digest": "",
        "request_digest": "",
        "operation": "read_public_data",
        "target": "dataset:counties",
        "mode": "read",
        "policy_version": "authichain-si-policy/1",
        "expires_at": (now + timedelta(minutes=2)).isoformat(),
    }
    calls = []
    def fake_post(path, body):
        calls.append((path, body))
        if path == "/v1/authorize":
            request = agent_payloads[-1]
            grant = {
                **base_grant,
                "authorization_jti": request["jti"],
                "action_digest": request["action_digest"],
                "request_digest": request["request_digest"],
                "plan_digest": request["plan_digest"],
            }
            return {
                "allowed": True,
                "gate_status": "AUTHORIZED_FOR_SINGLE_DISPATCH",
                "grant_jws": sign_jws(grant, key),
            }
        grant = decode_jws_payload(body["grant_jws"])
        receipt = {
            **grant,
            "typ": "si-execution-receipt",
            "status": body["status"],
            "result_digest": body["result_digest"],
            "result_semantics": "agent_reported_not_independently_verified",
        }
        return {"completed": True, "receipt_jws": sign_jws(receipt, key)}
    monkeypatch.setattr(broker, "_post", fake_post)
    return broker, calls, agent_payloads, key


def args():
    # v2 single-use task grant bound to a separate standing delegation.
    return {
        "schema_version": "2.0.0",
        "task_id": "task-0001",
        "delegation_jti": "standing-delegation-0001",
        "replay_guard": {"jti": "task-grant-0001", "nonce": "nonce-0001", "single_use": True},
        "requesting_principal": {"subject": "owner", "audience": "agentz"},
        "executing_agent": {"subject": "agentz", "audience": "agentz"},
        "permitted_actions": [{
            "operation": "read_public_data",
            "target": "dataset:counties",
            "mode": "read",
        }],
    }


def test_remote_broker_authorizes_then_executes_then_verifies_receipt(monkeypatch):
    broker, calls, signed, _ = broker_fixture(monkeypatch)
    executed = []
    result, decision, receipt = broker.execute_signed(
        args(),
        owner_envelope_jws="owner-jws",
        agent_attestation_jws="agent-attestation-jws",
        delegation_jws="standing-delegation-jws",
        operation="read_public_data",
        target="dataset:counties",
        mode="read",
        actor={"subject": "agentz", "audience": "agentz"},
        action=lambda: executed.append(True) or {"count": 1},
        request_payload={"query": "counties"},
        plan_digest="sha256:" + "a" * 64,
        risk_level="low",
    )
    assert result == {"count": 1}
    assert executed == [True]
    assert decision.allowed is True
    assert receipt["status"] == "executed"
    assert [path for path, _ in calls] == ["/v1/authorize", "/v1/complete"]
    assert signed[0]["plan_digest"] == "sha256:" + "a" * 64
    assert signed[0]["delegation_jti"] == "standing-delegation-0001"
    assert signed[0]["grant_jti"] == "task-grant-0001"
    assert calls[0][1]["delegation_jws"] == "standing-delegation-jws"


def test_remote_broker_requires_standing_delegation_before_contacting_broker(monkeypatch):
    broker, calls, _, _ = broker_fixture(monkeypatch)
    executed = []
    with pytest.raises(RemoteBrokerError, match="standing delegation"):
        broker.execute_signed(
            args(), owner_envelope_jws="owner", agent_attestation_jws="attestation",
            operation="read_public_data", target="dataset:counties", mode="read",
            actor={"subject": "agentz", "audience": "agentz"},
            action=lambda: executed.append(True), request_payload=None,
            plan_digest="sha256:" + "d" * 64, risk_level="low",
        )
    assert executed == [] and calls == []


def test_remote_broker_denial_never_calls_action(monkeypatch):
    broker, _, _, _ = broker_fixture(monkeypatch)
    monkeypatch.setattr(broker, "_post", lambda path, body: {
        "allowed": False, "gate_status": "HOLD", "code": "OWNER_APPROVAL_REQUIRED"
    })
    executed = []
    with pytest.raises(RemoteBrokerError, match="OWNER_APPROVAL_REQUIRED"):
        broker.execute_signed(
            args(), owner_envelope_jws="owner", agent_attestation_jws="attestation",
            delegation_jws="standing-delegation-jws",
            operation="read_public_data", target="dataset:counties", mode="read",
            actor={"subject": "agentz", "audience": "agentz"},
            action=lambda: executed.append(True), request_payload=None,
            plan_digest="sha256:" + "b" * 64, risk_level="low",
        )
    assert executed == []


def test_remote_broker_receipt_mismatch_is_not_reported_as_success(monkeypatch):
    broker, calls, signed, key = broker_fixture(monkeypatch)
    executed = []
    def fake_post(path, body):
        if path == "/v1/authorize":
            request = signed[-1]
            grant = {
                "typ": "si-execution-grant", "receipt_id": "receipt-002",
                "task_id": "task-0001", "authorization_jti": request["jti"],
                "action_digest": request["action_digest"], "request_digest": request["request_digest"],
                "plan_digest": request["plan_digest"],
                "operation": "read_public_data", "target": "dataset:counties", "mode": "read",
                "policy_version": "authichain-si-policy/1",
                "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=2)).isoformat(),
            }
            return {"allowed": True, "gate_status": "AUTHORIZED_FOR_SINGLE_DISPATCH",
                    "grant_jws": sign_jws(grant, key)}
        receipt = {"typ": "si-execution-receipt", "receipt_id": "wrong", "task_id": "task-0001",
                   "action_digest": "wrong", "result_digest": body["result_digest"], "status": "executed"}
        return {"completed": True, "receipt_jws": sign_jws(receipt, key)}
    monkeypatch.setattr(broker, "_post", fake_post)
    with pytest.raises(RemoteReceiptUnavailable):
        broker.execute_signed(
            args(), owner_envelope_jws="owner", agent_attestation_jws="attestation",
            delegation_jws="standing-delegation-jws",
            operation="read_public_data", target="dataset:counties", mode="read",
            actor={"subject": "agentz", "audience": "agentz"},
            action=lambda: executed.append(True) or {"ok": True}, request_payload=None,
            plan_digest="sha256:" + "c" * 64, risk_level="low",
        )
    assert executed == [True]
