#!/usr/bin/env python3
"""Independent A2A v1.0 §8.4 Ed25519 Agent Card signature verifier.

Fetches the card and its JWKS as served HTTP response bytes, hashes those exact
bytes, performs an independent Protobuf presence/default projection + RFC 8785
JCS serialization, and verifies the flattened JWS using Python cryptography.

Normal mode requires HTTPS and rejects redirects. HTTP is permitted only for
loopback test servers when --allow-local-http is explicitly supplied.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import math
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

try:
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
except ImportError as exc:  # pragma: no cover - dependency error is user-facing
    raise SystemExit("Missing dependency: install the Python 'cryptography' package") from exc

EXPECTED_KID = "Kye8EB2ZDSjHwvWc847QKVvHpr9PHbKxjev585kNc0w"
MAX_RESPONSE_BYTES = 1_048_576


class VerificationError(Exception):
    pass


def _b64url_decode(value: str) -> bytes:
    if not isinstance(value, str) or not value:
        raise VerificationError("base64url value is missing")
    if any(ch not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_" for ch in value):
        raise VerificationError("base64url value contains invalid characters")
    return base64.urlsafe_b64decode(value + "=" * ((4 - len(value) % 4) % 4))


def _b64url_encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _reject_duplicate_pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise VerificationError("duplicate JSON object key: " + key)
        result[key] = value
    return result


def _load_json(raw: bytes, label: str) -> Any:
    try:
        return json.loads(
            raw.decode("utf-8"),
            object_pairs_hook=_reject_duplicate_pairs,
            parse_int=float,
            parse_float=float,
        )
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        raise VerificationError(label + " is not unambiguous UTF-8 JSON: " + str(exc)) from None


def _number_to_ecmascript(value: float) -> str:
    if not math.isfinite(value):
        raise VerificationError("JCS does not permit non-finite numbers")
    if value == 0:
        return "0"  # RFC 8785 normalizes negative zero.
    negative = value < 0
    raw = repr(abs(value)).lower()
    if "e" in raw:
        mantissa, exponent_text = raw.split("e", 1)
        exponent = int(exponent_text)
    else:
        mantissa, exponent = raw, 0
    if "." in mantissa:
        before, after = mantissa.split(".", 1)
        decimal_position = len(before) + exponent
        digits = before + after
    else:
        decimal_position = len(mantissa) + exponent
        digits = mantissa
    leading_zero_count = len(digits) - len(digits.lstrip("0"))
    digits = digits.lstrip("0") or "0"
    decimal_position -= leading_zero_count
    while len(digits) > decimal_position and digits.endswith("0"):
        digits = digits[:-1]

    # Python and ECMAScript both use shortest-roundtrip binary64 conversion.
    # Transform notation to ECMAScript's decimal/scientific thresholds.
    scientific_exponent = decimal_position - 1
    if -6 <= scientific_exponent < 21:
        if decimal_position <= 0:
            rendered = "0." + ("0" * (-decimal_position)) + digits
        elif decimal_position >= len(digits):
            rendered = digits + ("0" * (decimal_position - len(digits)))
        else:
            rendered = digits[:decimal_position] + "." + digits[decimal_position:]
    else:
        tail = digits[1:]
        rendered = digits[0] + (("." + tail) if tail else "")
        rendered += "e" + ("+" if scientific_exponent >= 0 else "") + str(scientific_exponent)
    return ("-" if negative else "") + rendered


def _quote_string(value: str) -> str:
    try:
        value.encode("utf-8", errors="strict")
    except UnicodeEncodeError:
        raise VerificationError("JCS input contains an unpaired Unicode surrogate") from None
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def jcs(value: Any) -> str:
    """RFC 8785 canonical JSON, including UTF-16 property ordering."""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, str):
        return _quote_string(value)
    if isinstance(value, (int, float)):
        return _number_to_ecmascript(float(value))
    if isinstance(value, list):
        return "[" + ",".join(jcs(item) for item in value) + "]"
    if isinstance(value, dict):
        keys = list(value.keys())
        if not all(isinstance(key, str) for key in keys):
            raise VerificationError("JCS object keys must be strings")
        keys.sort(key=lambda key: key.encode("utf-16-be", errors="strict"))
        return "{" + ",".join(_quote_string(key) + ":" + jcs(value[key]) for key in keys) + "}"
    raise VerificationError("JCS input contains a non-JSON value")


def _require_string(obj: dict[str, Any], field: str, label: str) -> None:
    if field not in obj or not isinstance(obj[field], str):
        raise VerificationError(label + " required field missing or invalid: " + field)


def _omit_empty_repeated(obj: dict[str, Any], field: str) -> None:
    if isinstance(obj.get(field), list) and len(obj[field]) == 0:
        obj.pop(field, None)


def _normalize_security_requirements(value: Any) -> Any:
    if not isinstance(value, list):
        return value
    normalized = []
    for index, item in enumerate(value):
        if not isinstance(item, dict):
            raise VerificationError("SecurityRequirement is invalid at index " + str(index))
        requirement = dict(item)
        schemes = requirement.get("schemes")
        if isinstance(schemes, dict):
            normalized_schemes = {}
            for name, raw_list in schemes.items():
                if isinstance(raw_list, dict):
                    string_list = dict(raw_list)
                    _omit_empty_repeated(string_list, "list")
                    normalized_schemes[name] = string_list
                else:
                    normalized_schemes[name] = raw_list
            if normalized_schemes:
                requirement["schemes"] = normalized_schemes
            else:
                requirement.pop("schemes", None)
        normalized.append(requirement)
    return normalized


def normalize_agent_card(card: dict[str, Any]) -> dict[str, Any]:
    """Independent Protobuf field-presence/default projection for A2A AgentCard."""
    result = dict(card)
    result.pop("signatures", None)

    for field in ("name", "description", "version"):
        _require_string(result, field, "AgentCard")
    for field in ("supportedInterfaces", "defaultInputModes", "defaultOutputModes", "skills"):
        if field not in result or not isinstance(result[field], list):
            raise VerificationError("AgentCard required repeated field missing or invalid: " + field)
    if not isinstance(result.get("capabilities"), dict):
        raise VerificationError("AgentCard required field missing or invalid: capabilities")

    interfaces = []
    for index, item in enumerate(result["supportedInterfaces"]):
        if not isinstance(item, dict):
            raise VerificationError("AgentInterface is invalid at index " + str(index))
        value = dict(item)
        for field in ("url", "protocolBinding", "protocolVersion"):
            _require_string(value, field, "AgentInterface")
        if value.get("tenant") == "":
            value.pop("tenant", None)
        interfaces.append(value)
    result["supportedInterfaces"] = interfaces

    capabilities = dict(result["capabilities"])
    _omit_empty_repeated(capabilities, "extensions")
    if isinstance(capabilities.get("extensions"), list):
        extensions = []
        for index, item in enumerate(capabilities["extensions"]):
            if not isinstance(item, dict):
                raise VerificationError("AgentExtension is invalid at index " + str(index))
            value = dict(item)
            if value.get("uri") == "":
                value.pop("uri", None)
            if value.get("description") == "":
                value.pop("description", None)
            if value.get("required") is False:
                value.pop("required", None)
            extensions.append(value)
        capabilities["extensions"] = extensions
    # streaming, pushNotifications, extendedAgentCard are optional bools:
    # retain explicit false values because their presence is meaningful.
    result["capabilities"] = capabilities

    normalized_skills = []
    for index, item in enumerate(result["skills"]):
        if not isinstance(item, dict):
            raise VerificationError("AgentSkill is invalid at index " + str(index))
        value = dict(item)
        for field in ("id", "name", "description"):
            _require_string(value, field, "AgentSkill")
        if "tags" not in value or not isinstance(value["tags"], list):
            raise VerificationError("AgentSkill required repeated field missing or invalid: tags")
        for field in ("examples", "inputModes", "outputModes", "securityRequirements"):
            _omit_empty_repeated(value, field)
        if isinstance(value.get("securityRequirements"), list):
            value["securityRequirements"] = _normalize_security_requirements(value["securityRequirements"])
        normalized_skills.append(value)
    result["skills"] = normalized_skills

    _omit_empty_repeated(result, "securityRequirements")
    if isinstance(result.get("securityRequirements"), list):
        result["securityRequirements"] = _normalize_security_requirements(result["securityRequirements"])
    if isinstance(result.get("securitySchemes"), dict) and not result["securitySchemes"]:
        result.pop("securitySchemes", None)

    provider = result.get("provider")
    if provider is not None:
        if not isinstance(provider, dict):
            raise VerificationError("AgentProvider must be a JSON object")
        provider = dict(provider)
        _require_string(provider, "url", "AgentProvider")
        _require_string(provider, "organization", "AgentProvider")
        result["provider"] = provider
    return result


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_served_bytes(url: str, *, allow_local_http: bool) -> tuple[bytes, dict[str, str]]:
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https":
        loopback = parsed.hostname in ("127.0.0.1", "::1", "localhost")
        if not (allow_local_http and parsed.scheme == "http" and loopback):
            raise VerificationError("only HTTPS is allowed (loopback HTTP requires --allow-local-http)")
    if not parsed.hostname or parsed.username or parsed.password or parsed.fragment:
        raise VerificationError("invalid fetch URL")
    opener = urllib.request.build_opener(_NoRedirect)
    request = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "AuthiChain-A2A-Card-Verifier/1.0"})
    try:
        with opener.open(request, timeout=15) as response:
            if response.status != 200:
                raise VerificationError("expected HTTP 200, received " + str(response.status))
            raw = response.read(MAX_RESPONSE_BYTES + 1)
            if len(raw) > MAX_RESPONSE_BYTES:
                raise VerificationError("served JSON exceeds the 1 MiB verifier cap")
            headers = {key.lower(): value for key, value in response.headers.items()}
            return raw, headers
    except urllib.error.HTTPError as exc:
        if 300 <= exc.code < 400:
            raise VerificationError("redirect refused; fetch the canonical HTTPS URL directly") from None
        raise VerificationError("HTTP fetch failed: " + str(exc.code)) from None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise VerificationError("HTTP fetch failed: " + type(exc).__name__) from None


def jwk_thumbprint(jwk: dict[str, Any]) -> str:
    required = {"crv": jwk.get("crv"), "kty": jwk.get("kty"), "x": jwk.get("x")}
    canonical = json.dumps(required, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return _b64url_encode(hashlib.sha256(canonical).digest())


def verify(card_bytes: bytes, jwks_bytes: bytes, *, expected_kid: str, jwks_url: str) -> dict[str, Any]:
    card = _load_json(card_bytes, "Agent Card")
    jwks = _load_json(jwks_bytes, "JWKS")
    if not isinstance(card, dict):
        raise VerificationError("Agent Card root must be an object")
    if not isinstance(jwks, dict) or not isinstance(jwks.get("keys"), list):
        raise VerificationError("JWKS must contain a keys array")

    signature_entries = card.get("signatures")
    if not isinstance(signature_entries, list) or not signature_entries:
        raise VerificationError("Agent Card has no signatures array")
    selected: dict[str, Any] | None = None
    protected: dict[str, Any] | None = None
    for entry in signature_entries:
        if not isinstance(entry, dict):
            continue
        try:
            header = _load_json(_b64url_decode(entry.get("protected", "")), "JWS protected header")
        except VerificationError:
            continue
        if isinstance(header, dict) and header.get("kid") == expected_kid:
            selected = entry
            protected = header
            break
    if selected is None or protected is None:
        raise VerificationError("no Agent Card signature matches expected kid")

    if protected.get("alg") != "EdDSA":
        raise VerificationError("protected header alg must be EdDSA")
    if protected.get("typ") != "JOSE":
        raise VerificationError("protected header typ must be JOSE")
    if protected.get("kid") != expected_kid:
        raise VerificationError("protected header kid mismatch")
    if protected.get("jku") != jwks_url:
        raise VerificationError("protected header jku does not exactly match the JWKS URL")

    matches = [key for key in jwks["keys"] if isinstance(key, dict) and key.get("kid") == expected_kid]
    if len(matches) != 1:
        raise VerificationError("expected exactly one matching JWK")
    jwk = matches[0]
    if jwk.get("kty") != "OKP" or jwk.get("crv") != "Ed25519" or jwk.get("alg") != "EdDSA" or jwk.get("use") != "sig":
        raise VerificationError("JWK is not an EdDSA Ed25519 signing key")
    if "d" in jwk:
        raise VerificationError("JWKS exposed private key material")
    if jwk_thumbprint(jwk) != expected_kid:
        raise VerificationError("JWK kid is not its RFC 7638 thumbprint")

    public_bytes = _b64url_decode(jwk.get("x", ""))
    if len(public_bytes) != 32:
        raise VerificationError("Ed25519 JWK x must decode to exactly 32 bytes")
    signature = _b64url_decode(selected.get("signature", ""))
    if len(signature) != 64:
        raise VerificationError("Ed25519 signature must be 64 bytes")

    normalized = normalize_agent_card(card)
    payload = _b64url_encode(jcs(normalized).encode("utf-8"))
    signing_input = (selected["protected"] + "." + payload).encode("ascii")
    try:
        Ed25519PublicKey.from_public_bytes(public_bytes).verify(signature, signing_input)
    except Exception:
        raise VerificationError("Ed25519 JWS verification failed") from None

    return {
        "ok": True,
        "protocol": "A2A v1.0 §8.4",
        "algorithm": "EdDSA",
        "kid": expected_kid,
        "jku": jwks_url,
        "card_bytes": len(card_bytes),
        "card_sha256": hashlib.sha256(card_bytes).hexdigest(),
        "jwks_bytes": len(jwks_bytes),
        "jwks_sha256": hashlib.sha256(jwks_bytes).hexdigest(),
        "signature_verified": True,
        "private_material_published": False,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--card-url", required=True)
    parser.add_argument("--jwks-url", required=True)
    parser.add_argument("--expected-kid", default=EXPECTED_KID)
    parser.add_argument("--allow-local-http", action="store_true")
    args = parser.parse_args()
    try:
        card_bytes, card_headers = fetch_served_bytes(args.card_url, allow_local_http=args.allow_local_http)
        jwks_bytes, jwks_headers = fetch_served_bytes(args.jwks_url, allow_local_http=args.allow_local_http)
        report = verify(card_bytes, jwks_bytes, expected_kid=args.expected_kid, jwks_url=args.jwks_url)
        report["card_content_type"] = card_headers.get("content-type")
        report["jwks_content_type"] = jwks_headers.get("content-type")
        print(json.dumps(report, indent=2, sort_keys=True))
        return 0
    except VerificationError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, indent=2), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
