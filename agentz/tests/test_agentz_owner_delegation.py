from __future__ import annotations

import base64
import hashlib
import threading

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from agentz.core.delegation import (
    DELEGATION_AUDIENCE, DelegationDenied, DelegationVerifier, EffectRequest,
    bind_effect_authorizer,
)
from agentz.core.modes import ExecutionContext, Mode

SUBJECT = "did:web:authichain.com:agents:agentz"
ISSUER, KID, NOW = "did:example:synthetic-owner", "synthetic-owner-key-1", 1_800_000_000
REQUEST = EffectRequest("synthetic_probe", "synthetic_handler", "read_fixture",
                        hashlib.sha256(b"synthetic read-only fixture").hexdigest())


class SyntheticOwnerKeys:
    def __init__(self, public_key: bytes):
        self.public_key, self.revoked, self.unavailable = public_key, False, False

    def get_owner_public_key(self, issuer: str, kid: str):
        if self.unavailable:
            raise OSError("synthetic trust store unavailable")
        return self.public_key if (issuer, kid) == (ISSUER, KID) else None

    def is_owner_key_revoked(self, issuer: str, kid: str):
        if self.unavailable:
            raise OSError("synthetic trust store unavailable")
        return self.revoked


class SyntheticState:
    """Test-only atomic revocation/replay state; not a production adapter."""
    def __init__(self):
        self.revoked, self.claimed, self.unavailable = set(), set(), False
        self.lock = threading.Lock()

    def is_delegation_revoked(self, delegation_id: str, grant_sha256: str):
        if self.unavailable:
            raise OSError("synthetic state store unavailable")
        with self.lock:
            return delegation_id in self.revoked

    def revoke(self, delegation_id: str):
        with self.lock:
            self.revoked.add(delegation_id)

    def claim_if_active(self, delegation_id: str, grant_sha256: str, request_sha256: str, now: int):
        if self.unavailable:
            raise OSError("synthetic state store unavailable")
        with self.lock:
            if delegation_id in self.revoked:
                return "revoked"
            if delegation_id in self.claimed:
                return "replay"
            self.claimed.add(delegation_id)
            return "claimed"


def fixture():
    private = Ed25519PrivateKey.generate()
    public = private.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    keys, state = SyntheticOwnerKeys(public), SyntheticState()
    return private, keys, state, DelegationVerifier(keys, state, expected_subject=SUBJECT)


def signed_grant(private, *, request=REQUEST, delegation_id="synthetic-grant-0001", **changes):
    payload = {
        "version": 1, "issuer": ISSUER, "kid": KID, "subject": SUBJECT,
        "audience": DELEGATION_AUDIENCE, "delegation_id": delegation_id,
        "issued_at": NOW - 10, "not_before": NOW - 5, "expires_at": NOW + 120,
        "workflow_id": request.workflow_id, "handler": request.handler,
        "effect_id": request.effect_id, "request_sha256": request.request_sha256,
        "permissions": ["execute_effect"], "spend_limit_usd": 0,
        "redelegation_allowed": False,
    }
    payload.update(changes)
    sig = private.sign(DelegationVerifier.canonical_payload(payload))
    return {"payload": payload, "signature": base64.urlsafe_b64encode(sig).decode().rstrip("=")}


def context(authorizer):
    return ExecutionContext(Mode.AUTO, REQUEST.workflow_id, verbose=False,
                            handler=REQUEST.handler, effect_authorizer=authorizer)


def test_valid_grant_reaches_exactly_one_bound_effect():
    private, _, _, verifier = fixture()
    grant = signed_grant(private)
    permit = verifier.authorize_at_admission(grant, REQUEST, now=NOW)
    ctx, effects = context(bind_effect_authorizer(verifier, grant, permit, clock=lambda: NOW)), []
    ctx.step("synthetic read-only operation", lambda: effects.append("ran"),
             effect_id=REQUEST.effect_id, request_sha256=REQUEST.request_sha256)
    assert effects == ["ran"]


