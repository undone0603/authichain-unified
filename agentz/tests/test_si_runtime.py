from __future__ import annotations

import base64
from datetime import datetime, timedelta, timezone

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from agentz.core.si_kernel import canonical_json
from agentz.core.si_runtime import (
    SIProductionRuntimeUnavailable,
    SupabaseReplayStore,
    _verify_ed25519,
    owner_signable_envelope,
    sign_task_envelope,
    _load_ed25519_public_key,
    _public_key_did,
    _owner_key_matches_pin,
    appraisal_signable_payload,
)


def test_owner_signs_exact_task_envelope_and_tampering_is_detected():
    private = Ed25519PrivateKey.generate()
    private_pem = private.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    public_raw = private.public_key().public_bytes(
        serialization.Encoding.Raw,
        serialization.PublicFormat.Raw,
    )
    public = _load_ed25519_public_key(base64.b64encode(public_raw).decode("ascii"))
    from agentz.core.identity import did_key_from_pem
    assert _public_key_did(public) == did_key_from_pem(private_pem)
    now = datetime.now(timezone.utc)
    envelope = {
        "task_id": "si-runtime-test-0001",
        "issued_at": (now - timedelta(seconds=1)).isoformat(),
        "expires_at": (now + timedelta(minutes=2)).isoformat(),
        "requesting_principal": {"subject": "owner", "key_id": "did:key:owner"},
        "permitted_actions": [{"operation": "read", "target": "dataset:test", "mode": "read"}],
    }
    signed = sign_task_envelope(envelope, private_pem, key_id="did:key:owner", signed_at=now)
    proof = signed["owner_signature"]
    assert proof["algorithm"] == "Ed25519"
    assert _verify_ed25519(public, owner_signable_envelope(signed), proof["signature"])
    tampered = dict(signed)
    tampered["permitted_actions"] = [{"operation": "write", "target": "dataset:test", "mode": "write"}]
    assert not _verify_ed25519(public, owner_signable_envelope(tampered), proof["signature"])


def test_supabase_replay_store_uses_atomic_unique_insert():
    class FakeInsert:
        def __init__(self, seen, row):
            self.seen, self.row = seen, row

        def execute(self):
            key = self.row["replay_key"]
            if key in self.seen:
                raise RuntimeError("23505 duplicate key value violates unique constraint")
            self.seen.add(key)
            return object()

    class FakeTable:
        def __init__(self, seen):
            self.seen = seen

        def insert(self, row):
            return FakeInsert(self.seen, row)

    class FakeClient:
        def __init__(self):
            self.seen = set()

        def table(self, name):
            assert name == "si_task_nonces"
            return FakeTable(self.seen)

    store = SupabaseReplayStore(FakeClient())
    key = '{"jti":"delegation:one","nonce":"nonce:one","task_id":"task:one"}'
    assert store.consume(key) is True
    assert store.consume(key) is False


def test_replay_store_unavailability_is_not_treated_as_fresh():
    class BrokenTable:
        def insert(self, row):
            raise RuntimeError("database unavailable")

    class BrokenClient:
        def table(self, name):
            return BrokenTable()

    with pytest.raises(SIProductionRuntimeUnavailable, match="replay store unavailable"):
        SupabaseReplayStore(BrokenClient()).consume("task:jti:nonce")


def test_production_runtime_requires_explicit_owner_trust_root(monkeypatch):
    for name in (
        "SI_OWNER_SUBJECT", "SI_OWNER_ISSUER", "SI_OWNER_KEY_ID",
        "SI_OWNER_PUBLIC_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY",
        "SUPABASE_SERVICE_KEY",
    ):
        monkeypatch.delenv(name, raising=False)
    from agentz.core.si_runtime import build_production_runtime
    with pytest.raises(SIProductionRuntimeUnavailable, match="missing authoritative SI runtime configuration"):
        build_production_runtime(allow_inprocess_for_tests=True)


def test_independent_appraisal_payload_is_domain_separated_and_signed():
    private = Ed25519PrivateKey.generate()
    public = private.public_key()
    appraisal = {
        "key_id": "did:key:appraiser",
        "appraiser_subject": "agent:authichain:appraiser",
        "task_id": "task-appraisal-0001",
        "operation": "agentz.workflow.write",
        "target": "workflow:example",
        "mode": "write",
        "request_digest": "sha256:" + "a" * 64,
        "verdict": "APPROVED",
        "evidence_refs": ["sha256:" + "b" * 64],
        "appraised_at": datetime.now(timezone.utc).isoformat(),
    }
    signable = appraisal_signable_payload(appraisal)
    assert signable["domain_separator"] == "authichain-si-appraisal/1"
    signature = base64.b64encode(private.sign(canonical_json(signable))).decode("ascii")
    assert _verify_ed25519(public, appraisal_signable_payload(appraisal), signature)
    altered = dict(appraisal)
    altered["target"] = "workflow:other"
    assert not _verify_ed25519(public, appraisal_signable_payload(altered), signature)


def test_production_runtime_factory_refuses_inprocess_broker():
    from agentz.core.si_runtime import build_production_runtime
    with pytest.raises(SIProductionRuntimeUnavailable, match="in-process SI broker is reference-only"):
        build_production_runtime()


def test_owner_key_fingerprint_pin_rejects_substitute_key():
    private = Ed25519PrivateKey.generate()
    assert _owner_key_matches_pin(private.public_key()) is False


def test_reference_runtime_rejects_owner_key_outside_pinned_fingerprint(monkeypatch):
    private = Ed25519PrivateKey.generate()
    public_raw = private.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    public = _load_ed25519_public_key(base64.b64encode(public_raw).decode("ascii"))
    from agentz.core.si_runtime import build_production_runtime
    monkeypatch.setenv("SI_OWNER_SUBJECT", "owner")
    monkeypatch.setenv("SI_OWNER_ISSUER", "https://authichain.com")
    monkeypatch.setenv("SI_OWNER_KEY_ID", _public_key_did(public))
    monkeypatch.setenv("SI_OWNER_PUBLIC_KEY", base64.b64encode(public_raw).decode("ascii"))
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "not-a-real-key")
    with pytest.raises(SIProductionRuntimeUnavailable, match="SI authority key or Supabase client invalid"):
        build_production_runtime()
