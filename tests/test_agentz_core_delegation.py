"""Adversarial tests for owner-signed delegation and independent revocation."""
import base64
import json

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from eth_abi import decode

from agentz.core import delegation, revocation


def signed_snapshot(private, **overrides):
    payload = {
        "custodian_did": "did:web:independent.example:revocation",
        "sequence": 8,
        "issued_at": 100,
        "expires_at": 200,
        "revoked_delegation_ids": [],
    }
    payload.update(overrides)
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"),
                           ensure_ascii=False, allow_nan=False).encode()
    return {**payload, "signature": base64.b64encode(private.sign(canonical)).decode()}


@pytest.fixture
def revocation_trust():
    private = Ed25519PrivateKey.generate()
    public = private.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    config = {
        "revocation_custodian_did": "did:web:independent.example:revocation",
        "revocation_custodian_public_key": base64.b64encode(public).decode(),
        "revocation_max_ttl_seconds": 120,
    }
    return private, config


def test_valid_independent_revocation_snapshot(revocation_trust):
    private, config = revocation_trust
    snapshot = signed_snapshot(private)
    assert revocation.verify_snapshot(snapshot, config, 8, 150) is None


@pytest.mark.parametrize("sequence", [7, 0, True])
def test_revocation_sequence_rollback_or_invalid(revocation_trust, sequence):
    private, config = revocation_trust
    snapshot = signed_snapshot(private, sequence=sequence)
    assert "sequence" in revocation.verify_snapshot(snapshot, config, 8, 150)


def test_revoked_delegation_is_explicitly_listed(revocation_trust):
    private, config = revocation_trust
    snapshot = signed_snapshot(private, revoked_delegation_ids=["0x" + "de" * 32])
    assert snapshot["revoked_delegation_ids"] == ["0x" + "de" * 32]
    assert revocation.verify_snapshot(snapshot, config, 8, 150) is None


def test_snapshot_signature_tampering_fails(revocation_trust):
    private, config = revocation_trust
    snapshot = signed_snapshot(private)
    snapshot["revoked_delegation_ids"] = ["0xbeef"]
    assert revocation.verify_snapshot(snapshot, config, 8, 150)


def test_snapshot_expiry_and_custodian_are_enforced(revocation_trust):
    private, config = revocation_trust
    expired = signed_snapshot(private, expires_at=99)
    wrong = signed_snapshot(private, custodian_did="did:web:agentz")
    assert "current" in revocation.verify_snapshot(expired, config, 8, 150)
    assert "custodian" in revocation.verify_snapshot(wrong, config, 8, 150)


def test_owner_delegation_requires_two_independent_validators(monkeypatch):
    d = {
        "delegation_id": "0x" + "11" * 32,
        "subject_did": "did:web:authichain.com:agents:agentz",
        "audience": "authichain-agentz",
        "scopes": ["workflow:verify_record"],
        "not_before": 100,
        "expires_at": 200,
        "nonce": "0x" + "22" * 32,
        "owner_index": 0, "signature_data": "0x1234",
    }
    config = {
        "agent_did": d["subject_did"], "audience": d["audience"],
        "chain_id": 8453, "owner_wallet": "0xC0D26735fd9e868eacc60400ef3171Fa4161177f",
        "max_ttl_seconds": 120,
        "rpc_urls": ["https://rpc-one.example", "https://rpc-two.example"],
    }
    calls = []
    monkeypatch.setattr(delegation, "_erc1271_valid",
                        lambda url, *args: calls.append(url) or True)
    assert delegation.verify_owner_delegation(d, config, "verify_record", 150) is None
    assert calls == config["rpc_urls"]


def test_owner_signature_must_verify_at_both_rpcs(monkeypatch):
    d = {
        "delegation_id": "0x" + "11" * 32,
        "subject_did": "did:web:authichain.com:agents:agentz",
        "audience": "authichain-agentz",
        "scopes": ["workflow:verify_record"],
        "not_before": 100, "expires_at": 200,
        "nonce": "0x" + "22" * 32, "owner_index": 0, "signature_data": "0x1234",
    }
    config = {
        "agent_did": d["subject_did"], "audience": d["audience"],
        "chain_id": 8453, "owner_wallet": "0xC0D26735fd9e868eacc60400ef3171Fa4161177f",
        "max_ttl_seconds": 120,
        "rpc_urls": ["https://rpc-one.example", "https://rpc-two.example"],
    }
    monkeypatch.setattr(delegation, "_erc1271_valid",
                        lambda url, *args: url == config["rpc_urls"][0])
    assert "not independently verified" in delegation.verify_owner_delegation(
        d, config, "verify_record", 150)


