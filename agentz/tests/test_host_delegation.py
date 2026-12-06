"""Synthetic tests for the owner-signed Worker mandate execution bridge."""
from __future__ import annotations

import base64
import hashlib
import json
import struct
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from agentz.core.delegation import DelegationDenied, EffectRequest
from agentz.core.host_delegation import (
    AUDIENCE,
    DELEGATE_DID,
    EFFECT_ID,
    MANDATE_SCHEMA,
    OWNER_FINGERPRINT,
    OWNER_KEY_ID,
    OWNER_PRINCIPAL,
    PROHIBITED_ACTIONS,
    SCOPE,
    HostAdmissionPermit,
    HostRuntimeEffectAuthorizer,
    HostRuntimeIdentity,
    ExistingAgentZClaimSigner,
    _canonical_json,
    verify_openssh_signature,
)

NAMESPACE = "authichain-owner-delegation-v1"
WORKFLOW = "synthetic_runtime_audit"
HANDLER = "synthetic_host_evidence"
REQUEST_SHA256 = "a" * 64
HOST_ID = "synthetic-host-01"
RUNTIME_SHA256 = "b" * 64


def _ssh_string(value: bytes) -> bytes:
    return struct.pack(">I", len(value)) + value


def _ssh_blob(raw_public_key: bytes) -> bytes:
    return _ssh_string(b"ssh-ed25519") + _ssh_string(raw_public_key)


def _sshsig(private_key: Ed25519PrivateKey, message: bytes, namespace: str = NAMESPACE) -> str:
    raw = private_key.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    public_blob = _ssh_blob(raw)
    digest = hashlib.sha512(message).digest()
    signed_data = (
        b"SSHSIG"
        + _ssh_string(namespace.encode("ascii"))
        + _ssh_string(b"")
        + _ssh_string(b"sha512")
        + _ssh_string(digest)
    )
    signature = private_key.sign(signed_data)
    signature_field = _ssh_string(b"ssh-ed25519") + _ssh_string(signature)
    binary = (
        b"SSHSIG" + struct.pack(">I", 1)
        + _ssh_string(public_blob)
        + _ssh_string(namespace.encode("ascii"))
        + _ssh_string(b"")
        + _ssh_string(b"sha512")
        + _ssh_string(signature_field)
    )
    encoded = base64.b64encode(binary).decode("ascii")
    lines = [encoded[i:i + 70] for i in range(0, len(encoded), 70)]
    return "\n".join([
        "-----BEGIN SSH SIGNATURE-----",
        *lines,
        "-----END SSH SIGNATURE-----",
    ])


class StaticOwnerKeys:
    def __init__(self, raw_public_key: bytes, revoked: bool = False):
        self.raw = raw_public_key
        self.revoked = revoked
        self.calls = []

    def get_owner_public_key(self, issuer: str, kid: str) -> bytes | None:
        self.calls.append(("get", issuer, kid))
        return self.raw if (issuer, kid) == (OWNER_PRINCIPAL, OWNER_KEY_ID) else None

    def is_owner_key_revoked(self, issuer: str, kid: str) -> bool:
        self.calls.append(("revoked", issuer, kid))
        return self.revoked


class StaticRuntime:
    def __init__(self, identity: HostRuntimeIdentity):
        self.identity = identity
        self.calls = 0

    def current_identity(self) -> HostRuntimeIdentity:
        self.calls += 1
        return self.identity


class StaticWitness:
    def __init__(self, state: str = "active"):
        self.state = state
        self.calls = 0

    def status(self, delegation_id: str, mandate_sha256: str) -> str:
        self.calls += 1
        return self.state


class StaticWorker:
    def __init__(self, status_row: dict):
        self.status_row = status_row
        self.status_calls = 0
        self.claim_calls = []

    def status(self, delegation_id: str):
        self.status_calls += 1
        return dict(self.status_row)

    def claim(self, delegation_id: str, signed_payload: bytes, signature_b64url: str):
        self.claim_calls.append((delegation_id, signed_payload, signature_b64url))
        return {"status": "claimed"}


class StaticAgentZSigner:
    def __init__(self):
        self.messages = []

    def sign(self, message: bytes) -> str:
        self.messages.append(message)
        return base64.urlsafe_b64encode(b"s" * 64).rstrip(b"=").decode("ascii")


def _mandate(now: datetime, delegation_id: str = "synthetic-grant-0001") -> dict:
    return {
        "schema": MANDATE_SCHEMA,
        "event_type": "owner_delegation.issued",
        "owner_principal": OWNER_PRINCIPAL,
        "owner_key_id": OWNER_KEY_ID,
        "owner_key_fingerprint": OWNER_FINGERPRINT,
        "delegation_id": delegation_id,
        "delegate_did": DELEGATE_DID,
        "workflow_id": WORKFLOW,
        "handler": HANDLER,
        "effect_id": EFFECT_ID,
        "request_sha256": REQUEST_SHA256,
        "host_id": HOST_ID,
        "runtime_identity_sha256": RUNTIME_SHA256,
        "scope": SCOPE,
        "audience": AUDIENCE,
        "issued_at": now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "expires_at": (now + timedelta(hours=1)).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "allowed_actions": ["collect_host_runtime_evidence"],
        "prohibited_actions": PROHIBITED_ACTIONS,
        "spend_limit_usd": 0,
        "redelegation_allowed": False,
        "revocation_reference": (
            "https://authichain.com/api/agentz/delegations/"
            + delegation_id + "/status"
        ),
    }


