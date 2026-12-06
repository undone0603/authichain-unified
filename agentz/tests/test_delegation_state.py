from __future__ import annotations
import io
import json
from datetime import datetime, timedelta, timezone

import pytest

from agentz.core.delegation import DelegationDenied
from agentz.core.delegation_state import SupabaseDelegationStateStore

DELEGATION_ID = "synthetic-grant-0001"
DIGEST = "a" * 64
REQUEST = "b" * 64


class Response(io.BytesIO):
    status = 200
    def __enter__(self):
        return self
    def __exit__(self, *args):
        self.close()


def install(monkeypatch, payload, calls):
    def fake(request, timeout):
        calls.append((request, timeout))
        if isinstance(payload, Exception):
            raise payload
        return Response(json.dumps(payload).encode())
    monkeypatch.setattr("agentz.core.delegation_state.urlopen", fake)


def row(status="active", *, age=0, digest=DIGEST):
    checked = datetime.now(timezone.utc) - timedelta(seconds=age)
    return [{"delegation_id": DELEGATION_ID, "mandate_sha256": digest,
             "status": status, "checked_at": checked.isoformat()}]


def store():
    return SupabaseDelegationStateStore("https://example.supabase.co", "synthetic-test-key")


def test_active_and_revoked_status_are_read_uncached_no_store(monkeypatch):
    calls = []
    install(monkeypatch, row("active"), calls)
    assert store().is_delegation_revoked(DELEGATION_ID, DIGEST) is False
    install(monkeypatch, row("revoked"), calls)
    assert store().is_delegation_revoked(DELEGATION_ID, DIGEST) is True
    assert len(calls) == 2
    for request, _ in calls:
        assert "agentz_owner_delegation_current_status" in request.full_url
        assert request.get_header("Cache-control") == "no-cache, no-store, max-age=0"


def test_missing_unknown_stale_expired_and_changed_digest_fail_closed(monkeypatch):
    cases = [
        ([], "UNKNOWN_DELEGATION"),
        (row("mystery"), "REVOCATION_STATUS_UNKNOWN"),
        (row("active", age=301), "REVOCATION_STATUS_STALE"),
        (row("expired"), "EXPIRED"),
        (row("active", digest="c" * 64), "GRANT_CHANGED"),
    ]
    for payload, code in cases:
        install(monkeypatch, payload, [])
        with pytest.raises(DelegationDenied) as caught:
            store().is_delegation_revoked(DELEGATION_ID, DIGEST)
        assert caught.value.code == code


def test_unavailable_registry_is_not_reported_as_active(monkeypatch):
    install(monkeypatch, OSError("offline"), [])
    with pytest.raises(DelegationDenied) as caught:
        store().is_delegation_revoked(DELEGATION_ID, DIGEST)
    assert caught.value.code == "REVOCATION_STATUS_UNAVAILABLE"


@pytest.mark.parametrize(("result", "expected"), [
    ("claimed", "claimed"), ("revoked", "revoked"), ("replay", "replay"),
])
def test_atomic_claim_rpc_maps_only_explicit_results(monkeypatch, result, expected):
    calls = []
    install(monkeypatch, result, calls)
    assert store().claim_if_active(DELEGATION_ID, DIGEST, REQUEST, 123) == expected
    request, _ = calls[0]
    assert request.get_method() == "POST"
    assert request.full_url.endswith("/rpc/claim_agentz_delegation_effect")
    assert json.loads(request.data) == {
        "p_delegation_id": DELEGATION_ID,
        "p_mandate_sha256": DIGEST,
        "p_request_sha256": REQUEST,
    }


@pytest.mark.parametrize(("result", "code"), [
    ("expired", "EXPIRED"), ("unknown", "UNKNOWN_DELEGATION"),
    (None, "REVOCATION_STATUS_UNAVAILABLE"),
])
def test_atomic_claim_denials_never_become_claimed(monkeypatch, result, code):
    install(monkeypatch, result, [])
    with pytest.raises(DelegationDenied) as caught:
        store().claim_if_active(DELEGATION_ID, DIGEST, REQUEST, 123)
    assert caught.value.code == code
