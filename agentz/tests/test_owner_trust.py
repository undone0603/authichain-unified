from __future__ import annotations

import io
import json

import pytest

from agentz.core.owner_trust import (
    EXPECTED_FINGERPRINT,
    GITHUB_KEY_ID,
    KEYS_URL,
    OWNER_PRINCIPAL,
    GitHubOwnerKeyResolver,
    OwnerKeyLookupUnavailable,
)


PUBLIC_LINE = (
    "ssh-ed25519 "
    "AAAAC3NzaC1lZDI1NTE5AAAAIIt7FYeiXQUGD+PBdlAcx5rXCfc7Q1qp4bqvZ3O08xt6"
)


class Response(io.BytesIO):
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()


def install_response(monkeypatch, payload, calls):
    def fake_urlopen(request, timeout):
        calls.append((request, timeout))
        return Response(json.dumps(payload).encode())
    monkeypatch.setattr("agentz.core.owner_trust.urlopen", fake_urlopen)


def record(key=PUBLIC_LINE):
    return {"id": int(GITHUB_KEY_ID), "key": key}


def test_pinned_key_is_parsed_and_live_checked_twice(monkeypatch):
    calls = []
    install_response(monkeypatch, [record()], calls)
    resolver = GitHubOwnerKeyResolver()
    key = resolver.get_owner_public_key(OWNER_PRINCIPAL, GITHUB_KEY_ID)
    assert isinstance(key, bytes) and len(key) == 32
    assert resolver.is_owner_key_revoked(OWNER_PRINCIPAL, GITHUB_KEY_ID) is False
    assert len(calls) == 2  # no process cache
    for request, timeout in calls:
        assert request.full_url == KEYS_URL
        assert request.get_method() == "GET"
        assert request.get_header("Cache-control") == "no-cache, no-store, max-age=0"
        assert request.get_header("Authorization") is None
        assert timeout == 5.0


def test_nonmatching_identity_is_not_resolved():
    resolver = GitHubOwnerKeyResolver()
    assert resolver.get_owner_public_key("github:someone-else", GITHUB_KEY_ID) is None
    assert resolver.get_owner_public_key(OWNER_PRINCIPAL, "other-key") is None


def test_missing_key_is_revoked_not_active(monkeypatch):
    calls = []
    install_response(monkeypatch, [], calls)
    resolver = GitHubOwnerKeyResolver()
    assert resolver.get_owner_public_key(OWNER_PRINCIPAL, GITHUB_KEY_ID) is None
    assert resolver.is_owner_key_revoked(OWNER_PRINCIPAL, GITHUB_KEY_ID) is True


def test_changed_fingerprint_is_not_resolved(monkeypatch):
    calls = []
    install_response(monkeypatch, [record("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")], calls)
    resolver = GitHubOwnerKeyResolver()
    assert resolver.get_owner_public_key(OWNER_PRINCIPAL, GITHUB_KEY_ID) is None
    assert resolver.is_owner_key_revoked(OWNER_PRINCIPAL, GITHUB_KEY_ID) is True


def test_duplicate_id_fails_closed(monkeypatch):
    calls = []
    install_response(monkeypatch, [record(), record()], calls)
    with pytest.raises(OwnerKeyLookupUnavailable):
        GitHubOwnerKeyResolver().get_owner_public_key(OWNER_PRINCIPAL, GITHUB_KEY_ID)


def test_api_failure_is_not_misreported_as_revocation(monkeypatch):
    def fail(*args, **kwargs):
        raise OSError("network unavailable")
    monkeypatch.setattr("agentz.core.owner_trust.urlopen", fail)
    with pytest.raises(OwnerKeyLookupUnavailable):
        GitHubOwnerKeyResolver().is_owner_key_revoked(OWNER_PRINCIPAL, GITHUB_KEY_ID)