def test_revocation_after_admission_blocks_before_callback():
    private, _, state, verifier = fixture()
    grant = signed_grant(private)
    permit = verifier.authorize_at_admission(grant, REQUEST, now=NOW)
    state.revoke(permit.delegation_id)  # revocation occurs after admission
    ctx = context(bind_effect_authorizer(verifier, grant, permit, clock=lambda: NOW + 1))
    effects = []
    with pytest.raises(DelegationDenied) as caught:
        ctx.step("must not run", lambda: effects.append("ran"),
                 effect_id=REQUEST.effect_id, request_sha256=REQUEST.request_sha256)
    assert caught.value.code == "GRANT_REVOKED"
    assert effects == []


def test_replay_cannot_execute_twice():
    private, _, _, verifier = fixture()
    grant = signed_grant(private)
    permit = verifier.authorize_at_admission(grant, REQUEST, now=NOW)
    ctx = context(bind_effect_authorizer(verifier, grant, permit, clock=lambda: NOW))
    effects = []
    ctx.step("first", lambda: effects.append(1), effect_id=REQUEST.effect_id,
             request_sha256=REQUEST.request_sha256)
    with pytest.raises(DelegationDenied) as caught:
        ctx.step("second", lambda: effects.append(2), effect_id=REQUEST.effect_id,
                 request_sha256=REQUEST.request_sha256)
    assert caught.value.code == "REPLAY"
    assert effects == [1]


@pytest.mark.parametrize(("change", "code"), [
    ({"audience": "agentz://other"}, "WRONG_AUDIENCE"),
    ({"effect_id": "other_effect"}, "SCOPE_MISMATCH"),
    ({"subject": "did:attacker"}, "WRONG_SUBJECT"),
    ({"spend_limit_usd": 1}, "SCOPE_MISMATCH"),
    ({"redelegation_allowed": True}, "SCOPE_MISMATCH"),
    ({"expires_at": NOW + 600}, "TTL_TOO_LONG"),
    ({"not_before": NOW + 1}, "NOT_YET_VALID"),
    ({"expires_at": NOW}, "EXPIRED"),
])
def test_scope_and_time_failures(change, code):
    private, _, _, verifier = fixture()
    with pytest.raises(DelegationDenied) as caught:
        verifier.authorize_at_admission(signed_grant(private, **change), REQUEST, now=NOW)
    assert caught.value.code == code


def test_untrusted_signature_and_revoked_owner_key_fail_closed():
    private, keys, _, verifier = fixture()
    attacker = Ed25519PrivateKey.generate()
    with pytest.raises(DelegationDenied) as caught:
        verifier.authorize_at_admission(signed_grant(attacker), REQUEST, now=NOW)
    assert caught.value.code == "SIGNATURE_INVALID"
    keys.revoked = True
    with pytest.raises(DelegationDenied) as caught:
        verifier.authorize_at_admission(signed_grant(private, delegation_id="synthetic-grant-0002"), REQUEST, now=NOW)
    assert caught.value.code == "OWNER_KEY_REVOKED"


def test_unavailable_trust_or_revocation_store_fails_closed():
    private, keys, state, verifier = fixture()
    grant = signed_grant(private)
    keys.unavailable = True
    with pytest.raises(DelegationDenied) as caught:
        verifier.authorize_at_admission(grant, REQUEST, now=NOW)
    assert caught.value.code == "OWNER_TRUST_UNAVAILABLE"
    keys.unavailable = False
    state.unavailable = True
    with pytest.raises(DelegationDenied) as caught:
        verifier.authorize_at_admission(grant, REQUEST, now=NOW)
    assert caught.value.code == "REVOCATION_STATUS_UNAVAILABLE"


