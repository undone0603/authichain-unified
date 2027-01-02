#!/usr/bin/env python3
"""
AuthiChain Sealed Sticky v2 Generator implementation (authichain.sealed_sticky.v2)
Generates eye-pleasing, mobile-safe left-rail verification cards with:
  - Canonical sort_keys JSON & live SHA-256 digest
  - Deterministic 3x5 symmetric Unicode mini-randomart visual fingerprint
  - Honest forward/flipped leetspeak SquintHint scanner (zero fabricated hashes)
  - Optional detached Ed25519 signature (or pending JWKS signer slot)
  - Ready-to-send plain-text, A2A v1.0 SendMessage, and MCP metadata formats
"""

from __future__ import annotations

import argparse
import base64
import datetime
import hashlib
import json
import re
import sys
import uuid
from typing import Any, Dict, List, Optional, Tuple
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

JWKS_URL = "https://authichain.com/.well-known/jwks.json"
DEFAULT_ISSUER = "Zachary Kietzman, Founder & Principal, AuthiChain & AgentZ"

# Compact dictionary of high-signal 4-letter English/Latin words reachable via hex + leetspeak (013578 -> oiestb)
SQUINT_WORDS = {
    "fide": "FIDE (Latin for trust)",
    "bets": "BETS",
    "safe": "SAFE",
    "seed": "SEED",
    "code": "CODE",
    "beef": "BEEF",
    "feed": "FEED",
    "deed": "DEED",
    "cafe": "CAFE",
    "face": "FACE",
    "base": "BASE",
    "case": "CASE",
    "best": "BEST",
    "test": "TEST",
    "fast": "FAST",
    "cast": "CAST",
    "east": "EAST",
    "beat": "BEAT",
    "seat": "SEAT",
    "feat": "FEAT",
    "dice": "DICE",
    "side": "SIDE",
    "tide": "TIDE",
    "bide": "BIDE",
    "fade": "FADE",
    "cede": "CEDE",
    "boss": "BOSS",
    "data": "DATA",
    "date": "DATE",
    "edit": "EDIT",
    "fact": "FACT",
    "fest": "FEST",
    "fiat": "FIAT",
    "site": "SITE",
    "cite": "CITE",
    "does": "DOES",
    "toes": "TOES",
    "soft": "SOFT",
    "stat": "STAT",
    "beta": "BETA",
    "bias": "BIAS",
    "cost": "COST",
    "coat": "COAT",
    "boat": "BOAT",
    "boot": "BOOT",
    "bite": "BITE",
    "bits": "BITS",
    "fits": "FITS",
    "sits": "SITS",
    "ties": "TIES",
    "dies": "DIES",
    "fees": "FEES",
    "sees": "SEES",
    "bees": "BEES",
    "aces": "ACES",
    "iced": "ICED",
    "aced": "ACED",
    "bade": "BADE",
    "abed": "ABED",
    "dead": "DEAD",
    "deaf": "DEAF",
    "diet": "DIET",
    "dose": "DOSE",
    "ease": "EASE",
    "eats": "EATS",
    "oats": "OATS",
    "odds": "ODDS",
    "said": "SAID",
    "sate": "SATE",
    "sect": "SECT",
    "sets": "SETS",
    "sift": "SIFT",
    "sobs": "SOBS",
    "soda": "SODA",
    "sofa": "SOFA",
    "soot": "SOOT",
    "stab": "STAB",
    "tabs": "TABS",
    "tact": "TACT",
    "teas": "TEAS",
    "toad": "TOAD",
    "tote": "TOTE",
}

LEET_FWD = str.maketrans("013578", "oiestb")
FLIP_MAP = str.maketrans("0135689bd", "01E5986qp")
MAX_JWKS_BYTES = 1_000_000
_DNS_NAME = re.compile(
    r"(?=.{1,253}\Z)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}\Z"
)


