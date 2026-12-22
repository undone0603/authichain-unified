"""Ed25519 signing for AgentZ's published identity.

The private key is read only from the existing local key directory. This
module never creates keys, exports private material, or substitutes the
owner's DPAPI key for AgentZ's own signing identity.
"""
from __future__ import annotations

import base64
import json
import os
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from agentz.core.identity import DID_KEY, KEY_FILE, did_key_from_pem


def _b64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _canonical(value: Any) -> bytes:
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False
    ).encode("utf-8")


def agentz_jws_signer(key_dir: str | None = None):
    """Return a compact-JWS signer only if the local key matches AgentZ's published DID."""
    directory = key_dir or os.environ.get("AGENTZ_KEY_DIR")
    if not directory:
        raise RuntimeError("AGENTZ_KEY_DIR is not configured; AgentZ signing is unavailable")
    path = Path(directory) / KEY_FILE
    try:
        pem = path.read_bytes()
    except OSError as exc:
        raise RuntimeError("AgentZ signing key is unavailable") from exc
    if did_key_from_pem(pem) != DID_KEY:
        raise RuntimeError("AgentZ signing key does not match the published did:key")
    key = serialization.load_pem_private_key(pem, password=None)
    if not isinstance(key, Ed25519PrivateKey):
        raise RuntimeError("AgentZ signing key is not Ed25519")

    def sign(payload: dict[str, Any]) -> str:
        if not isinstance(payload, dict):
            raise TypeError("JWS payload must be an object")
        header = {"alg": "EdDSA", "typ": "JWT", "kid": DID_KEY}
        encoded_header = _b64url(_canonical(header))
        encoded_payload = _b64url(_canonical(payload))
        signing_input = (encoded_header + "." + encoded_payload).encode("ascii")
        signature = key.sign(signing_input)
        return encoded_header + "." + encoded_payload + "." + _b64url(signature)

    return sign
