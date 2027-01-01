"""Isolation, offline E2E, and negative-control tests for interop/agentz-authichain."""
from __future__ import annotations

import ast
import importlib.util
import json
import socket
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

INTEROP_ROOT = Path(__file__).resolve().parents[1]


def _load_mod(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


AGENTZ_ADAPTER = _load_mod("interop_agentz_adapter", INTEROP_ROOT / "agentz_adapter" / "adapter.py")
AUTHICHAIN_ADAPTER = _load_mod("interop_authichain_adapter", INTEROP_ROOT / "authichain_adapter" / "adapter.py")
THIRD_PARTY_MOCK = _load_mod("interop_third_party_mock", INTEROP_ROOT / "third_party_mock" / "executor.py")
INDEP_VERIFIER = _load_mod("interop_indep_verifier", INTEROP_ROOT / "independent_verifier" / "verify.py")

NOW = datetime(2026, 12, 28, 3, 0, 0, tzinfo=timezone.utc)
AGENT_SEED = b"A" * 32
ISSUER_SEED = b"I" * 32
AGENT_PUB = AGENTZ_ADAPTER.ed25519_pubkey_from_seed(AGENT_SEED)
ISSUER_PUB = AGENTZ_ADAPTER.ed25519_pubkey_from_seed(ISSUER_SEED)
HMAC_KEY_AGENT = b"throwaway-agent-hs256-secret-001"
HMAC_KEY_ISSUER = b"throwaway-issuer-hs256-secret-02"


def test_schemas_are_valid_draft_2020_12():
    schemas = INDEP_VERIFIER.load_schemas()
    assert set(schemas.keys()) == {
        "authorization-request",
        "authorization-decision",
        "execution-receipt",
        "verification-result",
    }
    for name, schema in schemas.items():
        assert schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
        assert schema["additionalProperties"] is False, name


def test_ast_zero_cross_adapter_or_agentz_imports():
    forbidden = {
        "agentz": {"authichain_adapter", "independent_verifier", "third_party_mock", "agentz"},
        "authichain": {"agentz_adapter", "independent_verifier", "third_party_mock", "agentz"},
        "mock": {"agentz_adapter", "authichain_adapter", "independent_verifier", "agentz"},
        "verifier": {"agentz_adapter", "authichain_adapter", "third_party_mock", "agentz"},
    }
    files = {
        "agentz": INTEROP_ROOT / "agentz_adapter" / "adapter.py",
        "authichain": INTEROP_ROOT / "authichain_adapter" / "adapter.py",
        "mock": INTEROP_ROOT / "third_party_mock" / "executor.py",
        "verifier": INTEROP_ROOT / "independent_verifier" / "verify.py",
    }
    for role, path in files.items():
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    top = alias.name.split(".")[0]
                    assert top not in forbidden[role], f"{role} imports {alias.name}"
            elif isinstance(node, ast.ImportFrom) and node.module:
                top = node.module.split(".")[0]
                assert top not in forbidden[role], f"{role} imports from {node.module}"


def _run_roundtrip(alg: str, monkeypatch):
    def no_network(*_args, **_kwargs):
        raise RuntimeError("network_disabled")

    monkeypatch.setattr(socket, "socket", no_network)

    if alg == "Ed25519":
        agent_priv, issuer_priv = AGENT_SEED, ISSUER_SEED
        trusted = {
            "agent-kid-1": ("Ed25519", AGENT_PUB),
            "issuer-kid-1": ("Ed25519", ISSUER_PUB),
        }
    else:
        agent_priv, issuer_priv = HMAC_KEY_AGENT, HMAC_KEY_ISSUER
        trusted = {
            "agent-kid-1": ("HS256", HMAC_KEY_AGENT),
            "issuer-kid-1": ("HS256", HMAC_KEY_ISSUER),
        }

    az = AGENTZ_ADAPTER.AgentZInteropAdapter(
        agent_id="agentz-01",
        kid="agent-kid-1",
        alg=alg,
        private_key=agent_priv,
        trusted_issuer_keys={"issuer-kid-1": trusted["issuer-kid-1"]},
    )
    ac = AUTHICHAIN_ADAPTER.AuthiChainEvidenceAdapter(
        issuer_id="authichain-issuer-1",
        kid="issuer-kid-1",
        alg=alg,
        private_key=issuer_priv,
        trusted_keys=trusted,
        allowed_scopes={"read:evidence"},
    )
    req = az.build_authorization_request(
        request_id="req-0001",
        correlation_id="corr-0001",
        action="verify_receipt",
        resource="urn:authichain:receipt:1",
        scope=["read:evidence"],
        params={"target": "demo"},
        nonce="nonce-12345678",
        now=NOW,
    )
    dec = az.request_authorization(req, lambda r: ac.evaluate_request(r, decision_id="dec-0001", now=NOW))
    assert dec["decision"] == "allow"
    assert az.validate_decision(dec, req) is True

    exec_out = THIRD_PARTY_MOCK.execute_if_authorized(dec, {"issuer-kid-1": trusted["issuer-kid-1"]}, now=NOW)
    assert exec_out["executed"] is True

    rcpt = az.emit_execution_receipt(
        receipt_id="rcpt-0001",
        request_obj=req,
        decision_obj=dec,
        executor_id="third-party-mock-01",
        status=exec_out["status"],
        output=exec_out["output"],
        now=NOW,
    )
    offline_res = ac.verify_receipt_offline(rcpt, req, dec, now=NOW)
    assert offline_res["verified"] is True
    assert offline_res["status"] == "PASS"
    assert offline_res["independent_verification"] is False

    indep_res = INDEP_VERIFIER.verify_bundle(req, dec, rcpt, trusted, now=NOW)
    assert indep_res["verified"] is True
    assert indep_res["status"] == "PASS"
    assert indep_res["independent_verification"] is False
    return az, ac, req, dec, rcpt, trusted


def test_offline_e2e_ed25519(monkeypatch):
    _run_roundtrip("Ed25519", monkeypatch)


def test_offline_e2e_hs256(monkeypatch):
    _run_roundtrip("HS256", monkeypatch)


def test_negative_controls_offline(monkeypatch):
    _az, ac, req, dec, rcpt, trusted = _run_roundtrip("Ed25519", monkeypatch)

    # Tampered digest
    tampered = {**rcpt, "output_sha256": "0" * 64}
    r1 = ac.verify_receipt_offline(tampered, req, dec, now=NOW)
    assert r1["verified"] is False and "invalid_signature" in r1["errors"]

    # Forged signature
    forged = {**rcpt, "signature": {**rcpt["signature"], "sig_b64url": "A" * 86}}
    r2 = ac.verify_receipt_offline(forged, req, dec, now=NOW)
    assert r2["verified"] is False and "invalid_signature" in r2["errors"]

    # Unknown algorithm
    bad_alg = {**rcpt, "signature": {**rcpt["signature"], "alg": "none"}}
    r3 = ac.verify_receipt_offline(bad_alg, req, dec, now=NOW)
    assert r3["verified"] is False and "unknown_algorithm" in r3["errors"]

    # Stale timestamp
    r4 = ac.verify_receipt_offline(rcpt, req, dec, now=NOW + timedelta(hours=2))
    assert r4["verified"] is False and "stale_timestamp" in r4["errors"]

    # Future timestamp
    r5 = ac.verify_receipt_offline(rcpt, req, dec, now=NOW - timedelta(hours=2))
    assert r5["verified"] is False and "future_timestamp" in r5["errors"]

    # Unknown key
    r6 = INDEP_VERIFIER.verify_bundle(req, dec, rcpt, {}, now=NOW)
    assert r6["verified"] is False and "unknown_key" in r6["errors"]

    # Revoked key
    r7 = INDEP_VERIFIER.verify_bundle(req, dec, rcpt, trusted, revoked_kids={"agent-kid-1"}, now=NOW)
    assert r7["verified"] is False and "revoked_key" in r7["errors"]

    # Replay nonce denied
    replay_dec = ac.evaluate_request(req, decision_id="dec-replay", now=NOW)
    assert replay_dec["decision"] == "deny"
    assert "replay_detected" in replay_dec["reasons"]

    # Third-party mock refuses denied decision
    refused = THIRD_PARTY_MOCK.execute_if_authorized(replay_dec, trusted, now=NOW)
    assert refused["executed"] is False
    assert refused["status"] == "refused"


def test_agentz_adapter_degrades_fail_closed_when_unreachable():
    az = AGENTZ_ADAPTER.AgentZInteropAdapter(
        agent_id="agentz-01",
        kid="agent-kid-1",
        alg="Ed25519",
        private_key=AGENT_SEED,
        trusted_issuer_keys={"issuer-kid-1": ("Ed25519", ISSUER_PUB)},
    )
    req = az.build_authorization_request(
        request_id="req-fail",
        correlation_id="corr-fail",
        action="verify_receipt",
        resource="urn:authichain:receipt:fail",
        scope=["read:evidence"],
        params={},
        nonce="nonce-fail-0001",
        now=NOW,
    )

    for exc in (ConnectionRefusedError("refused"), TimeoutError("timeout")):
        res = az.request_authorization(req, lambda _r, e=exc: (_ for _ in ()).throw(e))
        assert res["status"] == "unresolved"
        assert res["queued"] is True

    res_503 = az.request_authorization(req, lambda _r: {"http_status": 503})
    assert res_503["status"] == "unresolved"
    assert res_503["queued"] is True
    assert res_503["reason"] == "HTTP_503"
    assert len(az.local_queue) == 3
