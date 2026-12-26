"""AgentZ Assurance cryptographic identity and signed-message primitives.

This module reuses AgentZ's existing published Ed25519 did:key. It never
creates, rotates, or exports a private key and never falls back to the
AuthiChain issuer key.
"""
from __future__ import annotations

import base64
import json
import os
import stat
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)

from agentz.core import identity


_B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
_KEY_FILE = "agentz.ed25519.pem"


class AssuranceUnavailable(RuntimeError):
    """A required AgentZ assurance prerequisite is absent or invalid."""


def canonical_json(value: Any) -> bytes:
    """Stable UTF-8 JSON for signatures; NaN/Infinity are deliberately rejected."""
    try:
        return json.dumps(
            value,
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
            allow_nan=False,
        ).encode("utf-8")
    except (TypeError, ValueError) as exc:
        raise ValueError("payload is not canonical-JSON serializable") from exc


def _b58decode(value: str) -> bytes:
    if not value or any(char not in _B58 for char in value):
        raise ValueError("invalid base58btc value")
    number = 0
    for char in value:
        number = number * 58 + _B58.index(char)
    body = number.to_bytes((number.bit_length() + 7) // 8, "big") if number else b""
    zeros = len(value) - len(value.lstrip("1"))
    return b"\x00" * zeros + body


def public_key_from_did(did: str) -> Ed25519PublicKey:
    """Resolve only Ed25519 did:key values (multicodec 0xed01)."""
    if not isinstance(did, str) or not did.startswith("did:key:z"):
        raise ValueError("reviewer identity must be an Ed25519 did:key")
    decoded = _b58decode(did[len("did:key:z"):])
    if len(decoded) != 34 or decoded[:2] != b"\xed\x01":
        raise ValueError("did:key is not an Ed25519 public key")
    return Ed25519PublicKey.from_public_bytes(decoded[2:])


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _unb64url(value: str) -> bytes:
    if not isinstance(value, str) or not value or any(
        char not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
        for char in value
    ):
        raise ValueError("invalid base64url signature")
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def sign_with_ed25519(
    payload: Mapping[str, Any],
    private_key: Ed25519PrivateKey,
    verification_method: str,
) -> dict[str, str]:
    """Sign canonical payload bytes and identify the exact verification key."""
    signature = private_key.sign(canonical_json(dict(payload)))
    return {
        "alg": "Ed25519",
        "verification_method": verification_method,
        "signature": _b64url(signature),
    }


def verify_ed25519_signature(
    payload: Mapping[str, Any],
    signature: Mapping[str, Any],
    *,
    expected_did: str | None = None,
) -> bool:
    """Verify a signature whose public key is self-certifying in a did:key."""
    try:
        did = signature.get("verification_method")
        if not isinstance(did, str):
            return False
        if expected_did is not None and did != expected_did:
            return False
        if signature.get("alg") != "Ed25519":
            return False
        public_key = public_key_from_did(did)
        public_key.verify(
            _unb64url(signature.get("signature", "")),
            canonical_json(dict(payload)),
        )
        return True
    except (ValueError, TypeError, KeyError):
        return False
    except Exception as exc:
        # InvalidSignature is deliberately reduced to a simple false result.
        if exc.__class__.__name__ == "InvalidSignature":
            return False
        raise


def authichain_issuer_did_key() -> str:
    """Read the AuthiChain issuer DID from the public roster (no private data)."""
    try:
        src = identity.IDENTITIES.read_text(encoding="utf-8")
        data = json.loads(src[src.index("=") + 1:src.rindex(";")])
        return str(data["issuer"]["didKey"])
    except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
        raise AssuranceUnavailable("published AuthiChain issuer identity unavailable") from exc


@dataclass(frozen=True)
class AgentZSigner:
    """Signer bound to AgentZ's published did:key and validity window."""

    private_key: Ed25519PrivateKey
    did_key: str
    did_web: str
    valid_until: str
    key_path: Path

    @classmethod
    def load(
        cls,
        key_dir: str | Path | None = None,
        *,
        now: datetime | None = None,
    ) -> "AgentZSigner":
        configured = key_dir if key_dir is not None else os.environ.get("AGENTZ_KEY_DIR")
        if not configured:
            raise AssuranceUnavailable("AGENTZ_KEY_DIR is not configured")
        directory = Path(configured).expanduser()
        if not directory.is_absolute() or directory.is_symlink() or not directory.is_dir():
            raise AssuranceUnavailable("AGENTZ_KEY_DIR must be a real absolute directory")
        directory = directory.resolve(strict=True)
        repo_root = Path(__file__).resolve().parents[2]
        try:
            directory.relative_to(repo_root)
        except ValueError:
            pass
        else:
            raise AssuranceUnavailable("AgentZ key directory must be outside the repository")
        if os.name != "nt" and stat.S_IMODE(directory.stat().st_mode) & 0o077:
            raise AssuranceUnavailable("AgentZ key directory permissions must be 0700")
        path = directory / _KEY_FILE
        if path.is_symlink() or not path.is_file():
            raise AssuranceUnavailable("AgentZ assurance private key is missing or unsafe")

        try:
            mode = stat.S_IMODE(path.stat().st_mode)
            if os.name != "nt" and mode & 0o077:
                raise AssuranceUnavailable("AgentZ assurance key permissions must be 0600")
            pem = path.read_bytes()
            private_key = serialization.load_pem_private_key(pem, password=None)
        except AssuranceUnavailable:
            raise
        except Exception as exc:
            raise AssuranceUnavailable("AgentZ assurance private key cannot be loaded") from exc

        if not isinstance(private_key, Ed25519PrivateKey):
            raise AssuranceUnavailable("AgentZ assurance key must be Ed25519")
        derived = identity.did_key_from_pem(pem)
        published = identity.published_identity()
        if derived != published["did_key"]:
            raise AssuranceUnavailable("AgentZ key does not match its published did:key")
        if derived != identity.DID_KEY:
            raise AssuranceUnavailable("AgentZ key does not match the active AgentZ identity")
        if derived == authichain_issuer_did_key():
            raise AssuranceUnavailable("AgentZ key must remain distinct from the AuthiChain issuer key")

        current = now or datetime.now(timezone.utc)
        expiry = datetime.fromisoformat(published["valid_until"].replace("Z", "+00:00"))
        if current.tzinfo is None:
            raise ValueError("now must be timezone-aware")
        if current >= expiry:
            raise AssuranceUnavailable("published AgentZ signing identity is expired")

        return cls(
            private_key=private_key,
            did_key=derived,
            did_web=published["did"],
            valid_until=published["valid_until"],
            key_path=path,
        )

    def sign(self, payload: Mapping[str, Any]) -> dict[str, str]:
        """Sign as AgentZ only; no caller-controlled issuer override is accepted."""
        return sign_with_ed25519(payload, self.private_key, self.did_key)
