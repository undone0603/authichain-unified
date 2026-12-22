from __future__ import annotations

import base64
import json

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from agentz.core import si_signing


def test_signer_fails_closed_without_local_key_directory(monkeypatch):
    monkeypatch.delenv("AGENTZ_KEY_DIR", raising=False)
    with pytest.raises(RuntimeError, match="AGENTZ_KEY_DIR"):
        si_signing.agentz_jws_signer()


def test_signer_refuses_key_that_does_not_match_published_agent_identity(tmp_path, monkeypatch):
    key = Ed25519PrivateKey.generate()
    pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    (tmp_path / si_signing.KEY_FILE).write_bytes(pem)
    monkeypatch.setattr(si_signing, "DID_KEY", "did:key:z-not-the-agentz-key")
    with pytest.raises(RuntimeError, match="does not match"):
        si_signing.agentz_jws_signer(str(tmp_path))


def test_signer_emits_verifiable_ed25519_compact_jws(tmp_path, monkeypatch):
    key = Ed25519PrivateKey.generate()
    pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    (tmp_path / si_signing.KEY_FILE).write_bytes(pem)
    did = si_signing.did_key_from_pem(pem)
    monkeypatch.setattr(si_signing, "DID_KEY", did)
    signer = si_signing.agentz_jws_signer(str(tmp_path))
    token = signer({"sub": "agentz", "aud": "agentz", "task_id": "task-0001"})
    header_b64, payload_b64, signature_b64 = token.split(".")
    header = json.loads(base64.urlsafe_b64decode(header_b64 + "=="))
    payload = json.loads(base64.urlsafe_b64decode(payload_b64 + "=="))
    signature = base64.urlsafe_b64decode(signature_b64 + "==")
    key.public_key().verify(signature, (header_b64 + "." + payload_b64).encode("ascii"))
    assert header["alg"] == "EdDSA"
    assert payload["task_id"] == "task-0001"
