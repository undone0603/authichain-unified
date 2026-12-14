"""Offline verifier for independently signed buyer-delivery receipts.

This verifier is deliberately separate from buyer_response.delivery_ready().
It verifies a signed evidence claim against caller-supplied, out-of-band trust
pins. It does not establish signer independence, recipient authority, delivery
transport, durable replay uniqueness, payment authorization, or release.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import math
import re
from datetime import datetime, timezone
from typing import Any, Callable, Mapping
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

OFFER_ID = "agentz-buyer-review-25-records-75-usd"
OFFER_VERSION = "1"
ATTESTATION_FIELDS = frozenset({
    "version", "attestation_id", "delivery_id", "offer_id", "offer_version",
    "recipient_id", "scope_sha256", "artifact_sha256", "delivered_at",
    "accepted_at", "acceptance_evidence_sha256", "signer_id", "key_id",
    "expires_at",
})
ENVELOPE_FIELDS = frozenset({"attestation", "signature"})
HEX_256 = re.compile(r"^[a-f0-9]{64}$")
B64URL = re.compile(r"^[A-Za-z0-9_-]+$")


class DeliveryAttestationError(ValueError):
    """Receipt is malformed, untrusted, expired, or does not bind the delivery."""


def _reject_duplicate_pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise DeliveryAttestationError(f"duplicate JSON object key: {key}")
        result[key] = value
    return result


def parse_delivery_attestation(raw: bytes) -> dict[str, Any]:
    """Strictly parse UTF-8 JSON, rejecting duplicate keys and non-finite numbers."""
    if not isinstance(raw, bytes):
        raise DeliveryAttestationError("envelope input must be UTF-8 bytes")
    try:
        parsed = json.loads(
            raw.decode("utf-8"),
            object_pairs_hook=_reject_duplicate_pairs,
            parse_constant=lambda value: (_ for _ in ()).throw(
                DeliveryAttestationError(f"invalid JSON numeric constant: {value}")
            ),
        )
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise DeliveryAttestationError("envelope must be valid UTF-8 JSON") from exc
    if not isinstance(parsed, dict):
        raise DeliveryAttestationError("envelope JSON root must be an object")
    return parsed


def _validate_json_values(value: Any) -> None:
    if value is None or isinstance(value, (str, bool, int)):
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise DeliveryAttestationError("floating-point values are not allowed")
        raise DeliveryAttestationError("floating-point values are not allowed")
    if isinstance(value, list):
        for item in value:
            _validate_json_values(item)
        return
    if isinstance(value, dict):
        if not all(isinstance(key, str) for key in value):
            raise DeliveryAttestationError("JSON object keys must be strings")
        for item in value.values():
            _validate_json_values(item)
        return
    raise DeliveryAttestationError("attestation contains a non-JSON value")


def _canonical_json(value: Any) -> bytes:
    """Canonical UTF-8 JSON: sorted keys, compact separators, no floats."""
    _validate_json_values(value)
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
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise DeliveryAttestationError(f"{field} must include a timezone")
    return parsed.astimezone(timezone.utc)


def _digest(value: Any, field: str) -> str:
    if not isinstance(value, str) or not HEX_256.fullmatch(value):
        raise DeliveryAttestationError(f"{field} must be a lowercase SHA-256 hex digest")
    return value


def _b64url_decode(value: Any, field: str) -> bytes:
    if not isinstance(value, str) or not B64URL.fullmatch(value):
        raise DeliveryAttestationError(f"{field} must be unpadded base64url")
    try:
        return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except (ValueError, binascii.Error):
        raise DeliveryAttestationError(f"{field} encoding is invalid") from None


def _validate_signer_id(value: Any) -> str:
    if not isinstance(value, str):
        raise DeliveryAttestationError("signer_id must be an HTTPS organization identifier")
    try:
        parsed = urlsplit(value)
        hostname = parsed.hostname
        # Accessing port also validates malformed port syntax.
        _ = parsed.port
    except ValueError:
        raise DeliveryAttestationError("signer_id URL is malformed") from None
    if (
        parsed.scheme.lower() != "https" or not hostname
        or parsed.username is not None or parsed.password is not None
        or parsed.query or parsed.fragment
    ):
        raise DeliveryAttestationError("signer_id must be a canonical HTTPS organization identifier")
    host = hostname.lower()
    if (
        host.endswith(".") or parsed.netloc != host
        or parsed.path not in ("", "/") or value != f"https://{host}"
    ):
        raise DeliveryAttestationError("signer_id must be a canonical HTTPS origin without path or port")
    if host == "authichain.com" or host.endswith(".authichain.com"):
        raise DeliveryAttestationError("AuthiChain cannot act as the independent delivery attestor")
    return value


def verify_delivery_attestation(
    raw_envelope: bytes,
    *,
    artifact: bytes,
    acceptance_evidence: bytes,
    scope: bytes,
    trusted_signers: Mapping[str, Mapping[str, str]],
    expected_delivery_id: str,
    expected_recipient_id: str,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Verify a signed receipt against independently provisioned trust pins.

    Trust pin shape:
      {signer_id: {"key_id": "...", "public_key_b64url": "...",
                   "valid_from": optional ISO-8601, "revoked_at": optional ISO-8601}}

    The signed attestation includes key_id. Durable replay prevention must be
    enforced by the stateful caller using attestation_id/delivery_id; this
    stateless verifier intentionally does not claim uniqueness or consume IDs.
    """
    envelope = parse_delivery_attestation(raw_envelope)
    if set(envelope) != ENVELOPE_FIELDS:
        raise DeliveryAttestationError("envelope must contain exactly attestation and signature")
    claim = envelope["attestation"]
    sig_obj = envelope["signature"]
    if not isinstance(claim, dict) or set(claim) != ATTESTATION_FIELDS:
        raise DeliveryAttestationError("attestation fields do not match the required schema")
    if not isinstance(sig_obj, dict) or set(sig_obj) != {"value"}:
        raise DeliveryAttestationError("signature must contain exactly value")
    _canonical_json(claim)

    signer_id = _validate_signer_id(claim["signer_id"])
    key_id = claim["key_id"]
    if not isinstance(key_id, str) or not key_id.strip():
        raise DeliveryAttestationError("key_id must be a non-empty string")
    pin = trusted_signers.get(signer_id) if isinstance(trusted_signers, Mapping) else None
    if not isinstance(pin, Mapping) or pin.get("key_id") != key_id:
        raise DeliveryAttestationError("signer or key is not present in the out-of-band trust pins")

    if claim["version"] != "1" or claim["offer_id"] != OFFER_ID or claim["offer_version"] != OFFER_VERSION:
        raise DeliveryAttestationError("unsupported delivery attestation or offer version")
    for field in ("attestation_id", "delivery_id", "recipient_id"):
        if not isinstance(claim[field], str) or not claim[field].strip():
            raise DeliveryAttestationError(f"{field} must be a non-empty string")
    if not isinstance(expected_delivery_id, str) or claim["delivery_id"] != expected_delivery_id:
        raise DeliveryAttestationError("delivery_id does not match the expected delivery")
    if not isinstance(expected_recipient_id, str) or claim["recipient_id"] != expected_recipient_id:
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
    if not isinstance(clock, datetime) or clock.tzinfo is None or clock.utcoffset() is None:
        raise DeliveryAttestationError("verification clock must be timezone-aware")
    clock = clock.astimezone(timezone.utc)
    if delivered > clock:
        raise DeliveryAttestationError("delivery timestamp is in the future")
    if delivered > accepted:
        raise DeliveryAttestationError("acceptance cannot precede delivery")
    if accepted > clock:
        raise DeliveryAttestationError("attestation acceptance timestamp is in the future")
    if expires <= accepted or clock > expires:
        raise DeliveryAttestationError("attestation is expired or has an invalid expiry")

    valid_from = pin.get("valid_from")
    revoked_at = pin.get("revoked_at")
    if valid_from is not None and delivered < _timestamp(valid_from, "trusted key valid_from"):
        raise DeliveryAttestationError("trusted signer key was not yet valid at delivery")
    if revoked_at is not None and clock >= _timestamp(revoked_at, "trusted key revoked_at"):
        raise DeliveryAttestationError("trusted signer key is revoked")

    raw_key = _b64url_decode(pin.get("public_key_b64url"), "trusted public key")
    if len(raw_key) != 32:
        raise DeliveryAttestationError("trusted Ed25519 public key must be 32 bytes")
    signature = _b64url_decode(sig_obj["value"], "signature")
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