def validate_target(target: str) -> str:
    if not _DNS_NAME.fullmatch(target):
        raise ValueError("target must be a DNS hostname")
    return target.lower()


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def probe_live_jwks(timeout_seconds: float = 8.0) -> Dict[str, Any]:
    """Fetch only the fixed public JWKS endpoint; redirects and oversized bodies fail closed."""
    request = Request(
        JWKS_URL,
        headers={
            "Accept": "application/json",
            "User-Agent": "AuthiChain-Sealed-Sticky/2",
        },
    )
    opener = build_opener(_NoRedirect)
    try:
        with opener.open(request, timeout=timeout_seconds) as response:
            status = response.status
            final_url = response.geturl()
            body = response.read(MAX_JWKS_BYTES + 1)
            content_type = response.headers.get("Content-Type", "")
    except HTTPError as exc:
        return {"status": f"HTTP {exc.code}", "valid_jwks": False}
    except (URLError, TimeoutError, OSError) as exc:
        return {"status": f"unreachable:{type(exc).__name__}", "valid_jwks": False}

    if status != 200:
        return {"status": f"HTTP {status}", "valid_jwks": False}
    if len(body) > MAX_JWKS_BYTES:
        return {"status": "HTTP 200 oversized JWKS", "valid_jwks": False}
    if not final_url.startswith("https://authichain.com/"):
        return {"status": "HTTP 200 unexpected origin", "valid_jwks": False}
    if "application/json" not in content_type.lower():
        return {"status": "HTTP 200 invalid content type", "valid_jwks": False}

    try:
        document = json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return {"status": "HTTP 200 invalid JSON", "valid_jwks": False}
    keys = document.get("keys") if isinstance(document, dict) else None
    valid = (
        isinstance(keys, list)
        and len(keys) > 0
        and all(
            isinstance(key, dict)
            and isinstance(key.get("kty"), str)
            and isinstance(key.get("kid"), str)
            for key in keys
        )
    )
    return {
        "status": "HTTP 200" if valid else "HTTP 200 invalid JWKS",
        "valid_jwks": valid,
        "key_count": len(keys) if isinstance(keys, list) else 0,
    }


def canonical_json(obj: Dict[str, Any]) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def mini_randomart(sha256_hex: str) -> List[str]:
    """Deterministic 3x5 symmetric Unicode visual fingerprint from first 9 bits of SHA-256."""
    bits = bin(int(sha256_hex[:6], 16))[2:].zfill(24)
    rows: List[str] = []
    idx = 0
    for _ in range(3):
        left = ["█" if bits[idx + j] == "1" else "░" for j in range(2)]
        mid = "▓" if bits[idx + 2] == "1" else "·"
        rows.append("".join(left + [mid] + left[::-1]))
        idx += 3
    return rows


def find_squinthint(sha256_hex: str) -> str:
    """Scan real SHA-256 hex for genuine accidental leetspeak words (never forced)."""
    fwd = sha256_hex.lower().translate(LEET_FWD)
    matches: List[Tuple[int, str, str, str]] = []
    for word, label in SQUINT_WORDS.items():
        pos = fwd.find(word)
        if pos != -1:
            raw_slice = sha256_hex[pos : pos + len(word)]
            matches.append((pos, raw_slice, word, label))
    if matches:
        matches.sort(key=lambda m: (0 if m[2] in ("fide", "bets", "safe", "code", "base", "seed") else 1, m[0]))
        _, raw_slice, _, label = matches[0]
        return f'"{raw_slice}" -> {label} (pure SHA-256 coincidence)'

    # Check 180-degree flipped reading for a quick 4-char calculator fragment
    flipped = sha256_hex[::-1].translate(FLIP_MAP)
    for frag, label in [("530B", "BOES"), ("E1F", "FIE"), ("508", "BOS")]:
        if frag in flipped:
            return f'flipped "{frag}" -> {label} (pure SHA-256 coincidence)'

    return "pure cryptographic static (no accidental words rolled—100% real entropy)"


def sign_ed25519_if_available(canonical: str, key_pem_path: Optional[str]) -> Dict[str, Any]:
    if not key_pem_path:
        return {
            "alg": "Ed25519",
            "status": "detached_slot_ready",
            "jwks": JWKS_URL,
            "sig_b64u": None,
        }
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    with open(key_pem_path, "rb") as fh:
        key = serialization.load_pem_private_key(fh.read(), password=None)
    if not isinstance(key, Ed25519PrivateKey):
        raise ValueError("Provided key is not an Ed25519 private key")
    sig = key.sign(canonical.encode("utf-8"))
    sig_b64u = base64.urlsafe_b64encode(sig).rstrip(b"=").decode("ascii")
    return {
        "alg": "Ed25519",
        "status": "signed",
        "jwks": JWKS_URL,
        "sig_b64u": sig_b64u,
    }


