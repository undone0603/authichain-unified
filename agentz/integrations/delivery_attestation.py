"""Offline verifier for independently signed buyer-delivery receipts.

This verifier is deliberately separate from buyer_response.delivery_ready().
A valid receipt proves one completed, recipient-accepted delivery; it does not
by itself authorize payment collection, future delivery promises, or release.
The trust pin must be supplied out-of-band by an operator independent of
AuthiChain. No key is generated, fetched, or trusted by this module.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
from datetime import datetime, timezone
from typing import Any, Mapping

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

OFFER_ID = "agentz-buyer-review-25-records-75-usd"
OFFER_VERSION = "1"
ATTESTATION_FIELDS = frozenset({
    "version", "attestation_id", "delivery_id", "offer_id", "offer_version",
    "recipient_id", "scope_sha256", "artifact_sha256", "delivered_at",
    "accepted_at", "acceptance_evidence_sha256", "signer_id", "expires_at",
})
ENVELOPE_FIELDS = frozenset({"attestation", "signature"})
HEX_256 = re.compile(r"^[a-f0-9]{64}$")
B64URL = re.compile(r"^[A-Za-z0-9_-]+$")


class DeliveryAttestationError(ValueError):
    """Receipt is malformed, untrusted, expired, or does not bind the delivery."""


def _canonical_json(value: Any) -> bytes:
    """Stable UTF-8 JSON for this schema (no floats, NaN, or duplicate keys)."""
    try:
        return json.dumps(
            value, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
            allow_nan=False,
        ).encode("utf-8")
    except (TypeError, ValueError, UnicodeEncodeError) as exc:
        raise DeliveryAttestationError("attestation is not canonicalizable JSON") from exc


def _timestamp(value: Any, field: str) -> datetime:
    if not isinstance(value, str):
        raise DeliveryAttestationError(f"{field} must be an ISO-8601 timestamp")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise DeliveryAttestationError(f"{field} must be an ISO-8601 timestamp") from None
    if parsed.tzinfo is None:
        raise DeliveryAttestationError(f"{field} must include a timezone")
    return parsed.astimezone(timezone.utc)


def _digest(value: Any, field: str) -> str:
    if not isinstance(value, str) or not HEX_256.fullmatch(value):
        raise DeliveryAttestationError(f"{field} must be a lowercase SHA-256 hex digest")
    return value


def _b64url_decode(value: Any) -> bytes:
    if not isinstance(value, str) or not B64URL.fullmatch(value):
        raise DeliveryAttestationError("signature must be unpadded base64url")
    try:
        return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except (ValueError, base64.binascii.Error):
        raise DeliveryAttestationError("signature encoding is invalid") from None


def verify_delivery_attestation(
    envelope: Any,
    *,
    artifact: bytes,
    acceptance_evidence: bytes,
    scope: bytes,
    trusted_signers: Mapping[str, Mapping[str, str]],
    expected_delivery_id: str,
    expected_recipient_id: str,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Verify an externally signed receipt against out-of-band trust pins.

    trusted_signers is provisioned independently and shaped as:
      {signer_id: {"key_id": "...", "public_key_b64url": "<32-byte Ed25519 key>"}}

    The signature covers the complete attestation object. Both artifact bytes
    and recipient acceptance evidence are hashed locally and compared with the
    signed claims. A valid result is evidence of a completed delivery only.
    """
    if not isinstance(envelope, dict) or set(envelope) != ENVELOPE_FIELDS:
        raise DeliveryAttestationError("envelope must contain exactly attestation and signature")
    claim = envelope["attestation"]
    sig_obj = envelope["signature"]
    if not isinstance(claim, dict) or set(claim) != ATTESTATION_FIELDS:
        raise DeliveryAttestationError("attestation fields do not match the required schema")
    if not isinstance(sig_obj, dict) or set(sig_obj) != {"key_id", "value"}:
        raise DeliveryAttestationError("signature must contain exactly key_id and value")

    signer_id, key_id = claim["signer_id"], sig_obj["key_id"]
    if not isinstance(signer_id, str) or not signer_id.startswith("https://"):
        raise DeliveryAttestationError("signer_id must be an HTTPS organization identifier")
    if "authichain.com" in signer_id.lower():
        raise DeliveryAttestationError("AuthiChain cannot act as the independent delivery attestor")
    pin = trusted_signers.get(signer_id) if isinstance(trusted_signers, Mapping) else None
    if not isinstance(pin, Mapping) or pin.get("key_id") != key_id:
        raise DeliveryAttestationError("signer or key is not present in the out-of-band trust pins")

    if claim["version"] != "1" or claim["offer_id"] != OFFER_ID or claim["offer_version"] != OFFER_VERSION:
        raise DeliveryAttestationError("unsupported delivery attestation or offer version")
    for field in ("attestation_id", "delivery_id", "recipient_id"):
        if not isinstance(claim[field], str) or not claim[field].strip():
            raise DeliveryAttestationError(f"{field} must be a non-empty string")
    if claim["delivery_id"] != expected_delivery_id:
        raise DeliveryAttestationError("delivery_id does not match the expected delivery")
    if claim["recipient_id"] != expected_recipient_id:
        raise DeliveryAttestationError("recipient_id does not match the expected recipient")

    scope_hash = _digest(claim["scope_sha256"], "scope_sha256")
    artifact_hash = _digest(claim["artifact_sha256"], "artifact_sha256")
    acceptance_hash = _digest(claim["acceptance_evidence_sha256"], "acceptance_evidence_sha256")
    actual_scope_hash = hashlib.sha256(scope).hexdigest()
    actual_artifact_hash = hashlib.sha256(artifact).hexdigest()
    actual_acceptance_hash = hashlib.sha256(acceptance_evidence).hexdigest()
    if scope_hash != actual_scope_hash:
        raise DeliveryAttestationError("agreed scope digest mismatch")
    if artifact_hash != actual_artifact_hash:
        raise DeliveryAttestationError("delivered artifact digest mismatch")
    if acceptance_hash != actual_acceptance_hash:
        raise DeliveryAttestationError("recipient acceptance evidence digest mismatch")

    delivered = _timestamp(claim["delivered_at"], "delivered_at")
    accepted = _timestamp(claim["accepted_at"], "accepted_at")
    expires = _timestamp(claim["expires_at"], "expires_at")
    clock = now or datetime.now(timezone.utc)
    if clock.tzinfo is None:
        raise DeliveryAttestationError("verification clock must be timezone-aware")
    clock = clock.astimezone(timezone.utc)
    if delivered > accepted:
        raise DeliveryAttestationError("acceptance cannot precede delivery")
    if expires <= accepted or clock > expires:
        raise DeliveryAttestationError("attestation is expired or has an invalid expiry")
    if accepted > clock:
        raise DeliveryAttestationError("attestation acceptance timestamp is in the future")

    public_key_text = pin.get("public_key_b64url")
    if not isinstance(public_key_text, str):
        raise DeliveryAttestationError("trusted signer pin has no public key")
    raw_key = _b64url_decode(public_key_text)
    if len(raw_key) != 32:
        raise DeliveryAttestationError("trusted Ed25519 public key must be 32 bytes")
    signature = _b64url_decode(sig_obj["value"])
    if len(signature) != 64:
        raise DeliveryAttestationError("Ed25519 signature must be 64 bytes")
    try:
        Ed25519PublicKey.from_public_bytes(raw_key).verify(signature, _canonical_json(claim))
    except (InvalidSignature, ValueError):
        raise DeliveryAttestationError("independent signer signature is invalid") from None

    return {
        "valid": True,
        "attestation_id": claim["attestation_id"],
        "delivery_id": claim["delivery_id"],
        "recipient_id": claim["recipient_id"],
        "scope_sha256": scope_hash,
        "artifact_sha256": artifact_hash,
        "acceptance_evidence_sha256": acceptance_hash,
        "signer_id": signer_id,
        "key_id": key_id,
        "delivered_at": delivered.isoformat(),
        "accepted_at": accepted.isoformat(),
        "evidence_class": "independently_signed_completed_delivery",
        "payment_authorized": False,
        "future_delivery_authorized": False,
    }
