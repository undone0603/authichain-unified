# SPDX-License-Identifier: Apache-2.0
"""Opt-in experimental FIPS 204 ML-DSA verification for AuthiChain records.

Separate from the production JavaScript verifier. Checks signatures only against
a caller-supplied local trust entry; no anchoring, enrollment, or live revocation.
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Mapping, Optional, Union

from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
try:
    from cryptography.hazmat.primitives.asymmetric import mldsa as _mldsa
except ImportError:  # cryptography < 47; fail closed
    _mldsa = None

from .verifier import base58_decode, base58_encode, signing_bytes

AUTHICHAIN_MLDSA_CONTEXT = "authichain-record-v1"
# Signed issuer clocks may be ahead of the verifier by up to five minutes.
MAX_FUTURE_PROOF_SKEW = timedelta(minutes=5)
AUTHICHAIN_MLDSA_PROOF_TYPE = "AuthiChainMLDSAProof2026"
SUPPORTED_ML_DSA_ALGORITHMS = ("ML-DSA-44", "ML-DSA-65", "ML-DSA-87")

# FIPS 204 raw public-key and signature lengths, bytes.
_ALGORITHM_PARAMETERS = {
    "ML-DSA-44": ("MLDSA44PublicKey", 1312, 2420),
    "ML-DSA-65": ("MLDSA65PublicKey", 1952, 3309),
    "ML-DSA-87": ("MLDSA87PublicKey", 2592, 4627),
}
_REQUIRED_TOP = ("@context", "type", "issuer", "validFrom", "proof")
_REQUIRED_PROOF = frozenset({
    "type", "cryptosuite", "created", "verificationMethod",
    "proofPurpose", "context", "proofValue",
})
_REQUIRED_TRUSTED_KEY = frozenset({"issuer", "cryptosuite", "publicKeyHex"})
_HEX_RE = re.compile(r"^(?:[0-9a-f]{2})+$")


class UnsupportedMLDSAAlgorithm(ValueError):
    """Raised for unrecognized suites or an unavailable ML-DSA provider."""


def _algorithm_parameters(cryptosuite: str):
    if not isinstance(cryptosuite, str) or cryptosuite not in _ALGORITHM_PARAMETERS:
        raise UnsupportedMLDSAAlgorithm(f"unsupported ML-DSA algorithm: {cryptosuite!r}")
    if _mldsa is None:
        raise UnsupportedMLDSAAlgorithm(
            "ML-DSA provider unavailable; install cryptography>=48,<49"
        )
    class_name, public_len, signature_len = _ALGORITHM_PARAMETERS[cryptosuite]
    key_class = getattr(_mldsa, class_name, None)
    if key_class is None:
        raise UnsupportedMLDSAAlgorithm(f"cryptography provider lacks {cryptosuite}")
    return key_class, public_len, signature_len


def verify_ml_dsa_signature(
    cryptosuite: str,
    public_key: bytes,
    signature: bytes,
    message: bytes,
    *,
    context: bytes = b"",
) -> bool:
    """Verify FIPS 204 ML-DSA; never negotiate or fall back to another algorithm.

    Malformed encodings/lengths and invalid contexts raise ValueError. A
    well-formed but cryptographically invalid signature returns False.
    Unsupported labels, including EdDSA aliases, raise UnsupportedMLDSAAlgorithm.
    """
    key_class, public_len, signature_len = _algorithm_parameters(cryptosuite)
    for label, value in (("public_key", public_key), ("signature", signature),
                         ("message", message), ("context", context)):
        if not isinstance(value, (bytes, bytearray, memoryview)):
            raise TypeError(f"{label} must be bytes-like")
    public_key, signature, message, context = (
        bytes(public_key), bytes(signature), bytes(message), bytes(context)
    )
    if len(public_key) != public_len:
        raise ValueError(f"{cryptosuite} public key must be {public_len} bytes")
    if len(signature) != signature_len:
        raise ValueError(f"{cryptosuite} signature must be {signature_len} bytes")
    if len(context) > 255:
        raise ValueError("ML-DSA context must not exceed 255 bytes")
    try:
        key = key_class.from_public_bytes(public_key)
        key.verify(signature, message, context=context)
        return True
    except InvalidSignature:
        return False
    except UnsupportedAlgorithm as exc:
        raise UnsupportedMLDSAAlgorithm(
            f"cryptography backend does not support {cryptosuite}"
        ) from exc


# RFC 3339 ranges are enforced here, before datetime normalization: hours
# 00-23 (no hour 24 rollover), minutes/seconds 00-59, offsets up to 23:59.
_RFC3339_INSTANT_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?"
    r"(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$"
)


def _parse_instant(value: Any) -> Optional[datetime]:
    """Parse the profile's RFC 3339 instant with an explicit UTC offset."""
    if not isinstance(value, str) or not _RFC3339_INSTANT_RE.fullmatch(value):
        return None
    candidate = value[:-1] + "+00:00" if value.endswith("Z") else value
    try:
        parsed = datetime.fromisoformat(candidate)
        # An offset can push the UTC instant past datetime's year range
        # (e.g. 9999-12-31T23:59:59-23:59): reject, never raise.
        return parsed.astimezone(timezone.utc)
    except (ValueError, OverflowError):
        return None


def _current_instant(value: Optional[Union[str, datetime]]) -> datetime:
    if value is None:
        return datetime.now(timezone.utc)
    if isinstance(value, datetime):
        parsed = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)
    parsed = _parse_instant(value)
    if parsed is None:
        raise ValueError("now must be an ISO-8601 timestamp or datetime")
    return parsed


