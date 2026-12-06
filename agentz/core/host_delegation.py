"""Owner-signed host-runtime mandate verification and Worker-mediated effect claims.

This is the Python side of the Worker registry contract. It does not hold a
Supabase service-role credential and never creates or enrolls signing keys.
Production use requires:
  * an uncached owner SSH-key resolver,
  * an independently measured host/runtime identity provider,
  * an independently administered revocation witness,
  * the existing AgentZ identity key that matches the published did:key, and
  * the HTTPS Worker registry client.

The AuthiChain Worker/Supabase registry alone is not an independent witness.
Missing witness or missing runtime identity is a hard denial.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
import struct
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Mapping, Protocol

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

from agentz.core.delegation import DelegationDenied, EffectRequest
from agentz.core.identity import DID_KEY as PUBLISHED_AGENTZ_DID_KEY
from agentz.core.identity import VALID_UNTIL as AGENTZ_IDENTITY_VALID_UNTIL
from agentz.core.identity import did_key_from_pem

OWNER_PRINCIPAL = "github:undone0603"
OWNER_KEY_ID = "161710136"
OWNER_FINGERPRINT = "SHA256:1lFH2QVYsQ0YbAVRHQJLz6DL1pdo6/RlGPaiGyCc8Lg"
DELEGATE_DID = PUBLISHED_AGENTZ_DID_KEY
MANDATE_SCHEMA = "authichain.host-runtime-mandate/1"
AUDIENCE = "agentz://execution-boundary/v1"
SCOPE = "host-runtime-evidence-only"
EFFECT_ID = "collect_host_runtime_evidence"
ALLOWED_ACTIONS = ["collect_host_runtime_evidence"]
PROHIBITED_ACTIONS = [
    "payments", "contracts", "treasury", "production_release",
    "credential_management", "key_enrollment", "service_restart",
    "gate_change", "other_hosts_or_artifacts", "subdelegation",
]
WORKER_ORIGIN = "https://authichain.com"
MAX_MANDATE_BYTES = 32 * 1024
MAX_RESPONSE_BYTES = 64 * 1024
MAX_TTL_SECONDS = 86_400
MAX_MANDATE_AGE_SECONDS = 300
MAX_CLOCK_SKEW_SECONDS = 30

MANDATE_FIELDS = {
    "schema", "event_type", "owner_principal", "owner_key_id",
    "owner_key_fingerprint", "delegation_id", "delegate_did",
    "workflow_id", "handler", "effect_id", "request_sha256",
    "host_id", "runtime_identity_sha256", "scope", "audience",
    "issued_at", "expires_at", "allowed_actions", "prohibited_actions",
    "spend_limit_usd", "redelegation_allowed", "revocation_reference",
}


def _deny(code: str, detail: str = "") -> None:
    raise DelegationDenied(code, detail)


def _canonical_json(value: Any) -> bytes:
    def check(node: Any) -> None:
        if node is None or isinstance(node, (str, bool)):
            return
        if isinstance(node, int) and not isinstance(node, bool):
            if not -(2**53 - 1) <= node <= 2**53 - 1:
                raise ValueError("non-safe integer")
            return
        if isinstance(node, float):
            raise ValueError("floating-point values are not canonical")
        if isinstance(node, list):
            for item in node:
                check(item)
            return
        if isinstance(node, dict):
            for key, item in node.items():
                if not isinstance(key, str):
                    raise ValueError("object keys must be strings")
                check(item)
            return
        raise ValueError("unsupported canonical JSON value")

    check(value)
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"),
        ensure_ascii=True, allow_nan=False,
    ).encode("ascii")


def _parse_signed_payload(payload_bytes: bytes) -> dict[str, Any]:
    if not isinstance(payload_bytes, bytes) or not payload_bytes or len(payload_bytes) > MAX_MANDATE_BYTES:
        _deny("MALFORMED_GRANT", "invalid or oversized signed mandate bytes")

    def no_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key, value in pairs:
            if key in out:
                raise ValueError("duplicate JSON key")
            out[key] = value
        return out

    try:
        payload = json.loads(
            payload_bytes.decode("ascii"),
            object_pairs_hook=no_duplicate_keys,
            parse_float=lambda _raw: (_ for _ in ()).throw(ValueError("float not allowed")),
            parse_constant=lambda _raw: (_ for _ in ()).throw(ValueError("non-finite number")),
        )
        if not isinstance(payload, dict) or _canonical_json(payload) != payload_bytes:
            _deny("MALFORMED_GRANT", "mandate must be canonical JSON bytes")
        return payload
    except DelegationDenied:
        raise
    except Exception as exc:
        raise DelegationDenied("MALFORMED_GRANT", "invalid canonical JSON") from exc


def _ssh_string(data: bytes, offset: int) -> tuple[bytes, int]:
    if offset + 4 > len(data):
        raise ValueError("truncated SSH string length")
    length = struct.unpack(">I", data[offset:offset + 4])[0]
    start, end = offset + 4, offset + 4 + length
    if end > len(data):
        raise ValueError("truncated SSH string")
    return data[start:end], end


def _encode_ssh_string(data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + data


def _ssh_ed25519_blob(raw_public_key: bytes) -> bytes:
    if len(raw_public_key) != 32:
        raise ValueError("Ed25519 public key must be 32 bytes")
    return _encode_ssh_string(b"ssh-ed25519") + _encode_ssh_string(raw_public_key)


def verify_openssh_signature(
    message: bytes,
    armor: str,
    raw_public_key: bytes,
    expected_namespace: str = "authichain-owner-delegation-v1",
) -> bool:
    """Verify OpenSSH ssh-keygen -Y sign armor against the pinned raw Ed25519 key."""
    try:
        match = re.fullmatch(
            r"-----BEGIN SSH SIGNATURE-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END SSH SIGNATURE-----\s*",
            armor,
        )
        if not match:
            return False
        binary = base64.b64decode(match.group(1).replace("\r", "").replace("\n", ""), validate=True)
        magic = b"SSHSIG"
        if not binary.startswith(magic):
            return False
        offset = len(magic)
        if offset + 4 > len(binary) or struct.unpack(">I", binary[offset:offset + 4])[0] != 1:
            return False
        offset += 4
        public_blob, offset = _ssh_string(binary, offset)
        namespace, offset = _ssh_string(binary, offset)
        reserved, offset = _ssh_string(binary, offset)
        hash_algorithm, offset = _ssh_string(binary, offset)
        signature_field, offset = _ssh_string(binary, offset)
        if offset != len(binary):
            return False
        if public_blob != _ssh_ed25519_blob(raw_public_key):
            return False
        if namespace != expected_namespace.encode("ascii") or reserved:
            return False
        if hash_algorithm not in (b"sha256", b"sha512"):
            return False
        signature_algorithm, sig_offset = _ssh_string(signature_field, 0)
        signature, sig_offset = _ssh_string(signature_field, sig_offset)
        if signature_algorithm != b"ssh-ed25519" or len(signature) != 64 or sig_offset != len(signature_field):
            return False
        digest = hashlib.sha256(message).digest() if hash_algorithm == b"sha256" else hashlib.sha512(message).digest()
        signed_data = (
            magic + _encode_ssh_string(namespace) + _encode_ssh_string(reserved)
            + _encode_ssh_string(hash_algorithm) + _encode_ssh_string(digest)
        )
        Ed25519PublicKey.from_public_bytes(raw_public_key).verify(signature, signed_data)
        return True
    except (ValueError, TypeError, struct.error, InvalidSignature):
        return False


def _iso_utc(value: Any) -> datetime:
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", value):
        _deny("MANDATE_TIME_INVALID")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise DelegationDenied("MANDATE_TIME_INVALID") from exc
    if parsed.tzinfo is None:
        _deny("MANDATE_TIME_INVALID")
    return parsed.astimezone(timezone.utc)


@dataclass(frozen=True)
class HostRuntimeIdentity:
    host_id: str
    runtime_identity_sha256: str


class RuntimeIdentityProvider(Protocol):
    def current_identity(self) -> HostRuntimeIdentity: ...


class IndependentRevocationWitness(Protocol):
    def status(self, delegation_id: str, mandate_sha256: str) -> str: ...


class OwnerKeyResolver(Protocol):
    def get_owner_public_key(self, issuer: str, kid: str) -> bytes | None: ...
    def is_owner_key_revoked(self, issuer: str, kid: str) -> bool: ...


class WorkerDelegationClient(Protocol):
    def status(self, delegation_id: str) -> Mapping[str, Any]: ...
    def claim(self, delegation_id: str, signed_payload: bytes, signature_b64url: str) -> Mapping[str, Any]: ...


class ExistingAgentZClaimSigner:
    """Read-only loader for the existing published AgentZ private key; never creates one."""

    def __init__(self, private_key: Ed25519PrivateKey):
        raw = private_key.public_key().public_bytes(
            serialization.Encoding.Raw, serialization.PublicFormat.Raw
        )
        pem = private_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        if did_key_from_pem(pem) != PUBLISHED_AGENTZ_DID_KEY:
            _deny("AGENTZ_SIGNER_IDENTITY_MISMATCH")
        self._private_key = private_key

    @classmethod
    def from_existing_key_dir(cls, key_dir: str | Path | None = None) -> "ExistingAgentZClaimSigner":
        root = key_dir or os.environ.get("AGENTZ_KEY_DIR")
        if not root:
            _deny("AGENTZ_SIGNER_UNAVAILABLE", "AGENTZ_KEY_DIR is not configured")
        key_path = Path(root) / "agentz.ed25519.pem"
        try:
            key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
        except Exception as exc:
            raise DelegationDenied("AGENTZ_SIGNER_UNAVAILABLE") from exc
        if not isinstance(key, Ed25519PrivateKey):
            _deny("AGENTZ_SIGNER_IDENTITY_MISMATCH", "existing key is not Ed25519")
        if datetime.now(timezone.utc) >= _iso_utc(AGENTZ_IDENTITY_VALID_UNTIL):
            _deny("AGENTZ_IDENTITY_EXPIRED")
        return cls(key)

    def sign(self, message: bytes) -> str:
        return base64.urlsafe_b64encode(self._private_key.sign(message)).rstrip(b"=").decode("ascii")


class HttpWorkerDelegationClient:
    """Unauthenticated HTTPS Worker client. No Supabase/service-role key is accepted."""

    def __init__(self, origin: str = WORKER_ORIGIN, *, timeout_seconds: float = 5.0):
        if origin != WORKER_ORIGIN:
            _deny("WORKER_ORIGIN_NOT_ALLOWED")
        if not 0.1 <= timeout_seconds <= 15:
            raise ValueError("timeout must be between 0.1 and 15 seconds")
        self._origin = origin.rstrip("/")
        self._timeout = timeout_seconds

    def _request(self, path: str, *, method: str = "GET", body: Mapping[str, Any] | None = None) -> Mapping[str, Any]:
        data = None if body is None else json.dumps(body, separators=(",", ":"), ensure_ascii=True).encode("ascii")
        headers = {
            "Accept": "application/json",
            "Cache-Control": "no-cache, no-store, max-age=0",
            "Pragma": "no-cache",
        }
        if data is not None:
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(self._origin + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=self._timeout) as response:
                raw = response.read(MAX_RESPONSE_BYTES + 1)
                if len(raw) > MAX_RESPONSE_BYTES:
                    _deny("WORKER_RESPONSE_TOO_LARGE")
                if response.status < 200 or response.status >= 300:
                    _deny("WORKER_DELEGATION_UNAVAILABLE", f"HTTP {response.status}")
        except urllib.error.HTTPError as exc:
            try:
                body = exc.read(4096).decode("utf-8", "replace")
                data = json.loads(body)
                code = data.get("error") if isinstance(data, dict) else None
            except Exception:
                code = None
            if code == "INDEPENDENT_REVOCATION_UNAVAILABLE":
                _deny("INDEPENDENT_REVOCATION_UNAVAILABLE")
            _deny("WORKER_DELEGATION_UNAVAILABLE", f"HTTP {exc.code}")
        except DelegationDenied:
            raise
        except (OSError, urllib.error.URLError, TimeoutError) as exc:
            raise DelegationDenied("WORKER_DELEGATION_UNAVAILABLE") from exc
        try:
            decoded = json.loads(raw.decode("utf-8"))
        except Exception as exc:
            raise DelegationDenied("WORKER_RESPONSE_INVALID") from exc
        if not isinstance(decoded, dict):
            _deny("WORKER_RESPONSE_INVALID")
        return decoded

    def status(self, delegation_id: str) -> Mapping[str, Any]:
        encoded = urllib.parse.quote(delegation_id, safe="")
        result = self._request(f"/api/agentz/delegations/{encoded}/status")
        if result.get("status") == "unavailable":
            _deny("WORKER_DELEGATION_UNAVAILABLE")
        return result

    def claim(self, delegation_id: str, signed_payload: bytes, signature_b64url: str) -> Mapping[str, Any]:
        encoded = urllib.parse.quote(delegation_id, safe="")
        result = self._request(
            f"/api/agentz/delegations/{encoded}/claim",
            method="POST",
            body={
                "signed_payload": signed_payload.decode("ascii"),
                "signature": signature_b64url,
            },
        )
        return result


@dataclass(frozen=True)
class HostAdmissionPermit:
    delegation_id: str
    mandate_sha256: str
    request_sha256: str
    workflow_id: str
    handler: str
    effect_id: str
    host_id: str
    runtime_identity_sha256: str
    issued_payload: Mapping[str, Any]
    signed_payload: bytes
    signature_ssh: str


class HostRuntimeEffectAuthorizer:
    """Preflight plus final-boundary authorization using one owner mandate."""

    def __init__(
        self,
        signed_payload: bytes,
        signature_ssh: str,
        *,
        owner_keys: OwnerKeyResolver,
        worker: WorkerDelegationClient,
        runtime_identity: RuntimeIdentityProvider,
        independent_witness: IndependentRevocationWitness | None,
        agentz_signer: ExistingAgentZClaimSigner,
        now: Callable[[], float] | None = None,
    ):
        self._signed_payload = signed_payload
        self._signature_ssh = signature_ssh
        self._owner_keys = owner_keys
        self._worker = worker
        self._runtime = runtime_identity
        self._witness = independent_witness
        self._signer = agentz_signer
        self._now = now or (lambda: datetime.now(timezone.utc).timestamp())
        self._permit: HostAdmissionPermit | None = None

    def _load_and_verify_mandate(
        self,
        workflow_id: str | None = None,
        handler: str | None = None,
    ) -> tuple[dict[str, Any], str, HostRuntimeIdentity]:
        payload = _parse_signed_payload(self._signed_payload)
        if set(payload) != MANDATE_FIELDS:
            _deny("MANDATE_SCHEMA_MISMATCH")
        if (
            payload.get("schema") != MANDATE_SCHEMA
            or payload.get("event_type") != "owner_delegation.issued"
            or payload.get("owner_principal") != OWNER_PRINCIPAL
            or payload.get("owner_key_id") != OWNER_KEY_ID
            or payload.get("owner_key_fingerprint") != OWNER_FINGERPRINT
        ):
            _deny("OWNER_IDENTITY_MISMATCH")
        if payload.get("delegate_did") != DELEGATE_DID:
            _deny("DELEGATE_IDENTITY_MISMATCH")
        for name in ("delegation_id", "workflow_id", "handler", "host_id"):
            value = payload.get(name)
            if (
                not isinstance(value, str)
                or not value
                or len(value) > 200
                or not re.fullmatch(r"[A-Za-z0-9._:-]+", value)
            ):
                _deny("MANDATE_IDENTITY_INVALID", name)
        if not re.fullmatch(r"[A-Za-z0-9._:-]{8,128}", str(payload["delegation_id"])):
            _deny("MANDATE_IDENTITY_INVALID", "delegation_id")
        if payload.get("scope") != SCOPE or payload.get("audience") != AUDIENCE:
            _deny("MANDATE_SCOPE_INVALID")
        if (
            payload.get("effect_id") != EFFECT_ID
            or payload.get("allowed_actions") != ALLOWED_ACTIONS
            or payload.get("prohibited_actions") != PROHIBITED_ACTIONS
            or type(payload.get("spend_limit_usd")) is not int
            or payload.get("spend_limit_usd") != 0
            or payload.get("redelegation_allowed") is not False
        ):
            _deny("MANDATE_PERMISSIONS_INVALID")
        if not re.fullmatch(r"[0-9a-f]{64}", str(payload.get("request_sha256", ""))):
            _deny("MANDATE_REQUEST_DIGEST_INVALID")
        if not re.fullmatch(r"[0-9a-f]{64}", str(payload.get("runtime_identity_sha256", ""))):
            _deny("MANDATE_RUNTIME_DIGEST_INVALID")
        expected_ref = f"{WORKER_ORIGIN}/api/agentz/delegations/{urllib.parse.quote(payload['delegation_id'], safe='')}/status"
        if payload.get("revocation_reference") != expected_ref:
            _deny("MANDATE_REVOCATION_REFERENCE_INVALID")

        now = self._now()
        issued = _iso_utc(payload.get("issued_at"))
        expires = _iso_utc(payload.get("expires_at"))
        issued_seconds = issued.timestamp()
        if issued_seconds > now + MAX_CLOCK_SKEW_SECONDS or now - issued_seconds > MAX_MANDATE_AGE_SECONDS:
            _deny("MANDATE_STALE")
        if expires.timestamp() <= now or expires.timestamp() <= issued_seconds:
            _deny("MANDATE_EXPIRED")
        if expires.timestamp() - issued_seconds > MAX_TTL_SECONDS:
            _deny("MANDATE_TTL_TOO_LONG")
        if workflow_id is not None and payload["workflow_id"] != workflow_id:
            _deny("SCOPE_MISMATCH", "workflow_id")
        if handler is not None and payload["handler"] != handler:
            _deny("SCOPE_MISMATCH", "handler")

        key = self._owner_keys.get_owner_public_key(OWNER_PRINCIPAL, OWNER_KEY_ID)
        if key is None or len(key) != 32:
            _deny("UNTRUSTED_OWNER_KEY")
        if self._owner_keys.is_owner_key_revoked(OWNER_PRINCIPAL, OWNER_KEY_ID):
            _deny("OWNER_KEY_REVOKED")
        if not verify_openssh_signature(self._signed_payload, self._signature_ssh, key):
            _deny("OWNER_SIGNATURE_INVALID")

        identity = self._runtime.current_identity()
        if not isinstance(identity, HostRuntimeIdentity):
            _deny("RUNTIME_IDENTITY_UNAVAILABLE")
        if (
            identity.host_id != payload["host_id"]
            or identity.runtime_identity_sha256 != payload["runtime_identity_sha256"]
        ):
            _deny("RUNTIME_IDENTITY_MISMATCH")
        if self._witness is None:
            _deny("INDEPENDENT_REVOCATION_UNAVAILABLE")
        try:
            witness_status = self._witness.status(
                str(payload["delegation_id"]),
                hashlib.sha256(self._signed_payload).hexdigest(),
            )
        except Exception as exc:
            raise DelegationDenied("INDEPENDENT_REVOCATION_UNAVAILABLE") from exc
        if witness_status == "revoked":
            _deny("INDEPENDENT_REVOCATION_REPORTED")
        if witness_status != "active":
            _deny("INDEPENDENT_REVOCATION_UNKNOWN")

        mandate_digest = hashlib.sha256(self._signed_payload).hexdigest()
        status = self._worker.status(str(payload["delegation_id"]))
        if status.get("status") == "revoked":
            _deny("GRANT_REVOKED")
        if status.get("status") == "expired":
            _deny("GRANT_EXPIRED")
        if status.get("status") != "active":
            _deny("REVOCATION_STATUS_UNKNOWN")
        for field in (
            "mandate_sha256", "delegate_did", "workflow_id", "handler",
            "effect_id", "request_sha256", "host_id", "runtime_identity_sha256",
        ):
            if status.get(field) != (mandate_digest if field == "mandate_sha256" else payload[field]):
                _deny("REGISTRY_MANDATE_MISMATCH", field)
        return payload, mandate_digest, identity

    def preflight(self, workflow: Any) -> None:
        payload, digest, identity = self._load_and_verify_mandate(
            str(getattr(workflow, "id", "")),
            str(getattr(workflow, "handler", "")),
        )
        self._permit = HostAdmissionPermit(
            delegation_id=str(payload["delegation_id"]),
            mandate_sha256=digest,
            request_sha256=str(payload["request_sha256"]),
            workflow_id=str(payload["workflow_id"]),
            handler=str(payload["handler"]),
            effect_id=str(payload["effect_id"]),
            host_id=identity.host_id,
            runtime_identity_sha256=identity.runtime_identity_sha256,
            issued_payload=payload,
            signed_payload=self._signed_payload,
            signature_ssh=self._signature_ssh,
        )

    def __call__(self, request: EffectRequest) -> None:
        permit = self._permit
        if permit is None:
            _deny("DELEGATION_NOT_ADMITTED")
        if (
            request.workflow_id != permit.workflow_id
            or request.handler != permit.handler
            or request.effect_id != permit.effect_id
            or request.request_sha256 != permit.request_sha256
        ):
            _deny("SCOPE_MISMATCH", "final effect differs from the owner mandate")
        payload, digest, identity = self._load_and_verify_mandate(
            request.workflow_id, request.handler
        )
        if digest != permit.mandate_sha256:
            _deny("GRANT_CHANGED")
        claim_payload = {
            "schema": "authichain.agentz.effect-claim/1",
            "delegation_id": permit.delegation_id,
            "mandate_sha256": digest,
            "delegate_did": DELEGATE_DID,
            "workflow_id": request.workflow_id,
            "handler": request.handler,
            "effect_id": request.effect_id,
            "request_sha256": request.request_sha256,
            "host_id": identity.host_id,
            "runtime_identity_sha256": identity.runtime_identity_sha256,
            "issued_at": datetime.fromtimestamp(self._now(), timezone.utc)
                .replace(microsecond=0).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
            "nonce": secrets.token_urlsafe(32),
        }
        claim_bytes = _canonical_json(claim_payload)
        signature = self._signer.sign(claim_bytes)
        result = self._worker.claim(permit.delegation_id, claim_bytes, signature)
        if result.get("status") != "claimed":
            _deny("EFFECT_CLAIM_DENIED", str(result.get("error") or result.get("status")))