def test_no_authorizer_or_missing_effect_binding_blocks_action():
    effects = []
    ctx = ExecutionContext(Mode.AUTO, REQUEST.workflow_id, verbose=False, handler=REQUEST.handler)
    with pytest.raises(DelegationDenied) as caught:
        ctx.step("no grant", lambda: effects.append("ran"), effect_id=REQUEST.effect_id,
                 request_sha256=REQUEST.request_sha256)
    assert caught.value.code == "DELEGATION_NOT_CONFIGURED"
    private, _, _, verifier = fixture()
    grant = signed_grant(private)
    permit = verifier.authorize_at_admission(grant, REQUEST, now=NOW)
    ctx = context(bind_effect_authorizer(verifier, grant, permit, clock=lambda: NOW))
    with pytest.raises(DelegationDenied) as caught:
        ctx.step("no explicit scope", lambda: effects.append("ran"))
    assert caught.value.code == "SCOPE_MISMATCH"
    assert effects == []


def test_revocation_store_unavailable_after_admission_denies_effect():
    private, _, state, verifier = fixture()
    grant = signed_grant(private)
    permit = verifier.authorize_at_admission(grant, REQUEST, now=NOW)
    state.unavailable = True
    ctx = context(bind_effect_authorizer(verifier, grant, permit, clock=lambda: NOW + 1))
    effects = []
    with pytest.raises(DelegationDenied) as caught:
        ctx.step("must fail closed", lambda: effects.append("ran"),
                 effect_id=REQUEST.effect_id, request_sha256=REQUEST.request_sha256)
    assert caught.value.code == "REVOCATION_STATUS_UNAVAILABLE"
    assert effects == []


def test_grant_tampering_after_admission_is_denied_before_effect():
    private, _, _, verifier = fixture()
    grant = signed_grant(private)
    permit = verifier.authorize_at_admission(grant, REQUEST, now=NOW)
    grant["payload"]["request_sha256"] = hashlib.sha256(b"different request").hexdigest()
    ctx = context(bind_effect_authorizer(verifier, grant, permit, clock=lambda: NOW + 1))
    effects = []
    with pytest.raises(DelegationDenied) as caught:
        ctx.step("tampered grant", lambda: effects.append("ran"),
                 effect_id=REQUEST.effect_id, request_sha256=REQUEST.request_sha256)
    assert caught.value.code == "SCOPE_MISMATCH"
    assert effects == []


def test_gated_snapshot_rolls_back_when_revoked_before_commit():
    private, _, state, verifier = fixture()
    grant = signed_grant(private)
    permit = verifier.authorize_at_admission(grant, REQUEST, now=NOW)
    state.revoke(permit.delegation_id)
    ctx = context(bind_effect_authorizer(verifier, grant, permit, clock=lambda: NOW + 1))

    class Gate:
        calls = []
        def finish(self, decision, handle, *, commit, verdict=None):
            self.calls.append((decision, handle, commit, verdict))

    gate, decision, handle = Gate(), object(), object()
    with pytest.raises(DelegationDenied) as caught:
        ctx._commit_after_delegation(gate, decision, handle,
                                     REQUEST.effect_id, REQUEST.request_sha256)
    assert caught.value.code == "GRANT_REVOKED"
    assert gate.calls == [(decision, handle, False, "delegation_denied")]


def test_gated_snapshot_commits_only_after_execution_boundary_claim():
    private, _, _, verifier = fixture()
    grant = signed_grant(private)
    permit = verifier.authorize_at_admission(grant, REQUEST, now=NOW)
    ctx = context(bind_effect_authorizer(verifier, grant, permit, clock=lambda: NOW))
    class Gate:
        calls = []
        def finish(self, decision, handle, *, commit, verdict=None):
            self.calls.append((decision, handle, commit, verdict))

    gate, decision, handle = Gate(), object(), object()
    ctx._commit_after_delegation(gate, decision, handle,
                                 REQUEST.effect_id, REQUEST.request_sha256)
    assert gate.calls == [(decision, handle, True, None)]
