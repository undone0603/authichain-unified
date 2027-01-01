"""Third-party mock executor: executes strictly on valid allowed decisions."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
from datetime import datetime, timezone
from typing import Any

# Pure-stdlib RFC 8032 Ed25519 verify only (zero cross-adapter or agentz imports)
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
    return (((y * zi) % _B_P) | ((((x * zi) % _B_P) & 1) << 255)).to_bytes(32, "little")


def _ed_decode(b: bytes) -> tuple[int, int, int, int] | None:
    if len(b) != 32:
        return None
    yi = int.from_bytes(b, "little")
    sign = yi >> 255
    y = yi & ((1 << 255) - 1)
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


def _ed_verify(pub: bytes, msg: bytes, sig: bytes) -> bool:
    if len(pub) != 32 or len(sig) != 64:
        return False
    ap, rp = _ed_decode(pub), _ed_decode(sig[:32])
    if ap is None or rp is None:
        return False
    s = int.from_bytes(sig[32:], "little")
    if s >= _B_Q:
        return False
    k = int.from_bytes(hashlib.sha512(sig[:32] + pub + msg).digest(), "little") % _B_Q
    return _ed_encode(_ed_mul(s, _B)) == _ed_encode(_ed_add(rp, _ed_mul(k, ap)))


def _canonical_bytes(obj: dict[str, Any]) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _parse_ts(raw: str) -> datetime:
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    return datetime.fromisoformat(raw).astimezone(timezone.utc)


def execute_if_authorized(
    decision_obj: dict[str, Any],
    trusted_issuer_keys: dict[str, tuple[str, bytes]],
    *,
    executor_id: str = "third-party-mock-01",
    now: datetime | None = None,
) -> dict[str, Any]:
    """Execute bounded mock work ONLY if decision is allowed, unexpired, and signature verifies."""
    ts = now or datetime.now(timezone.utc)
    if decision_obj.get("decision") != "allow":
        return {"executed": False, "status": "refused", "reason": "decision_not_allowed"}
    sig_env = decision_obj.get("signature", {})
    kid = sig_env.get("kid")
    if kid not in trusted_issuer_keys:
        return {"executed": False, "status": "refused", "reason": "unknown_key"}
    alg, key_bytes = trusted_issuer_keys[kid]
    if sig_env.get("alg") != alg:
        return {"executed": False, "status": "refused", "reason": "algorithm_mismatch"}
    body = {k: v for k, v in decision_obj.items() if k != "signature"}
    pad = "=" * ((4 - len(sig_env.get("sig_b64url", "")) % 4) % 4)
    sig = base64.urlsafe_b64decode(sig_env.get("sig_b64url", "") + pad)
    msg = _canonical_bytes(body)
    valid = (
        _ed_verify(key_bytes, msg, sig)
        if alg == "Ed25519"
        else hmac.compare_digest(hmac.new(key_bytes, msg, hashlib.sha256).digest(), sig)
    )
    if not valid:
        return {"executed": False, "status": "refused", "reason": "invalid_signature"}
    if _parse_ts(decision_obj["expires_at"]) < ts:
        return {"executed": False, "status": "refused", "reason": "decision_expired"}
    output = {
        "executor_id": executor_id,
        "action": decision_obj["action"],
        "resource": decision_obj["resource"],
        "decision_id": decision_obj["decision_id"],
        "result": "mock_completed",
    }
    return {
        "executed": True,
        "status": "completed",
        "output": output,
        "output_sha256": hashlib.sha256(_canonical_bytes(output)).hexdigest(),
    }
