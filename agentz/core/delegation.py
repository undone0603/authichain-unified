"""Fail-closed owner-signed, single-effect delegation verification.

No owner key, grant issuer, or production storage is bundled here. Trust and
state adapters must be supplied by a trusted host. The test adapter is synthetic.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
from dataclasses import dataclass
from typing import Any, Mapping, Protocol

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

DELEGATION_AUDIENCE = "agentz://execution-boundary/v1"
MAX_TTL_SECONDS = 300
_HEX = re.compile(r"^[0-9a-f]{64}$")
_ID = re.compile(r"^[A-Za-z0-9._:-]{8,128}$")
_B64 = re.compile(r"^[A-Za-z0-9_-]{86}$")
_FIELDS = {
    "version", "issuer", "kid", "subject", "audience", "delegation_id",
    "issued_at", "not_before", "expires_at", "workflow_id", "handler",
    "effect_id", "request_sha256", "permissions", "spend_limit_usd",
    "redelegation_allowed",
}


class DelegationDenied(RuntimeError):
    def __init__(self, code: str, detail: str = "") -> None:
        self.code = code
        super().__init__(f"{code}: {detail}" if detail else code)


@dataclass(frozen=True)
class EffectRequest:
    workflow_id: str
    handler: str
    effect_id: str
    request_sha256: str
    audience: str = DELEGATION_AUDIENCE

    def validate(self) -> None:
        for name in ("workflow_id", "handler", "effect_id"):
            value = getattr(self, name)
            if not isinstance(value, str) or not value or len(value) > 200:
                raise DelegationDenied("SCOPE_MISMATCH", f"invalid {name}")
        if self.audience != DELEGATION_AUDIENCE:
            raise DelegationDenied("WRONG_AUDIENCE")
        if not isinstance(self.request_sha256, str) or not _HEX.fullmatch(self.request_sha256):
            raise DelegationDenied("SCOPE_MISMATCH", "expected lowercase SHA-256 digest")


class OwnerKeyResolver(Protocol):
    def get_owner_public_key(self, issuer: str, kid: str) -> bytes | None: ...
    def is_owner_key_revoked(self, issuer: str, kid: str) -> bool: ...


class DelegationStateStore(Protocol):
    def is_delegation_revoked(self, delegation_id: str, grant_sha256: str) -> bool: ...
    # Must atomically reject revoked/replayed IDs and record the one-use claim.
    # Indeterminate state must raise; it must never return "claimed".
    def claim_if_active(self, delegation_id: str, grant_sha256: str, request_sha256: str, now: int) -> str: ...


@dataclass(frozen=True)
class AdmissionPermit:
    delegation_id: str
    grant_sha256: str
    request: EffectRequest


class DelegationVerifier:
    def __init__(self, owner_keys: OwnerKeyResolver, state: DelegationStateStore, *, expected_subject: str):
        if not isinstance(expected_subject, str) or not expected_subject:
            raise ValueError("expected_subject is required")
        self._owner_keys, self._state = owner_keys, state
        self._expected_subject = expected_subject

    @staticmethod
    def canonical_payload(payload: Mapping[str, Any]) -> bytes:
        try:
            return json.dumps(payload, sort_keys=True, separators=(",", ":"),
                              ensure_ascii=True, allow_nan=False).encode("ascii")
        except (TypeError, ValueError, UnicodeEncodeError) as exc:
            raise DelegationDenied("MALFORMED_GRANT", "not canonical JSON") from exc

    def _verify(self, grant: Mapping[str, Any], request: EffectRequest, *, now: int):
        request.validate()
        if not isinstance(grant, Mapping) or set(grant) != {"payload", "signature"}:
            raise DelegationDenied("MALFORMED_GRANT", "expected payload and signature only")
        p, signature = grant["payload"], grant["signature"]
        if not isinstance(p, Mapping) or set(p) != _FIELDS:
            raise DelegationDenied("MALFORMED_GRANT", "payload schema mismatch")
        p = dict(p)
        if type(p["version"]) is not int or p["version"] != 1:
            raise DelegationDenied("MALFORMED_GRANT", "unsupported version")
        for name in ("issuer", "kid", "subject", "audience", "delegation_id",
                     "workflow_id", "handler", "effect_id"):
            if not isinstance(p[name], str) or not p[name] or len(p[name]) > 256:
                raise DelegationDenied("MALFORMED_GRANT", f"invalid {name}")
        if not _ID.fullmatch(p["delegation_id"]):
            raise DelegationDenied("MALFORMED_GRANT", "invalid delegation_id")
        for name in ("issued_at", "not_before", "expires_at", "spend_limit_usd"):
            if type(p[name]) is not int or p[name] < 0:
                raise DelegationDenied("MALFORMED_GRANT", f"invalid {name}")
        if p["spend_limit_usd"] != 0 or p["redelegation_allowed"] is not False:
            raise DelegationDenied("SCOPE_MISMATCH", "zero spend and no redelegation required")
        if p["permissions"] != ["execute_effect"]:
            raise DelegationDenied("SCOPE_MISMATCH", "one execute_effect permission required")
        if not isinstance(p["request_sha256"], str) or not _HEX.fullmatch(p["request_sha256"]):
            raise DelegationDenied("MALFORMED_GRANT", "invalid request digest")
        if not isinstance(signature, str) or not _B64.fullmatch(signature):
            raise DelegationDenied("MALFORMED_GRANT", "invalid Ed25519 signature encoding")

        if p["subject"] != self._expected_subject:
            raise DelegationDenied("WRONG_SUBJECT")
        if p["audience"] != request.audience or p["audience"] != DELEGATION_AUDIENCE:
            raise DelegationDenied("WRONG_AUDIENCE")
        if (p["workflow_id"], p["handler"], p["effect_id"], p["request_sha256"]) != (
            request.workflow_id, request.handler, request.effect_id, request.request_sha256
        ):
            raise DelegationDenied("SCOPE_MISMATCH")

        issued, nbf, exp = p["issued_at"], p["not_before"], p["expires_at"]
        if not issued <= nbf < exp:
            raise DelegationDenied("MALFORMED_GRANT", "invalid validity ordering")
        if exp - issued > MAX_TTL_SECONDS:
            raise DelegationDenied("TTL_TOO_LONG")
        if now < nbf:
            raise DelegationDenied("NOT_YET_VALID")
        if now >= exp:
            raise DelegationDenied("EXPIRED")

        try:
            key = self._owner_keys.get_owner_public_key(p["issuer"], p["kid"])
            if key is None:
                raise DelegationDenied("UNTRUSTED_OWNER_KEY")
            if self._owner_keys.is_owner_key_revoked(p["issuer"], p["kid"]):
                raise DelegationDenied("OWNER_KEY_REVOKED")
        except DelegationDenied:
            raise
        except Exception as exc:
            raise DelegationDenied("OWNER_TRUST_UNAVAILABLE") from exc
        if not isinstance(key, bytes) or len(key) != 32:
            raise DelegationDenied("UNTRUSTED_OWNER_KEY", "raw Ed25519 key required")
        try:
            sig = base64.urlsafe_b64decode(signature + "==")
            Ed25519PublicKey.from_public_bytes(key).verify(sig, self.canonical_payload(p))
        except (InvalidSignature, ValueError, TypeError) as exc:
            raise DelegationDenied("SIGNATURE_INVALID") from exc

        digest = hashlib.sha256(self.canonical_payload(p) + b"." + sig).hexdigest()
        try:
            if self._state.is_delegation_revoked(p["delegation_id"], digest):
                raise DelegationDenied("GRANT_REVOKED")
        except DelegationDenied:
            raise
        except Exception as exc:
            raise DelegationDenied("REVOCATION_STATUS_UNAVAILABLE") from exc
        return p, digest

    def authorize_at_admission(self, grant: Mapping[str, Any], request: EffectRequest, *, now: int) -> AdmissionPermit:
        p, digest = self._verify(grant, request, now=now)
        return AdmissionPermit(p["delegation_id"], digest, request)

    def authorize_at_effect(self, grant: Mapping[str, Any], permit: AdmissionPermit,
                            request: EffectRequest, *, now: int) -> None:
        """Re-verify immediately before the effect and atomically claim once."""
        if permit.request != request:
            raise DelegationDenied("SCOPE_MISMATCH", "effect differs from admitted request")
        p, digest = self._verify(grant, request, now=now)
        if p["delegation_id"] != permit.delegation_id or digest != permit.grant_sha256:
            raise DelegationDenied("GRANT_CHANGED")
        try:
            result = self._state.claim_if_active(permit.delegation_id, digest, request.request_sha256, now)
        except DelegationDenied:
            raise
        except Exception as exc:
            raise DelegationDenied("STATE_STORE_UNAVAILABLE") from exc
        if result == "revoked":
            raise DelegationDenied("GRANT_REVOKED")
        if result == "replay":
            raise DelegationDenied("REPLAY")
        if result != "claimed":
            raise DelegationDenied("STATE_STORE_UNAVAILABLE", "invalid state-store result")


def bind_effect_authorizer(verifier: DelegationVerifier, grant: Mapping[str, Any],
                           permit: AdmissionPermit, *, clock: Any):
    """Create the callback ExecutionContext invokes at the final effect edge."""
    def authorize(request: EffectRequest) -> None:
        verifier.authorize_at_effect(grant, permit, request, now=int(clock()))
    return authorize