def _invalid(reasons, checks):
    return {"verdict": "invalid", "reasons": list(reasons), "checks": dict(checks)}


def verify_mldsa_record(
    record: Any,
    trusted_keys: Mapping[str, Mapping[str, Any]],
    *,
    now: Optional[Union[str, datetime]] = None,
) -> Dict[str, Any]:
    """Verify an opt-in ML-DSA record using a caller-curated local trust map.

    {verificationMethod: {"issuer": str, "cryptosuite": suite,
                           "publicKeyHex": lowercase raw public-key hex}}

    Only the exact supported FIPS 204 suite labels are accepted. This function
    never delegates to Ed25519, ECDSA, or the production verifier.
    """
    checks: Dict[str, Any] = {}
    if not isinstance(record, dict):
        return _invalid(["record_not_object"], checks)
    missing = [f"missing_field:{key}" for key in _REQUIRED_TOP if key not in record]
    subject = record.get("credentialSubject")
    if not isinstance(subject, dict) or not isinstance(subject.get("id"), str) or not subject["id"]:
        missing.append("missing_field:credentialSubject.id")
    if missing:
        return _invalid(missing, checks)

    proof = record.get("proof")
    if not isinstance(proof, dict):
        return _invalid(["proof_not_object"], checks)
    cryptosuite = proof.get("cryptosuite")
    checks["cryptosuite"] = cryptosuite
    if not isinstance(cryptosuite, str) or cryptosuite not in SUPPORTED_ML_DSA_ALGORITHMS:
        checks["algorithmSupported"] = False
        return _invalid([f"unsupported_algorithm:{cryptosuite!r}"], checks)
    checks["algorithmSupported"] = True

    if set(proof) != _REQUIRED_PROOF:
        return _invalid(["proof_schema_invalid"], checks)
    if proof.get("type") != AUTHICHAIN_MLDSA_PROOF_TYPE:
        return _invalid(["proof_type_unsupported"], checks)
    if proof.get("proofPurpose") != "assertionMethod":
        return _invalid(["proof_purpose_unsupported"], checks)
    if proof.get("context") != AUTHICHAIN_MLDSA_CONTEXT:
        return _invalid(["proof_context_mismatch"], checks)
    if not isinstance(record.get("issuer"), str) or not record["issuer"]:
        return _invalid(["issuer_invalid"], checks)

    created = _parse_instant(proof.get("created"))
    if created is None:
        return _invalid(["proof_created_malformed"], checks)
    valid_from = _parse_instant(record.get("validFrom"))
    if valid_from is None:
        return _invalid(["validFrom_malformed"], checks)
    current = _current_instant(now)
    if created > current + MAX_FUTURE_PROOF_SKEW:
        return _invalid(["proof_created_in_future"], checks)
    if valid_from > current:
        return _invalid(["not_yet_valid"], checks)
    if "validUntil" in record:
        valid_until = _parse_instant(record.get("validUntil"))
        if valid_until is None:
            return _invalid(["validUntil_malformed"], checks)
        if valid_until < valid_from:
            return _invalid(["validity_window_invalid"], checks)
        if valid_until < current:
            return _invalid(["expired"], checks)

    key_id = proof.get("verificationMethod")
    if not isinstance(key_id, str) or not key_id:
        return _invalid(["verification_method_invalid"], checks)
    if not isinstance(trusted_keys, Mapping):
        return _invalid(["trusted_keys_not_mapping"], checks)
    trusted = trusted_keys.get(key_id)
    if not isinstance(trusted, Mapping) or set(trusted) != _REQUIRED_TRUSTED_KEY:
        return _invalid(["trusted_key_missing_or_malformed"], checks)
    if trusted.get("issuer") != record["issuer"]:
        return _invalid(["trusted_key_issuer_mismatch"], checks)
    if trusted.get("cryptosuite") != cryptosuite:
        return _invalid(["trusted_key_algorithm_mismatch"], checks)
    checks["trustedKey"] = True

    public_key_hex = trusted.get("publicKeyHex")
    if not isinstance(public_key_hex, str) or not _HEX_RE.fullmatch(public_key_hex):
        return _invalid(["trusted_public_key_encoding_invalid"], checks)
    proof_value = proof.get("proofValue")
    if not isinstance(proof_value, str) or not proof_value.startswith("z"):
        return _invalid(["proof_value_encoding_invalid"], checks)
    try:
        public_key = bytes.fromhex(public_key_hex)
        signature = base58_decode(proof_value[1:])
        if "z" + base58_encode(signature) != proof_value:
            raise ValueError("non-canonical base58btc")
    except (TypeError, ValueError) as exc:
        return _invalid([f"proof_encoding_invalid:{exc}"], checks)

    try:
        valid = verify_ml_dsa_signature(
            cryptosuite, public_key, signature, signing_bytes(record),
            context=AUTHICHAIN_MLDSA_CONTEXT.encode("ascii"),
        )
    except UnsupportedMLDSAAlgorithm as exc:
        return _invalid([f"algorithm_unavailable:{exc}"], checks)
    except (TypeError, ValueError) as exc:
        return _invalid([f"signature_unverifiable:{exc}"], checks)
    checks["signature"] = valid
    if not valid:
        return _invalid(["signature_invalid"], checks)
    return {"verdict": "valid-unanchored", "reasons": [], "checks": checks}