class DeliveryAttestationReplayError(DeliveryAttestationError):
    """A receipt has already been consumed or durable replay state is unavailable."""


def verify_and_consume_delivery_attestation(
    raw_envelope: bytes,
    *,
    artifact: bytes,
    acceptance_evidence: bytes,
    scope: bytes,
    trusted_signers: Mapping[str, Mapping[str, str]],
    expected_delivery_id: str,
    expected_recipient_id: str,
    replay_rpc: Callable[[str, dict[str, Any]], Any],
    now: datetime | None = None,
) -> dict[str, Any]:
    """Verify bytes, then atomically consume both receipt and delivery IDs in Postgres.

    replay_rpc must invoke the restricted Postgres RPC
    consume_delivery_attestation against the primary durable database.
    Any RPC error, ambiguous response, or duplicate returns HOLD by raising.
    This helper does not fall back to memory, local disk, or a cache.
    """
    verified = verify_delivery_attestation(
        raw_envelope,
        artifact=artifact,
        acceptance_evidence=acceptance_evidence,
        scope=scope,
        trusted_signers=trusted_signers,
        expected_delivery_id=expected_delivery_id,
        expected_recipient_id=expected_recipient_id,
        now=now,
    )
    params = {
        "p_attestation_id": verified["attestation_id"],
        "p_delivery_id": verified["delivery_id"],
        "p_recipient_id": verified["recipient_id"],
        "p_signer_id": verified["signer_id"],
        "p_key_id": verified["key_id"],
        "p_receipt_sha256": hashlib.sha256(raw_envelope).hexdigest(),
    }
    try:
        consumed = replay_rpc("consume_delivery_attestation", params)
    except Exception as exc:
        raise DeliveryAttestationReplayError(
            f"durable replay store unavailable: {type(exc).__name__}"
        ) from None
    if consumed is not True:
        raise DeliveryAttestationReplayError(
            "receipt or delivery ID was already consumed, or replay RPC response was ambiguous"
        )
    return {**verified, "replay_status": "first_use_durably_consumed"}