def test_workflow_scope_expiry_and_audience_fail_closed(monkeypatch):
    d = {
        "delegation_id": "0x" + "11" * 32,
        "subject_did": "did:web:authichain.com:agents:agentz",
        "audience": "authichain-agentz",
        "scopes": ["workflow:verify_record"],
        "not_before": 100, "expires_at": 200,
        "nonce": "0x" + "22" * 32, "owner_index": 0, "signature_data": "0x1234",
    }
    config = {
        "agent_did": d["subject_did"], "audience": d["audience"],
        "chain_id": 8453, "owner_wallet": "0xC0D26735fd9e868eacc60400ef3171Fa4161177f",
        "max_ttl_seconds": 120,
        "rpc_urls": ["https://rpc-one.example", "https://rpc-two.example"],
    }
    assert "scope" in delegation.verify_owner_delegation(d, config, "other", 150)
    assert "expired" in delegation.verify_owner_delegation(d, config, "verify_record", 201)
    config["audience"] = "other-service"
    assert "audience" in delegation.verify_owner_delegation(d, config, "verify_record", 150)


def test_managed_side_effect_is_denied_after_revocation(monkeypatch):
    from unittest.mock import Mock
    from agentz.core.delegation import execution_authority_denial
    from agentz.core.modes import ExecutionContext, Mode
    # Isolate the independent revocation check after the earlier broker gate.
    monkeypatch.setattr("agentz.core.execution_boundary.require_isolated_capability_broker",
                        lambda *args: None)
    monkeypatch.setattr("agentz.core.delegation.execution_authority_denial",
                        lambda *args: "delegation revoked")
    action = Mock()
    ctx = ExecutionContext(mode=Mode.AUTO, workflow_id="verify_record")
    with pytest.raises(PermissionError, match="delegation revoked"):
        ctx.step("must not run", action)
    action.assert_not_called()


def test_runner_denies_before_handler_when_owner_authority_missing(monkeypatch, tmp_path):
    from types import SimpleNamespace
    from unittest.mock import Mock
    from agentz.core import runner
    from agentz.core.modes import Mode
    wf = runner.Workflow(id="verify_record", title="test", priority="low",
        blocks_revenue=False, handler="handlers.verify_record",
        type="internal", estimated_minutes=1)
    monkeypatch.setattr(runner, "live_dispatch_denial", lambda *args: None)
    monkeypatch.setattr("agentz.core.delegation.execution_authority_denial",
                        lambda *args: "owner delegation unavailable")
    handler = Mock()
    monkeypatch.setattr(runner.importlib, "import_module",
                        lambda *args: SimpleNamespace(run=handler))
    result = runner.execute(wf, Mode.AUTO, audit_log_path=tmp_path/"audit")
    assert result.status == "blocked"
    assert "owner delegation unavailable" in result.notes
    handler.assert_not_called()


def test_coinbase_signature_wrapper_is_abi_encoded(monkeypatch):
    d = {
        "delegation_id": "0x" + "11" * 32,
        "subject_did": "did:web:authichain.com:agents:agentz",
        "audience": "authichain-agentz",
        "scopes": ["workflow:verify_record"],
        "not_before": 100, "expires_at": 200,
        "nonce": "0x" + "22" * 32,
        "owner_index": 3, "signature_data": "0xaabbcc",
    }
    config = {
        "agent_did": d["subject_did"], "audience": d["audience"],
        "chain_id": 8453, "owner_wallet": "0xC0D26735fd9e868eacc60400ef3171Fa4161177f",
        "max_ttl_seconds": 120,
        "rpc_urls": ["https://rpc-one.example", "https://rpc-two.example"],
    }
    wrappers = []
    monkeypatch.setattr(delegation, "_erc1271_valid",
        lambda url, chain, wallet, digest, wrapper:
            wrappers.append(decode(["uint256", "bytes"], wrapper)) or True)
    assert delegation.verify_owner_delegation(d, config, "verify_record", 150) is None
    assert wrappers == [(3, bytes.fromhex("aabbcc")), (3, bytes.fromhex("aabbcc"))]


@pytest.mark.parametrize("wallet,chain", [
    ("0x0000000000000000000000000000000000000001", 8453),
    ("0xC0D26735fd9e868eacc60400ef3171Fa4161177f", 1),
])
def test_owner_trust_root_cannot_be_substituted(wallet, chain):
    d = {
        "delegation_id": "0x" + "11" * 32,
        "subject_did": "did:web:authichain.com:agents:agentz",
        "audience": "authichain-agentz",
        "scopes": ["workflow:verify_record"],
        "not_before": 100, "expires_at": 200,
        "nonce": "0x" + "22" * 32,
        "owner_index": 0, "signature_data": "0x1234",
    }
    config = {
        "agent_did": d["subject_did"], "audience": d["audience"],
        "chain_id": chain, "owner_wallet": wallet,
        "max_ttl_seconds": 120,
        "rpc_urls": ["https://rpc-one.example", "https://rpc-two.example"],
    }
    assert "trust root" in delegation.verify_owner_delegation(d, config, "verify_record", 150)


def test_revocation_rejects_noncanonical_delegation_ids(revocation_trust):
    private, config = revocation_trust
    snapshot = signed_snapshot(private, revoked_delegation_ids=["0xdead"])
    assert "revocation list invalid" in revocation.verify_snapshot(snapshot, config, 8, 150)
