"""AgentZ adapter: signs requests, validates decisions, emits receipts, fails closed."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

# Pure-stdlib RFC 8032 Ed25519 (self-contained; zero cross-adapter imports)
_B_P = 2**255 - 19
_B_Q = 2**252 + 27742317777372353535851937790883648493
_B_D = (-121665 * pow(121666, _B_P - 2, _B_P)) % _B_P
_B_I = pow(2, (_B_P - 1) // 4, _B_P)


def _xrecover(y: int) -> int:
    xx = (y * y - 1) * pow(_B_D * y * y + 1, _B_P - 2, _B_P) % _B_P
    x = pow(xx, (_B_P + 3) // 8, _B_P)
    if (x * x - xx) % _B_P != 0:
        x = (x * _B_I) % _B_P
    if x % 2 != 0:
        x = _B_P - x
    return x


_BY = (4 * pow(5, _B_P - 2, _B_P)) % _B_P
_BX = _xrecover(_BY)
_B = (_BX % _B_P, _BY % _B_P, 1, (_BX * _BY) % _B_P)


def _ed_add(p1: tuple[int, int, int, int], p2: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    x1, y1, z1, t1 = p1
    x2, y2, z2, t2 = p2
    a = ((y1 - x1) * (y2 - x2)) % _B_P
    b = ((y1 + x1) * (y2 + x2)) % _B_P
    c = (2 * _B_D * t1 * t2) % _B_P
    d = (2 * z1 * z2) % _B_P
    e = (b - a) % _B_P
    f = (d - c) % _B_P
    g = (d + c) % _B_P
    h = (b + a) % _B_P
    return ((e * f) % _B_P, (g * h) % _B_P, (f * g) % _B_P, (e * h) % _B_P)


def _ed_mul(s: int, pt: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    r = (0, 1, 1, 0)
    while s > 0:
        if s & 1:
            r = _ed_add(r, pt)
        pt = _ed_add(pt, pt)
        s >>= 1
    return r


def _ed_encode(pt: tuple[int, int, int, int]) -> bytes:
    x, y, z, _ = pt
    zi = pow(z, _B_P - 2, _B_P)
    x = (x * zi) % _B_P
    y = (y * zi) % _B_P
    return (y | ((x & 1) << 255)).to_bytes(32, "little")


def _ed_decode(b: bytes) -> tuple[int, int, int, int] | None:
    if len(b) != 32:
        return None
    y_int = int.from_bytes(b, "little")
    sign = y_int >> 255
    y = y_int & ((1 << 255) - 1)
    if y >= _B_P:
        return None
    x = _xrecover(y)
    if x == 0 and sign:
        return None
    if (x & 1) != sign:
        x = _B_P - x
    if (-x * x + y * y - 1 - _B_D * x * x * y * y) % _B_P != 0:
        return None
    return (x, y, 1, (x * y) % _B_P)


def _ed_expand_seed(seed: bytes) -> tuple[int, bytes]:
    h = hashlib.sha512(seed).digest()
    a = int.from_bytes(h[:32], "little")
    a &= (1 << 254) - 8
    a |= 1 << 254
    return a, h[32:]


def ed25519_pubkey_from_seed(seed: bytes) -> bytes:
    a, _ = _ed_expand_seed(seed)
    return _ed_encode(_ed_mul(a, _B))


def ed25519_sign(seed: bytes, msg: bytes) -> bytes:
    a, prefix = _ed_expand_seed(seed)
    pub = _ed_encode(_ed_mul(a, _B))
    r = int.from_bytes(hashlib.sha512(prefix + msg).digest(), "little") % _B_Q
    rb = _ed_encode(_ed_mul(r, _B))
    k = int.from_bytes(hashlib.sha512(rb + pub + msg).digest(), "little") % _B_Q
    s = (r + k * a) % _B_Q
    return rb + s.to_bytes(32, "little")


def ed25519_verify(pub: bytes, msg: bytes, sig: bytes) -> bool:
    if len(pub) != 32 or len(sig) != 64:
        return False
    a_pt = _ed_decode(pub)
    r_pt = _ed_decode(sig[:32])
    if a_pt is None or r_pt is None:
        return False
    s = int.from_bytes(sig[32:], "little")
    if s >= _B_Q:
        return False
    k = int.from_bytes(hashlib.sha512(sig[:32] + pub + msg).digest(), "little") % _B_Q
    lhs = _ed_mul(s, _B)
    rhs = _ed_add(r_pt, _ed_mul(k, a_pt))
    return _ed_encode(lhs) == _ed_encode(rhs)


def _b64u_enc(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def _b64u_dec(s: str) -> bytes:
    pad = "=" * ((4 - len(s) % 4) % 4)
    return base64.urlsafe_b64decode(s + pad)


def canonical_bytes(obj: dict[str, Any]) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":")).encode("utf-8")


def sha256_hex(obj: dict[str, Any]) -> str:
    return hashlib.sha256(canonical_bytes(obj)).hexdigest()


def _sign_envelope(body: dict[str, Any], alg: str, kid: str, secret: bytes) -> dict[str, str]:
    msg = canonical_bytes(body)
    if alg == "Ed25519":
        sig = ed25519_sign(secret, msg)
    elif alg == "HS256":
        sig = hmac.new(secret, msg, hashlib.sha256).digest()
    else:
        raise ValueError(f"Unsupported signing algorithm: {alg}")
    return {"alg": alg, "kid": kid, "sig_b64url": _b64u_enc(sig)}


def _verify_envelope(body: dict[str, Any], sig_env: dict[str, str], keys: dict[str, tuple[str, bytes]]) -> bool:
    alg = sig_env.get("alg")
    kid = sig_env.get("kid")
    sig_b64 = sig_env.get("sig_b64url", "")
    if kid not in keys:
        return False
    expected_alg, key_bytes = keys[kid]
    if alg != expected_alg:
        return False
    try:
        sig = _b64u_dec(sig_b64)
    except Exception:
        return False
    msg = canonical_bytes(body)
    if alg == "Ed25519":
        return ed25519_verify(key_bytes, msg, sig)
    if alg == "HS256":
        expected = hmac.new(key_bytes, msg, hashlib.sha256).digest()
        return hmac.compare_digest(expected, sig)
    return False


class AgentZInteropAdapter:
    """Signs AgentZ authorization requests and degrades fail-closed when unreachable."""

    def __init__(self, agent_id: str, kid: str, alg: str, private_key: bytes, trusted_issuer_keys: dict[str, tuple[str, bytes]]):
        self.agent_id = agent_id
        self.kid = kid
        self.alg = alg
        self.private_key = private_key
        self.trusted_issuer_keys = trusted_issuer_keys
        self.local_queue: list[dict[str, Any]] = []

    def build_authorization_request(
        self,
        *,
        request_id: str,
        correlation_id: str,
        action: str,
        resource: str,
        scope: list[str],
        params: dict[str, Any],
        nonce: str,
        ttl_seconds: int = 300,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        ts = now or datetime.now(timezone.utc)
        body = {
            "schema_version": "interop/v1",
            "request_id": request_id,
            "correlation_id": correlation_id,
            "agent_id": self.agent_id,
            "action": action,
            "resource": resource,
            "scope": scope,
            "nonce": nonce,
            "params_sha256": sha256_hex(params),
            "requested_at": ts.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "expires_at": (ts + timedelta(seconds=ttl_seconds)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
        return {**body, "signature": _sign_envelope(body, self.alg, self.kid, self.private_key)}

    def request_authorization(
        self,
        request_obj: dict[str, Any],
        transport: Callable[[dict[str, Any]], dict[str, Any]],
    ) -> dict[str, Any]:
        """Call trust provider fail-closed; queue locally on connection/503/timeout failures."""
        try:
            response = transport(request_obj)
        except (ConnectionRefusedError, TimeoutError, OSError) as exc:
            entry = {
                "status": "unresolved",
                "queued": True,
                "reason": type(exc).__name__,
                "request_id": request_obj["request_id"],
                "request_sha256": sha256_hex(request_obj),
            }
            self.local_queue.append(entry)
            return entry

        if response.get("http_status") == 503:
            entry = {
                "status": "unresolved",
                "queued": True,
                "reason": "HTTP_503",
                "request_id": request_obj["request_id"],
                "request_sha256": sha256_hex(request_obj),
            }
            self.local_queue.append(entry)
            return entry

        return response

    def validate_decision(self, decision_obj: dict[str, Any], request_obj: dict[str, Any]) -> bool:
        body = {k: v for k, v in decision_obj.items() if k != "signature"}
        sig_env = decision_obj.get("signature", {})
        if not _verify_envelope(body, sig_env, self.trusted_issuer_keys):
            return False
        if decision_obj.get("request_sha256") != sha256_hex(request_obj):
            return False
        if decision_obj.get("nonce") != request_obj.get("nonce"):
            return False
        return decision_obj.get("decision") == "allow"

    def emit_execution_receipt(
        self,
        *,
        receipt_id: str,
        request_obj: dict[str, Any],
        decision_obj: dict[str, Any],
        executor_id: str,
        status: str,
        output: dict[str, Any],
        now: datetime | None = None,
    ) -> dict[str, Any]:
        ts = now or datetime.now(timezone.utc)
        body = {
            "schema_version": "interop/v1",
            "receipt_id": receipt_id,
            "request_id": request_obj["request_id"],
            "decision_id": decision_obj["decision_id"],
            "correlation_id": request_obj["correlation_id"],
            "agent_id": self.agent_id,
            "executor_id": executor_id,
            "action": request_obj["action"],
            "resource": request_obj["resource"],
            "status": status,
            "nonce": request_obj["nonce"],
            "request_sha256": sha256_hex(request_obj),
            "decision_sha256": sha256_hex(decision_obj),
            "output_sha256": sha256_hex(output),
            "executed_at": ts.strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
        return {**body, "signature": _sign_envelope(body, self.alg, self.kid, self.private_key)}
