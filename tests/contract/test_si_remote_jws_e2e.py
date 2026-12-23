"""End-to-end signed request/grant/receipt tests for the Python SI broker client."""
import base64
import json
from datetime import datetime, timedelta, timezone

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives import serialization

from agentz.core.si_kernel import canonical_json
from agentz.core.si_remote import RemoteBrokerError, RemoteExecutionBroker, RemoteReceiptUnavailable


def b64(value: bytes) -> str:
    return base64.b64encode(value).decode("ascii")


def b64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def decode_part(value: str) -> dict:
    padded = value + "=" * ((4 - len(value) % 4) % 4)
    return json.loads(base64.urlsafe_b64decode(padded))


def sign_jws(payload: dict, key: Ed25519PrivateKey) -> str:
    header = b64url(canonical_json({"alg": "EdDSA", "typ": "JWT"}))
    body = b64url(canonical_json(payload))
    signing_input = (header + "." + body).encode("ascii")
    return header + "." + body + "." + b64url(key.sign(signing_input))


class FakeResponse:
    def __init__(self, payload: dict):
        self.payload = payload

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def read(self):
        return json.dumps(self.payload).encode("utf-8")


class SignedBrokerStub:
    def __init__(self, broker_key, agent_key, *, mismatch=None):
        self.broker_key = broker_key
        self.agent_key = agent_key
        self.mismatch = mismatch
        self.agent_request = None
        self.action_body = None

    def __call__(self, request, timeout):
        assert request.get_header("Authorization") == "Bearer test-service-token"
        body = json.loads(request.data)
        if request.full_url.endswith("/v1/authorize"):
            self.action_body = body
            parts = body["agent_request_jws"].split(".")
            claims = decode_part(parts[1])
            self.agent_key.public_key().verify(
                base64.urlsafe_b64decode(parts[2] + "=" * ((4 - len(parts[2]) % 4) % 4)),
                (parts[0] + "." + parts[1]).encode("ascii"),
            )
            self.agent_request = claims
            grant = {
                "typ": "si-execution-grant",
                "receipt_id": "receipt-" + claims["task_id"],
                "task_id": claims["task_id"],
                "authorization_jti": claims["jti"],
                "action_digest": claims["action_digest"],
                "request_digest": claims["request_digest"],
                "operation": claims["operation"],
                "target": claims["target"],
                "mode": claims["mode"],
                "plan_digest": claims["plan_digest"],
                "policy_version": "test-policy/1",
                "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=2)).isoformat(),
            }
            if self.mismatch == "grant":
                grant["action_digest"] = "sha256:" + "0" * 64
            signing_key = self.broker_key if self.mismatch != "grant-signature" else Ed25519PrivateKey.generate()
            return FakeResponse({
                "allowed": True,
                "gate_status": "AUTHORIZED_FOR_SINGLE_DISPATCH",
                "grant_jws": sign_jws(grant, signing_key),
            })
        if request.full_url.endswith("/v1/complete"):
            grant = decode_part(body["grant_jws"].split(".")[1])
            receipt = {
                **grant,
                "typ": "si-execution-receipt",
                "status": body["status"],
                "result_digest": body["result_digest"],
                "result_semantics": "agent_reported_not_independently_verified",
                "completed_at": datetime.now(timezone.utc).isoformat(),
                "evidence": body.get("evidence", []),
            }
            if self.mismatch == "receipt":
                receipt["target"] = "github:attacker/other-repo"
            return FakeResponse({"completed": True, "receipt_jws": sign_jws(receipt, self.broker_key)})
        raise AssertionError("unexpected broker URL")


def setup_client(*, mismatch=None):
    owner_key = Ed25519PrivateKey.generate()
    agent_key = Ed25519PrivateKey.generate()
    broker_key = Ed25519PrivateKey.generate()
    broker_public = broker_key.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    stub = SignedBrokerStub(broker_key, agent_key, mismatch=mismatch)
    client = RemoteExecutionBroker(
        "https://si-broker.example",
        "test-service-token",
        b64(broker_public),
        lambda claims: sign_jws(claims, agent_key),
        opener=stub,
    )
    envelope = {
        "schema_version": "2.0.0",
        "task_id": "task-python-e2e-001",
        "delegation_jti": "standing-delegation-e2e-001",
        "replay_guard": {
            "jti": "owner-task-grant-e2e-001",
            "nonce": "owner-task-nonce-e2e-001",
            "single_use": True,
        },
        "executing_agent": {
            "subject": "did:key:agentz-e2e",
            "audience": "authichain-si-broker",
        },
    }
    return client, stub, envelope


def call(client, envelope, action):
    return client.execute_signed(
        envelope,
        owner_envelope_jws="owner-signed-task-grant",
        delegation_jws="owner-signed-standing-delegation",
        agent_attestation_jws="owner-signed-agent-attestation",
        operation="github.read_public_probe",
        target="github:undone0603/authichain-unified",
        mode="read",
        actor={"subject": "did:key:agentz-e2e", "audience": "authichain-si-broker"},
        action=action,
        request_payload={"path": "README.md", "ref": "main"},
        plan_digest="sha256:" + "c" * 64,
        risk_level="low",
    )


def test_python_client_signs_bound_agent_request_and_verifies_signed_completion():
    client, stub, envelope = setup_client()
    result, decision, receipt = call(client, envelope, lambda: {"http_status": 200, "path": "README.md"})
    assert result["http_status"] == 200
    assert decision.allowed is True
    assert receipt["result_semantics"] == "agent_reported_not_independently_verified"
    assert stub.agent_request["grant_jti"] == envelope["replay_guard"]["jti"]
    assert stub.agent_request["grant_nonce"] == envelope["replay_guard"]["nonce"]
    assert stub.agent_request["delegation_jti"] == envelope["delegation_jti"]
    assert stub.agent_request["task_id"] == envelope["task_id"]
    assert stub.action_body["delegation_jws"] == "owner-signed-standing-delegation"


def test_python_client_does_not_invoke_action_when_broker_grant_binding_is_wrong():
    client, _, envelope = setup_client(mismatch="grant")
    invoked = False

    def action():
        nonlocal invoked
        invoked = True
        return {"http_status": 200}

    with pytest.raises(RemoteBrokerError, match="exact authorized action"):
        call(client, envelope, action)
    assert invoked is False


def test_python_client_reports_unknown_if_completion_receipt_does_not_match_action():
    client, _, envelope = setup_client(mismatch="receipt")
    invoked = False

    def action():
        nonlocal invoked
        invoked = True
        return {"http_status": 200}

    with pytest.raises(RemoteReceiptUnavailable, match="does not match"):
        call(client, envelope, action)
    assert invoked is True