def build_sticky(
    target: str,
    checks: Dict[str, str],
    offer_floor_usd: int = 250,
    key_pem_path: Optional[str] = None,
    observed_at: Optional[str] = None,
) -> Dict[str, Any]:
    target = validate_target(target)
    if key_pem_path and observed_at is None:
        raise ValueError("signed artifacts require an explicit observed_at timestamp")
    ts = observed_at or datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    if key_pem_path:
        try:
            parsed_timestamp = datetime.datetime.fromisoformat(ts.replace("Z", "+00:00"))
        except ValueError as exc:
            raise ValueError("observed_at must be an ISO-8601 timestamp") from exc
        if parsed_timestamp.tzinfo is None:
            raise ValueError("signed observed_at timestamp must include a timezone")
    payload = {
        "type": "authichain.sealed_sticky.v2",
        "issuer": DEFAULT_ISSUER,
        "jwks": JWKS_URL,
        "target": target,
        "observed_at": ts,
        "checks": checks,
        "offer_floor_usd": offer_floor_usd,
        "requested_discount_bps": 0,
    }
    canon = canonical_json(payload)
    digest = hashlib.sha256(canon.encode("utf-8")).hexdigest()
    art = mini_randomart(digest)
    squint = find_squinthint(digest)
    sig_info = sign_ed25519_if_available(canon, key_pem_path)

    def is_two_hundred(status: str) -> bool:
        return bool(re.fullmatch(r"HTTP\s+2\d\d", status.strip(), re.I))

    live_items = [
        f"{k.replace('/.well-known/', '')} ({v.replace('HTTP ', '')})"
        for k, v in checks.items()
        if is_two_hundred(v)
    ]
    miss_items = [
        f"{k.replace('/.well-known/', '')} ({v.replace('HTTP ', '')})"
        for k, v in checks.items()
        if not is_two_hundred(v)
    ]

    chunks = [digest[i : i + 8] for i in range(0, 64, 8)]
    row1 = "·".join(chunks[:4])
    row2 = "·".join(chunks[4:])

    sig_line = (
        f"Ed25519:{sig_info['sig_b64u'][:20]}..."
        if sig_info.get("sig_b64u")
        else "Ed25519 detached slot; ML-DSA-87 not verified"
    )

    card_lines = [
        "📌 SEALED STICKY · AuthiChain v2 🔐",
        f"┃ 🎯 Target   · {target}        {art[0]}",
        f"┃ 🕒 Observed · {ts}   {art[1]}",
        f"┃ ✅ Live     · {' · '.join(live_items) or 'none'}   {art[2]}",
        f"┃ 🚨 Catch    · {' · '.join(miss_items) or 'none'}",
        f"┃ 🧬 SHA-256  · {row1}",
        f"┃               {row2}",
        f"┃ 👀 Squint   · {squint}",
        f"┃ 🔏 Sig      · {sig_line}",
        f"┃ 🔑 JWKS     · {JWKS_URL}",
    ]
    text_card = "\n".join(card_lines)

    msg_id = (
        f"authichain-sticky-{digest[:10]}"
        if sig_info["status"] == "signed"
        else f"authichain-sticky-{uuid.uuid4().hex[:10]}"
    )
    a2a_v1 = {
        "jsonrpc": "2.0",
        "id": msg_id,
        "method": "SendMessage",
        "params": {
            "message": {
                "role": "ROLE_USER",
                "messageId": msg_id,
                "parts": [
                    {"text": text_card},
                    {
                        "data": {
                            "sticky": payload,
                            "sha256": digest,
                            "visual_fingerprint": art,
                            "squint_hint": squint,
                            "signature": sig_info,
                        },
                        "mediaType": "application/json",
                    },
                ],
            }
        },
    }

    result = {
        "payload": payload,
        "canonical_json": canon,
        "sha256": digest,
        "visual_fingerprint": art,
        "squint_hint": squint,
        "signature": sig_info,
        "text_card": text_card,
        "a2a_v1_payload": a2a_v1,
    }
    if sig_info["status"] == "signed":
        result["artifact_metadata"] = {
            "file_name": f"authichain-sticky-{digest[:16]}.json",
            "media_type": "application/json",
            "created_at": ts,
            "payload_sha256": digest,
        }
    return result


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Generate AuthiChain Sealed Sticky v2")
    parser.add_argument("--target", required=True, help="Target hostname (e.g. energy.halowerk.com)")
    parser.add_argument("--key-pem", default=None, help="Optional Ed25519 private key PEM path")
    parser.add_argument(
        "--observed-at",
        default=None,
        help="Explicit ISO-8601 timestamp (required with --key-pem for deterministic signatures)",
    )
    parser.add_argument("--json-out", action="store_true", help="Emit full JSON bundle instead of text card")
    args = parser.parse_args()

    if args.key_pem and not args.observed_at:
        parser.error("--observed-at is required with --key-pem for deterministic signatures")

    probe = probe_live_jwks()
    checks = {JWKS_URL: probe["status"]}

    result = build_sticky(
        args.target,
        checks,
        key_pem_path=args.key_pem,
        observed_at=args.observed_at,
    )
    if args.json_out:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        print(result["text_card"])
        print("\nCanonical JSON:", result["canonical_json"])


if __name__ == "__main__":
    main()