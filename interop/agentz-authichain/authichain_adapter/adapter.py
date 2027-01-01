"""AuthiChain adapter: policy evaluation & offline evidence ingestion (zero network)."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
from datetime import datetime, timedelta, timezone
from typing import Any

# Pure-stdlib RFC 8032 Ed25519 (self-contained; zero cross-adapter or agentz imports)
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
    return _ed_encode(_ed_mul(s, _B)) == _ed_encode(_ed_add(r_pt, _ed_mul(k, a_pt)))


def _b64u_enc(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def _b64u_dec(s: str) -> bytes:
    pad = "=" * ((4 - len(s) % 4) % 4)
    return base64.urlsafe_b64decode(s + pad)


def canonical_bytes(obj: dict[str, Any]) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":")).encode("utf-8")


def sha256_hex(obj: dict[str, Any]) -> str:
    return hashlib.sha256(canonical_bytes(obj)).hexdigest()


def _parse_ts(raw: str) -> datetime:
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    return datetime.fromisoformat(raw).astimezone(timezone.utc)


class AuthiChainEvidenceAdapter:
    """Issues signed authorization decisions and ingests/verifies receipts offline."""

    def __init__(
        self,
        *,
        issuer_id: str,
        kid: str,
        alg: str,
        private_key: bytes,
        trusted_keys: dict[str, tuple[str, bytes]],
        revoked_kids: set[str] | None = None,
        allowed_scopes: set[str] | None = None,
        max_clock_skew_seconds: int = 300,
    ):
        self.issuer_id = issuer_id
        self.kid = kid
        self.alg = alg
        self.private_key = private_key
        self.trusted_keys = trusted_keys
        self.revoked_kids = revoked_kids or set()
        self.allowed_scopes = allowed_scopes or {"read:evidence"}
        self.max_clock_skew_seconds = max_clock_skew_seconds
        self.seen_nonces: set[str] = set()

    def _sign(self, body: dict[str, Any]) -> dict[str, str]:
        msg = canonical_bytes(body)
        if self.alg == "Ed25519":
            sig = ed25519_sign(self.private_key, msg)
        elif self.alg == "HS256":
            sig = hmac.new(self.private_key, msg, hashlib.sha256).digest()
        else:
            raise ValueError(f"Unsupported alg: {self.alg}")
        return {"alg": self.alg, "kid": self.kid, "sig_b64url": _b64u_enc(sig)}

    def _verify_sig(self, obj: dict[str, Any]) -> list[str]:
        sig_env = obj.get("signature")
        if not isinstance(sig_env, dict):
            return ["schema_invalid"]
        alg = sig_env.get("alg")
        kid = sig_env.get("kid")
        if alg not in {"Ed25519", "HS256"}:
            return ["unknown_algorithm"]
        if kid in self.revoked_kids:
            return ["revoked_key"]
        if kid not in self.trusted_keys:
            return ["unknown_key"]
        expected_alg, key_bytes = self.trusted_keys[kid]
        if alg != expected_alg:
            return ["unknown_algorithm"]
        body = {k: v for k, v in obj.items() if k != "signature"}
        try:
            sig = _b64u_dec(sig_env["sig_b64url"])
        except Exception:
            return ["invalid_signature"]
        msg = canonical_bytes(body)
        if alg == "Ed25519":
            ok = ed25519_verify(key_bytes, msg, sig)
        else:
            ok = hmac.compare_digest(hmac.new(key_bytes, msg, hashlib.sha256).digest(), sig)
        return [] if ok else ["invalid_signature"]

    def evaluate_request(
        self,
        request_obj: dict[str, Any],
        *,
        decision_id: str,
        ttl_seconds: int = 300,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        ts = now or datetime.now(timezone.utc)
        errors = self._verify_sig(request_obj)
        nonce = str(request_obj.get("nonce", ""))
        if nonce in self.seen_nonces:
            errors.append("replay_detected")
        requested_scope = set(request_obj.get("scope", []))
        if not requested_scope or not requested_scope.issubset(self.allowed_scopes):
            errors.append("scope_denied")
        decision = "allow" if not errors else "deny"
        if decision == "allow":
            self.seen_nonces.add(nonce)
        body = {
            "schema_version": "interop/v1",
            "decision_id": decision_id,
            "request_id": request_obj["request_id"],
            "correlation_id": request_obj["correlation_id"],
            "issuer_id": self.issuer_id,
            "agent_id": request_obj["agent_id"],
            "action": request_obj["action"],
            "resource": request_obj["resource"],
            "decision": decision,
            "reasons": errors,
            "nonce": nonce,
            "request_sha256": sha256_hex(request_obj),
            "decided_at": ts.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "expires_at": (ts + timedelta(seconds=ttl_seconds)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
        return {**body, "signature": self._sign(body)}

    def verify_receipt_offline(
        self,
        receipt_obj: dict[str, Any],
        request_obj: dict[str, Any],
        decision_obj: dict[str, Any],
        *,
        now: datetime | None = None,
        max_age_seconds: int = 600,
    ) -> dict[str, Any]:
        """Verify an execution receipt completely offline (zero network access)."""
        ts = now or datetime.now(timezone.utc)
        errors: list[str] = []
        errors.extend(self._verify_sig(receipt_obj))
        errors.extend(self._verify_sig(decision_obj))
        if decision_obj.get("decision") != "allow":
            errors.append("decision_not_allowed")
        if receipt_obj.get("request_sha256") != sha256_hex(request_obj):
            errors.append("digest_mismatch")
        if receipt_obj.get("decision_sha256") != sha256_hex(decision_obj):
            errors.append("digest_mismatch")
        try:
            exec_at = _parse_ts(str(receipt_obj["executed_at"]))
            age = (ts - exec_at).total_seconds()
            if age > max_age_seconds:
                errors.append("stale_timestamp")
            if age < -self.max_clock_skew_seconds:
                errors.append("future_timestamp")
        except Exception:
            errors.append("schema_invalid")
        deduped = list(dict.fromkeys(errors))
        return {
            "schema_version": "interop/v1",
            "verified": len(deduped) == 0,
            "status": "PASS" if not deduped else "FAIL",
            "errors": deduped,
            "checked_at": ts.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "verifier_id": self.issuer_id,
            "independent_verification": False,
            "receipt_sha256": sha256_hex(receipt_obj),
        }
