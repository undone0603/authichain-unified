"""Offline tests for captured A2A request/response bodies and correlation evidence."""
import hashlib
import json

import pytest

from agentz.integrations import a2a_client
from agentz.integrations.a2a_evidence import (
    EvidenceCaptureError,
    capture_a2a_send_message,
    verify_exchange_manifest,
)


HOST = "partner.example"
ORIGIN = "https://" + HOST
CARD = {
    "name": "Fictional supplier review agent",
    "version": "1.0",
    "supportedInterfaces": [{
        "url": ORIGIN + "/a2a",
        "protocolBinding": "JSONRPC",
        "protocolVersion": "1.0",
    }],
    "skills": [{"id": "review_supplier_demo", "name": "Fictional review"}],
}


class FakeTransport:
    def __init__(self, response_factory=None):
        self.calls = []
        self.response_factory = response_factory

    def __call__(self, method, url, headers, body, timeout, pinned_ip):
        self.calls.append((method, url, headers, body, timeout, pinned_ip))
        if method == "GET":
            return 200, {
                "content-type": "application/json",
                "X-Amz-Security-Token": "fake-provider-token",
                "X-Custom-Signature": "fake-signature",
            }, json.dumps(CARD).encode()
        request = json.loads(body)
        response = self.response_factory(request) if self.response_factory else {
            "jsonrpc": "2.0",
            "id": request["id"],
            "result": {"message": {"messageId": "fixture-1", "role": "ROLE_AGENT"}},
        }
        return 200, {
            "content-type": "application/json",
            "X-Amz-Security-Token": "fake-provider-token",
            "X-Custom-Signature": "fake-signature",
        }, json.dumps(response).encode()


def env():
    return {
        "A2A_ALLOWED_HOSTS": HOST,
        "A2A_SKILL_ALLOWLIST": HOST + ":review_supplier_demo",
    }


def resolver(_host):
    return ["93.184.216.34"]


def test_capture_saves_request_response_bytes_and_verifies_correlation(tmp_path):
    evidence_dir = tmp_path / "a2a-capture-001"
    fake = FakeTransport()
    result = capture_a2a_send_message(
        ORIGIN,
        "review_supplier_demo",
        "compare",
        confirm_external_send=True,
        confirmation=a2a_client.CONFIRMATION_TOKEN,
        evidence_dir=evidence_dir,
        env=env(),
        transport=fake,
        resolver=resolver,
        audit_path=tmp_path / "agentic-events.jsonl",
    )

    assert result["ok"] is True
    assert result["http_post_count"] == 1
    assert [call[0] for call in fake.calls] == ["GET", "POST"]

    manifest = json.loads((evidence_dir / "manifest.json").read_text())
    get = next(item for item in manifest["exchanges"] if item["method"] == "GET")
    assert get["response_headers"]["x-amz-security-token"] == "[REDACTED]"
    assert get["response_headers"]["x-custom-signature"] == "[REDACTED]"
    post = next(item for item in manifest["exchanges"] if item["method"] == "POST")
    request_body = (evidence_dir / post["request_body_file"]).read_bytes()
    response_body = (evidence_dir / post["response_body_file"]).read_bytes()
    request = json.loads(request_body)
    response = json.loads(response_body)

    assert request["method"] == "SendMessage"
    assert request["params"]["message"]["parts"] == [{"text": "compare"}]
    assert response["id"] == request["id"]
    assert post["request_body_sha256"] == hashlib.sha256(request_body).hexdigest()
    assert post["response_body_sha256"] == hashlib.sha256(response_body).hexdigest()
    assert result["verification"]["jsonrpc_posts_verified"] == 1
    assert result["commercial_acceptance"] == "NOT_ASSERTED"


def test_verifier_rejects_correlated_response_mismatch(tmp_path):
    evidence_dir = tmp_path / "bad-capture"
    fake = FakeTransport(response_factory=lambda _request: {
        "jsonrpc": "2.0",
        "id": "wrong-request-id",
        "result": {"message": {}},
    })
    result = capture_a2a_send_message(
        ORIGIN,
        "review_supplier_demo",
        "compare",
        confirm_external_send=True,
        confirmation=a2a_client.CONFIRMATION_TOKEN,
        evidence_dir=evidence_dir,
        env=env(),
        transport=fake,
        resolver=resolver,
        audit_path=tmp_path / "agentic-events.jsonl",
    )

    assert result["ok"] is False
    assert result["verification"]["ok"] is False
    with pytest.raises(EvidenceCaptureError):
        verify_exchange_manifest(evidence_dir)


def test_capture_refuses_existing_evidence_directory(tmp_path):
    evidence_dir = tmp_path / "existing"
    evidence_dir.mkdir()
    fake = FakeTransport()
    with pytest.raises(EvidenceCaptureError):
        capture_a2a_send_message(
            ORIGIN,
            "review_supplier_demo",
            "compare",
            confirm_external_send=True,
            confirmation=a2a_client.CONFIRMATION_TOKEN,
            evidence_dir=evidence_dir,
            env=env(),
            transport=fake,
            resolver=resolver,
            audit_path=tmp_path / "agentic-events.jsonl",
        )
    assert fake.calls == []



def test_manifest_does_not_echo_credentials_from_rejected_agent_origin(tmp_path):
    evidence_dir = tmp_path / "redacted-origin"
    fake = FakeTransport()
    result = capture_a2a_send_message(
        "https://user:origin-password@partner.example/?access_token=query-secret",
        "review_supplier_demo",
        "compare",
        confirm_external_send=True,
        confirmation=a2a_client.CONFIRMATION_TOKEN,
        evidence_dir=evidence_dir,
        env=env(),
        transport=fake,
        resolver=resolver,
        audit_path=tmp_path / "agentic-events.jsonl",
    )

    manifest_text = (evidence_dir / "manifest.json").read_text()
    assert result["ok"] is False
    assert fake.calls == []
    assert "https://partner.example" in manifest_text
    assert "origin-password" not in manifest_text
    assert "query-secret" not in manifest_text
