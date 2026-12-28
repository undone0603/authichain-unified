#!/usr/bin/env python3
"""Standalone zero-dependency buyer verification CLI for AuthiChain & Signal receipts.

Pure Python 3 stdlib only — zero repository imports, zero third-party packages.
Verifies Ed25519 JWS/JWKS, did:key multicodec Ed25519 headers, and GiftProof
SHA-256 hash-chain audit bundles independently.

Notice: Self-execution reports independent_verification=false. Run on a host
outside AuthiChain's infrastructure for independent third-party verification.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import sys
import urllib.error
import urllib.request
from typing import Any

# Pure-stdlib RFC 8032 Ed25519
_P = 2**255 - 19
_Q = 2**252 + 27742317777372353535851937790883648493
_D = (-121665 * pow(121666, _P - 2, _P)) % _P
_I = pow(2, (_P - 1) // 4, _P)
_B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def _xrecover(y: int) -> int:
    xx = (y * y - 1) * pow(_D * y * y + 1, _P - 2, _P) % _P
    x = pow(xx, (_P + 3) // 8, _P)
    if (x * x - xx) % _P != 0:
        x = (x * _I) % _P
    if x % 2 != 0:
        x = _P - x
    return x


_BY = (4 * pow(5, _P - 2, _P)) % _P
_BX = _xrecover(_BY)
_B = (_BX % _P, _BY % _P, 1, (_BX * _BY) % _P)


def _ed_add(p1: tuple[int, int, int, int], p2: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    x1, y1, z1, t1 = p1
    x2, y2, z2, t2 = p2
    a = ((y1 - x1) * (y2 - x2)) % _P
    b = ((y1 + x1) * (y2 + x2)) % _P
    c = (2 * _D * t1 * t2) % _P
    d = (2 * z1 * z2) % _P
    e = (b - a) % _P
    f = (d - c) % _P
    g = (d + c) % _P
    h = (b + a) % _P
    return ((e * f) % _P, (g * h) % _P, (f * g) % _P, (e * h) % _P)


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
    zi = pow(z, _P - 2, _P)
    return (((y * zi) % _P) | ((((x * zi) % _P) & 1) << 255)).to_bytes(32, "little")


def _ed_decode(b: bytes) -> tuple[int, int, int, int] | None:
    if len(b) != 32:
        return None
    yi = int.from_bytes(b, "little")
    sign = yi >> 255
    y = yi & ((1 << 255) - 1)
    if y >= _P:
        return None
    x = _xrecover(y)
    if x == 0 and sign:
        return None
    if (x & 1) != sign:
        x = _P - x
    if (-x * x + y * y - 1 - _D * x * x * y * y) % _P != 0:
        return None
    return (x, y, 1, (x * y) % _P)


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
    r = int.from_bytes(hashlib.sha512(prefix + msg).digest(), "little") % _Q
    rb = _ed_encode(_ed_mul(r, _B))
    k = int.from_bytes(hashlib.sha512(rb + pub + msg).digest(), "little") % _Q
    s = (r + k * a) % _Q
    return rb + s.to_bytes(32, "little")


def ed25519_verify(pub: bytes, msg: bytes, sig: bytes) -> bool:
    if len(pub) != 32 or len(sig) != 64:
        return False
    ap, rp = _ed_decode(pub), _ed_decode(sig[:32])
    if ap is None or rp is None:
        return False
    s = int.from_bytes(sig[32:], "little")
    if s >= _Q:
        return False
    k = int.from_bytes(hashlib.sha512(sig[:32] + pub + msg).digest(), "little") % _Q
    return _ed_encode(_ed_mul(s, _B)) == _ed_encode(_ed_add(rp, _ed_mul(k, ap)))


def b64u_enc(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def b64u_dec(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * ((4 - len(s) % 4) % 4))


def b58btc_decode(s: str) -> bytes:
    num = 0
    for ch in s:
        idx = _B58_ALPHABET.find(ch)
        if idx < 0:
            raise ValueError(f"Invalid base58 character: {ch}")
        num = num * 58 + idx
    raw = num.to_bytes((num.bit_length() + 7) // 8, "big") if num else b""
    pad = len(s) - len(s.lstrip("1"))
    return b"\x00" * pad + raw


def decode_did_key_ed25519(did: str) -> bytes:
    """Decode did:key:z6Mk... into raw 32-byte Ed25519 public key."""
    if not did.startswith("did:key:z"):
        raise ValueError("Not a multibase base58btc did:key")
    raw = b58btc_decode(did[len("did:key:z") :])
    if len(raw) != 34 or raw[:2] != b"\xed\x01":
        raise ValueError("Not an Ed25519 multicodec (0xed01) did:key")
    return raw[2:]


def load_jwks_ed25519_keys(jwks: dict[str, Any]) -> dict[str, bytes]:
    keys: dict[str, bytes] = {}
    for entry in jwks.get("keys", []):
        if entry.get("kty") == "OKP" and entry.get("crv") == "Ed25519" and entry.get("kid") and entry.get("x"):
            pub = b64u_dec(entry["x"])
            if len(pub) == 32:
                keys[str(entry["kid"])] = pub
    return keys


def verify_jws_compact(jws: str, jwks: dict[str, Any]) -> dict[str, Any]:
    parts = jws.split(".")
    if len(parts) != 3:
        return {"valid": False, "error": "invalid_jws_format"}
    header_b64, payload_b64, sig_b64 = parts
    try:
        header = json.loads(b64u_dec(header_b64).decode("utf-8"))
        sig = b64u_dec(sig_b64)
    except Exception:
        return {"valid": False, "error": "invalid_jws_encoding"}
    if header.get("alg") != "EdDSA":
        return {"valid": False, "error": "unsupported_alg"}
    kid = header.get("kid")
    keys = load_jwks_ed25519_keys(jwks)
    if kid not in keys:
        return {"valid": False, "error": "unknown_kid", "kid": kid}
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    ok = ed25519_verify(keys[kid], signing_input, sig)
    if not ok:
        return {"valid": False, "error": "invalid_signature", "kid": kid}
    payload = json.loads(b64u_dec(payload_b64).decode("utf-8"))
    return {"valid": True, "kid": kid, "payload": payload}


def _canonical_json(obj: Any) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"))


def verify_giftproof_chain(events: list[dict[str, Any]]) -> dict[str, Any]:
    reasons: list[str] = []
    if not events:
        return {"valid": False, "event_count": 0, "chain_head_hash": None, "reasons": ["empty_event_chain"]}
    prev_hash = "0" * 64
    for idx, ev in enumerate(events, start=1):
        if ev.get("sequence") != idx:
            reasons.append(f"bad_sequence_at_{idx}")
        if ev.get("previous_hash") != prev_hash:
            reasons.append(f"broken_previous_hash_at_{idx}")
        core = {k: v for k, v in ev.items() if k != "event_hash"}
        expected = hashlib.sha256(_canonical_json(core).encode("utf-8")).hexdigest()
        actual = ev.get("event_hash")
        if actual != expected:
            reasons.append(f"event_hash_mismatch_at_{idx}")
        prev_hash = str(actual or "")
    return {
        "valid": len(reasons) == 0,
        "event_count": len(events),
        "chain_head_hash": prev_hash,
        "reasons": reasons,
    }


def _fetch_json(url: str, timeout: int = 15) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": "AuthiChain-BuyerVerifier/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def run_offline_demo() -> dict[str, Any]:
    seed = b"B" * 32
    pub = ed25519_pubkey_from_seed(seed)
    kid = "demo-ed25519-01"
    jwks = {"keys": [{"kty": "OKP", "crv": "Ed25519", "kid": kid, "alg": "EdDSA", "use": "sig", "x": b64u_enc(pub)}]}
    header_b64 = b64u_enc(json.dumps({"alg": "EdDSA", "typ": "JWT", "kid": kid}, separators=(",", ":")).encode())
    payload_b64 = b64u_enc(json.dumps({"demo": True, "charged": False, "note": "offline fixture"}, separators=(",", ":")).encode())
    sig_b64 = b64u_enc(ed25519_sign(seed, f"{header_b64}.{payload_b64}".encode("ascii")))
    jws_ok = f"{header_b64}.{payload_b64}.{sig_b64}"
    tampered_payload = b64u_enc(json.dumps({"demo": False, "charged": True}, separators=(",", ":")).encode())
    jws_tampered = f"{header_b64}.{tampered_payload}.{sig_b64}"

    core = {
        "sequence": 1,
        "event_type": "work_accepted",
        "actor_role": "buyer",
        "actor_id": "buyer-demo",
        "amount_minor": None,
        "evidence": {"work_ref": "demo-01"},
        "occurred_at": "2026-12-28T03:00:00Z",
        "previous_hash": "0" * 64,
    }
    ev_hash = hashlib.sha256(_canonical_json(core).encode("utf-8")).hexdigest()
    ev_ok = {**core, "event_hash": ev_hash}
    ev_bad = {**core, "actor_id": "attacker", "event_hash": ev_hash}

    checks = {
        "jws_valid": verify_jws_compact(jws_ok, jwks)["valid"],
        "jws_tamper_rejected": not verify_jws_compact(jws_tampered, jwks)["valid"],
        "jws_wrong_kid_rejected": not verify_jws_compact(jws_ok, {"keys": []})["valid"],
        "chain_valid": verify_giftproof_chain([ev_ok])["valid"],
        "chain_tamper_rejected": not verify_giftproof_chain([ev_bad])["valid"],
    }
    return {
        "mode": "offline_demo",
        "execution_mode": "self_executed_standalone_check",
        "independent_verification": False,
        "all_passed": all(checks.values()),
        "checks": checks,
    }


def run_live_checks(bundle_url: str | None = None) -> dict[str, Any]:
    checks: dict[str, Any] = {}
    all_ok = True

    auth_jwks = _fetch_json("https://authichain.com/.well-known/jwks.json")
    auth_keys = load_jwks_ed25519_keys(auth_jwks)
    ok_auth_jwks = len(auth_keys) >= 1
    checks["authichain_jwks"] = {"ok": ok_auth_jwks, "ed25519_kids": sorted(auth_keys.keys())}
    all_ok = all_ok and ok_auth_jwks

    sig_jwks = _fetch_json("https://signal.authichain.com/.well-known/jwks.json")
    sig_keys = load_jwks_ed25519_keys(sig_jwks)
    track = _fetch_json("https://signal.authichain.com/track-record")
    signing = track.get("signing", {})
    sig_kid = signing.get("kid")
    ok_sig = bool(signing.get("signed") is True and sig_kid in sig_keys)
    checks["signal_jwks_and_track_record"] = {
        "ok": ok_sig,
        "signed": signing.get("signed"),
        "kid": sig_kid,
        "kid_in_jwks": sig_kid in sig_keys,
        "calls_total": track.get("calls", {}).get("total"),
    }
    all_ok = all_ok and ok_sig

    example_vc = _fetch_json("https://authichain.com/protocol/examples/polygon-anchor-1")
    issuer_did = str(example_vc.get("issuer", ""))
    try:
        did_pub = decode_did_key_ed25519(issuer_did)
        ok_vc = len(did_pub) == 32 and bool(example_vc.get("proof", {}).get("proofValue"))
    except Exception as exc:
        did_pub = b""
        ok_vc = False
        checks["polygon_anchor_error"] = str(exc)
    checks["polygon_anchor_1_vc"] = {
        "ok": ok_vc,
        "issuer": issuer_did,
        "ed25519_pubkey_len": len(did_pub),
        "proof_type": example_vc.get("proof", {}).get("type"),
    }
    all_ok = all_ok and ok_vc

    if bundle_url:
        bundle = _fetch_json(bundle_url)
        events = bundle.get("events", [])
        chain_res = verify_giftproof_chain(events)
        expected_head = bundle.get("chain_head_hash")
        head_match = chain_res["chain_head_hash"] == expected_head
        canon_payload = _canonical_json({"surface": bundle.get("surface", "giftproof"), "events": events})
        calc_sha = hashlib.sha256(canon_payload.encode("utf-8")).hexdigest()
        sha_match = calc_sha == bundle.get("payload_sha256")
        ok_bundle = bool(chain_res["valid"] and head_match and sha_match)
        checks["giftproof_audit_bundle"] = {
            "ok": ok_bundle,
            "bundle_id": bundle.get("bundle_id"),
            "storage": bundle.get("storage"),
            "event_count": chain_res["event_count"],
            "head_match": head_match,
            "payload_sha256_match": sha_match,
            "reasons": chain_res["reasons"],
        }
        all_ok = all_ok and ok_bundle

    return {
        "mode": "live",
        "execution_mode": "self_executed_standalone_check",
        "independent_verification": False,
        "note": "Run this single stdlib script outside AuthiChain's host for independent third-party verification. A valid signature proves integrity relative to a key, not real-world physical truth.",
        "all_passed": all_ok,
        "checks": checks,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Standalone zero-dependency AuthiChain buyer verifier")
    parser.add_argument("--offline-demo", action="store_true", help="Run self-contained offline Ed25519 + hash-chain demo")
    parser.add_argument("--live", action="store_true", help="Verify live authichain.com & signal.authichain.com public endpoints")
    parser.add_argument("--bundle-url", default=None, help="Optional persisted GiftProof D1 audit-bundle URL to verify")
    parser.add_argument("--json", action="store_true", help="Emit JSON output")
    args = parser.parse_args(argv)

    if args.offline_demo:
        result = run_offline_demo()
    elif args.live:
        result = run_live_checks(bundle_url=args.bundle_url)
    else:
        result = run_offline_demo()

    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print(f"mode={result['mode']} all_passed={result['all_passed']} independent_verification={result['independent_verification']}")
        for k, v in result["checks"].items():
            print(f"  - {k}: {v}")
    return 0 if result["all_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
