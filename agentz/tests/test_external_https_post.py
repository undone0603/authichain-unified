"""Offline tests for the guarded arbitrary HTTPS POST capability."""
import hashlib
import json

import pytest

from agentz.integrations.external_https_post import (
    CONFIRMATION_TOKEN,
    ExternalHTTPSPostError,
    post_https,
    verify_post_evidence,
)


URL = "https://partner.example/api/demo?mode=fixture"


class FakeTransport:
    def __init__(self, status=200, response=b'{"ok":true}'):
        self.status = status
        self.response = response
        self.calls = []

    def __call__(self, method, url, headers, body, timeout, pinned_ip):
        self.calls.append((method, url, headers, body, timeout, pinned_ip))
        return self.status, {"content-type": "application/json"}, self.response


def allow_env():
    return {"EXTERNAL_HTTPS_POST_ALLOWED_HOSTS": "partner.example"}


def resolver(_host):
    return ["93.184.216.34"]


def test_post_arbitrary_path_body_and_query_with_hash_preservation(tmp_path):
    evidence = tmp_path / "post-001"
    body = b'{"jsonrpc":"2.0","method":"SendMessage","id":"demo-1"}'
    fake = FakeTransport(response=b'{"jsonrpc":"2.0","id":"demo-1","result":{"message":{}}}')

    request_url = URL + "&api_token=secret-value"
    result = post_https(
        request_url,
        body,
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer secret-test",
            "X-Amz-Security-Token": "aws-test-token",
            "X-Custom-Signature": "signature-test",
            "Api-Key": "partner-key-test",
        },
        confirm_external_post=True,
        confirmation=CONFIRMATION_TOKEN,
        evidence_dir=evidence,
        env=allow_env(),
        transport=fake,
        resolver=resolver,
    )

    assert result["ok"] is True
    assert result["http_status"] == 200
    assert fake.calls[0][0] == "POST"
    assert fake.calls[0][1] == request_url
    assert fake.calls[0][3] == body
    assert fake.calls[0][5] == "93.184.216.34"

    manifest = json.loads((evidence / "manifest.json").read_text())
    req = (evidence / "request-body.bin").read_bytes()
    resp = (evidence / "response-body.bin").read_bytes()
    assert req == body
    assert resp == b'{"jsonrpc":"2.0","id":"demo-1","result":{"message":{}}}'
    assert hashlib.sha256(req).hexdigest() == manifest["request"]["body_sha256"]
    assert hashlib.sha256(resp).hexdigest() == manifest["response"]["body_sha256"]
    assert manifest["request"]["headers"]["Authorization"] == "[REDACTED]"
    assert manifest["request"]["headers"]["X-Amz-Security-Token"] == "[REDACTED]"
    assert manifest["request"]["headers"]["X-Custom-Signature"] == "[REDACTED]"
    assert manifest["request"]["headers"]["Api-Key"] == "[REDACTED]"
    assert manifest["request"]["headers"]["Content-Type"] == "application/json"
    assert "secret-value" not in manifest["url"]
    assert manifest["url_sha256"] == hashlib.sha256(request_url.encode("utf-8")).hexdigest()
    assert verify_post_evidence(evidence)["ok"] is True


def test_requires_one_shot_confirmation_before_network_or_evidence(tmp_path):
    fake = FakeTransport()
    evidence = tmp_path / "not-created"

    with pytest.raises(ExternalHTTPSPostError) as exc:
        post_https(
            URL,
            b"payload",
            confirm_external_post=False,
            evidence_dir=evidence,
            env=allow_env(),
            transport=fake,
            resolver=resolver,
        )

    assert exc.value.code == "explicit_confirmation_required"
    assert fake.calls == []
    assert not evidence.exists()


def test_host_allowlist_is_default_deny(tmp_path):
    fake = FakeTransport()

    with pytest.raises(ExternalHTTPSPostError) as exc:
        post_https(
            URL,
            b"payload",
            confirm_external_post=True,
            confirmation=CONFIRMATION_TOKEN,
            evidence_dir=tmp_path / "blocked",
            env={},
            transport=fake,
            resolver=resolver,
        )

    assert exc.value.code == "host_not_allowlisted"
    assert fake.calls == []


def test_non_public_dns_answer_is_blocked_before_transport(tmp_path):
    fake = FakeTransport()

    with pytest.raises(ExternalHTTPSPostError) as exc:
        post_https(
            URL,
            b"payload",
            confirm_external_post=True,
            confirmation=CONFIRMATION_TOKEN,
            evidence_dir=tmp_path / "blocked",
            env=allow_env(),
            transport=fake,
            resolver=lambda _host: ["127.0.0.1"],
        )

    assert exc.value.code == "private_address_blocked"
    assert fake.calls == []


@pytest.mark.parametrize("url", [
    "http://partner.example/api",
    "https://user:pass@partner.example/api",
    "https://partner.example:444/api",
    "https://partner.example/api#fragment",
    "https://localhost/api",
])
def test_invalid_or_nondefault_url_is_rejected(tmp_path, url):
    fake = FakeTransport()
    with pytest.raises(ExternalHTTPSPostError):
        post_https(
            url,
            b"payload",
            confirm_external_post=True,
            confirmation=CONFIRMATION_TOKEN,
            evidence_dir=tmp_path / "blocked",
            env={"EXTERNAL_HTTPS_POST_ALLOWED_HOSTS": "partner.example,localhost"},
            transport=fake,
            resolver=resolver,
        )
    assert fake.calls == []


@pytest.mark.parametrize("headers", [
    {"Host": "attacker.example"},
    {"Content-Length": "1"},
    {"X-Test": "ok\r\nInjected: yes"},
])
def test_transport_control_or_injected_headers_are_rejected(tmp_path, headers):
    fake = FakeTransport()
    with pytest.raises(ExternalHTTPSPostError):
        post_https(
            URL,
            b"payload",
            headers=headers,
            confirm_external_post=True,
            confirmation=CONFIRMATION_TOKEN,
            evidence_dir=tmp_path / "blocked",
            env=allow_env(),
            transport=fake,
            resolver=resolver,
        )
    assert fake.calls == []


def test_redirect_is_recorded_but_never_followed(tmp_path):
    evidence = tmp_path / "redirect"
    fake = FakeTransport(status=302, response=b"redirect")
    result = post_https(
        URL,
        b"payload",
        confirm_external_post=True,
        confirmation=CONFIRMATION_TOKEN,
        evidence_dir=evidence,
        env=allow_env(),
        transport=fake,
        resolver=resolver,
    )

    assert result["ok"] is False
    assert result["outcome"] == "redirect_blocked"
    assert result["evidence_verification"]["ok"] is True
    assert len(fake.calls) == 1


def test_existing_evidence_directory_is_never_overwritten(tmp_path):
    evidence = tmp_path / "existing"
    evidence.mkdir()
    (evidence / "keep.txt").write_text("keep")
    fake = FakeTransport()

    with pytest.raises(ExternalHTTPSPostError) as exc:
        post_https(
            URL,
            b"payload",
            confirm_external_post=True,
            confirmation=CONFIRMATION_TOKEN,
            evidence_dir=evidence,
            env=allow_env(),
            transport=fake,
            resolver=resolver,
        )

    assert exc.value.code == "evidence_path_exists"
    assert (evidence / "keep.txt").read_text() == "keep"
    assert fake.calls == []