def _authorizer(monkeypatch, *, witness="active", runtime=None, worker_status="active", owner_revoked=False):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    owner_private = Ed25519PrivateKey.generate()
    owner_public = owner_private.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    payload = _mandate(now)
    signed_payload = _canonical_json(payload)
    signature = _sshsig(owner_private, signed_payload)
    mandate_digest = hashlib.sha256(signed_payload).hexdigest()
    status = {
        "status": worker_status,
        "delegation_id": payload["delegation_id"],
        "mandate_sha256": mandate_digest,
        "owner_principal": OWNER_PRINCIPAL,
        "owner_key_id": OWNER_KEY_ID,
        "owner_key_fingerprint": OWNER_FINGERPRINT,
        "delegate_did": payload["delegate_did"],
        "workflow_id": WORKFLOW,
        "handler": HANDLER,
        "effect_id": EFFECT_ID,
        "request_sha256": REQUEST_SHA256,
        "host_id": HOST_ID,
        "runtime_identity_sha256": RUNTIME_SHA256,
        "scope": SCOPE,
        "audience": AUDIENCE,
        "expires_at": payload["expires_at"],
    }
    owner_keys = StaticOwnerKeys(owner_public, revoked=owner_revoked)
    runtime = runtime or StaticRuntime(HostRuntimeIdentity(HOST_ID, RUNTIME_SHA256))
    worker = StaticWorker(status)
    revocation = StaticWitness(witness)
    signer = StaticAgentZSigner()
    clock = lambda: now.timestamp()
    auth = HostRuntimeEffectAuthorizer(
        signed_payload,
        signature,
        owner_keys=owner_keys,
        worker=worker,
        runtime_identity=runtime,
        independent_witness=revocation,
        agentz_signer=signer,  # synthetic key adapter; production reads existing published key only
        now=clock,
    )
    return auth, worker, runtime, revocation, signer, owner_keys, payload


def test_openssh_sshsig_verifies_exact_message_and_namespace():
    key = Ed25519PrivateKey.generate()
    message = b"exact owner mandate bytes"
    signature = _sshsig(key, message)
    raw = key.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    assert verify_openssh_signature(message, signature, raw)
    assert not verify_openssh_signature(message + b"!", signature, raw)
    assert not verify_openssh_signature(
        message, signature, raw, expected_namespace="authichain-owner-revocation-v1"
    )


def test_preflight_verifies_owner_mandate_and_final_effect_claims_once():
    auth, worker, runtime, witness, signer, owner_keys, payload = _authorizer()
    workflow = SimpleNamespace(id=WORKFLOW, handler=HANDLER)
    auth.preflight(workflow)
    auth(EffectRequest(WORKFLOW, HANDLER, EFFECT_ID, REQUEST_SHA256))
    assert worker.status_calls == 2  # preflight and immediately-before-effect recheck
    assert len(worker.claim_calls) == 1
    assert len(signer.messages) == 1
    claim = json.loads(worker.claim_calls[0][1])
    assert claim["schema"] == "authichain.agentz.effect-claim/1"
    assert claim["delegation_id"] == payload["delegation_id"]
    assert claim["mandate_sha256"] == hashlib.sha256(auth._signed_payload).hexdigest()
    assert claim["runtime_identity_sha256"] == RUNTIME_SHA256
    assert witness.calls == 2
    assert runtime.calls == 2
    assert [c[0] for c in owner_keys.calls] == ["get", "revoked", "get", "revoked"]


def test_preflight_denies_when_independent_witness_is_unavailable():
    auth, worker, _runtime, witness, _signer, _owner_keys, _payload = _authorizer(witness="unknown")
    with pytest.raises(DelegationDenied, match="INDEPENDENT_REVOCATION_UNKNOWN"):
        auth.preflight(SimpleNamespace(id=WORKFLOW, handler=HANDLER))
    assert worker.status_calls == 0
    assert witness.calls == 1


def test_preflight_denies_revoked_or_mismatched_owner_key():
    auth, worker, _runtime, _witness, _signer, _owner_keys, _payload = _authorizer(owner_revoked=True)
    with pytest.raises(DelegationDenied, match="OWNER_KEY_REVOKED"):
        auth.preflight(SimpleNamespace(id=WORKFLOW, handler=HANDLER))
    assert worker.status_calls == 0


def test_preflight_denies_host_or_runtime_identity_mismatch():
    runtime = StaticRuntime(HostRuntimeIdentity("other-host", RUNTIME_SHA256))
    auth, worker, _runtime, _witness, _signer, _owner_keys, _payload = _authorizer(runtime=runtime)
    with pytest.raises(DelegationDenied, match="RUNTIME_IDENTITY_MISMATCH"):
        auth.preflight(SimpleNamespace(id=WORKFLOW, handler=HANDLER))
    assert worker.status_calls == 0


def test_preflight_denies_revoked_worker_status():
    auth, worker, _runtime, _witness, _signer, _owner_keys, _payload = _authorizer(worker_status="revoked")
    with pytest.raises(DelegationDenied, match="GRANT_REVOKED"):
        auth.preflight(SimpleNamespace(id=WORKFLOW, handler=HANDLER))
    assert worker.status_calls == 1


def test_final_effect_rejects_request_changed_after_admission():
    auth, worker, _runtime, _witness, _signer, _owner_keys, _payload = _authorizer()
    auth.preflight(SimpleNamespace(id=WORKFLOW, handler=HANDLER))
    with pytest.raises(DelegationDenied, match="SCOPE_MISMATCH"):
        auth(EffectRequest(WORKFLOW, HANDLER, EFFECT_ID, "f" * 64))
    assert worker.claim_calls == []


def test_existing_agentz_signer_does_not_create_or_replace_a_key(tmp_path):
    with pytest.raises(DelegationDenied, match="AGENTZ_SIGNER_UNAVAILABLE"):
        ExistingAgentZClaimSigner.from_existing_key_dir(tmp_path)
    assert list(tmp_path.iterdir()) == []
