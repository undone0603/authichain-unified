"""Independent pure-stdlib verifier for interop/v1 (zero adapter/agentz imports)."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SCHEMAS_DIR = Path(__file__).resolve().parents[1] / "schemas"
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")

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


def _sha256_hex(obj: dict[str, Any]) -> str:
    return hashlib.sha256(_canonical_bytes(obj)).hexdigest()


def load_schemas() -> dict[str, dict[str, Any]]:
    return {
        name: json.loads((SCHEMAS_DIR / f"{name}.schema.json").read_text(encoding="utf-8"))
        for name in (
            "authorization-request",
            "authorization-decision",
            "execution-receipt",
            "verification-result",
        )
    }


def _check_required_and_additional(obj: dict[str, Any], schema: dict[str, Any]) -> list[str]:
    errs: list[str] = []
    if not isinstance(obj, dict):
        return ["schema_invalid"]
    required = schema.get("required", [])
    props = schema.get("properties", {})
    if any(k not in obj for k in required):
        errs.append("missing_field")
    if schema.get("additionalProperties") is False and any(k not in props for k in obj):
        errs.append("schema_invalid")
    for k, rule in props.items():
        if k in obj and rule.get("pattern") == "^[0-9a-f]{64}$":
            if not isinstance(obj[k], str) or not _SHA256_RE.match(obj[k]):
                errs.append("schema_invalid")
    return errs


def _verify_sig(
    obj: dict[str, Any],
    trusted_keys: dict[str, tuple[str, bytes]],
    revoked_kids: set[str],
) -> list[str]:
    sig_env = obj.get("signature")
    if not isinstance(sig_env, dict):
        return ["schema_invalid"]
    alg = sig_env.get("alg")
    kid = sig_env.get("kid")
    if alg not in {"Ed25519", "HS256"}:
        return ["unknown_algorithm"]
    if kid in revoked_kids:
        return ["revoked_key"]
    if kid not in trusted_keys:
        return ["unknown_key"]
    expected_alg, key_bytes = trusted_keys[kid]
    if alg != expected_alg:
        return ["unknown_algorithm"]
    body = {k: v for k, v in obj.items() if k != "signature"}
    pad = "=" * ((4 - len(sig_env.get("sig_b64url", "")) % 4) % 4)
    try:
        sig = base64.urlsafe_b64decode(sig_env.get("sig_b64url", "") + pad)
    except Exception:
        return ["invalid_signature"]
    msg = _canonical_bytes(body)
    ok = (
        _ed_verify(key_bytes, msg, sig)
        if alg == "Ed25519"
        else hmac.compare_digest(hmac.new(key_bytes, msg, hashlib.sha256).digest(), sig)
    )
    return [] if ok else ["invalid_signature"]


def verify_bundle(
    request_obj: dict[str, Any],
    decision_obj: dict[str, Any],
    receipt_obj: dict[str, Any],
    trusted_keys: dict[str, tuple[str, bytes]],
    *,
    revoked_kids: set[str] | None = None,
    verifier_id: str = "independent-stdlib-verifier-v1",
    independent_execution: bool = False,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Independently verify request + decision + receipt using only schemas and stdlib."""
    ts = now or datetime.now(timezone.utc)
    revoked = revoked_kids or set()
    schemas = load_schemas()
    errors: list[str] = []
    errors.extend(_check_required_and_additional(request_obj, schemas["authorization-request"]))
    errors.extend(_check_required_and_additional(decision_obj, schemas["authorization-decision"]))
    errors.extend(_check_required_and_additional(receipt_obj, schemas["execution-receipt"]))
    errors.extend(_verify_sig(request_obj, trusted_keys, revoked))
    errors.extend(_verify_sig(decision_obj, trusted_keys, revoked))
    errors.extend(_verify_sig(receipt_obj, trusted_keys, revoked))
    if decision_obj.get("decision") != "allow":
        errors.append("decision_not_allowed")
    if decision_obj.get("request_sha256") != _sha256_hex(request_obj):
        errors.append("digest_mismatch")
    if receipt_obj.get("request_sha256") != _sha256_hex(request_obj):
        errors.append("digest_mismatch")
    if receipt_obj.get("decision_sha256") != _sha256_hex(decision_obj):
        errors.append("digest_mismatch")
    deduped = list(dict.fromkeys(errors))
    return {
        "schema_version": "interop/v1",
        "verified": len(deduped) == 0,
        "status": "PASS" if not deduped else "FAIL",
        "errors": deduped,
        "checked_at": ts.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "verifier_id": verifier_id,
        "independent_verification": bool(independent_execution and not deduped),
        "receipt_sha256": _sha256_hex(receipt_obj),
    }
