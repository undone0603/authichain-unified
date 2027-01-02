"""Guarded arbitrary external HTTPS POST with byte-preserving evidence capture.

"Arbitrary" here means caller-selected HTTPS URL, path, query, body and application
headers on an explicitly allowlisted public host. It is deliberately not an
unrestricted SSRF primitive: default-deny host allowlist, public-IP DNS validation,
DNS pinning, TLS hostname verification, strict header validation, one-request
confirmation, hard size/time limits, and no redirects are mandatory.

This records HTTP entity-body bytes, not TLS records or complete packet captures.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from agentz.integrations import a2a_client

CONFIRMATION_TOKEN = "POST_ONE_HTTPS_REQUEST"
DEFAULT_TIMEOUT_SECONDS = 10.0
MAX_REQUEST_BYTES = 131_072
MAX_RESPONSE_BYTES = 131_072
FORBIDDEN_HEADERS = {
    "host", "content-length", "transfer-encoding", "connection",
    "proxy-authorization", "proxy-connection", "upgrade", "te", "trailer",
}
SENSITIVE_HEADERS = {
    "authorization", "cookie", "set-cookie", "proxy-authorization",
    "x-api-key", "x-auth-token",
}

Resolver = Callable[[str], list[str]]
HttpTransport = Callable[
    [str, str, dict[str, str], bytes | None, float, str],
    tuple[int, dict[str, str], bytes],
]


class ExternalHTTPSPostError(Exception):
    """Stable error code for a blocked or failed outbound HTTPS POST."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _sha256(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _is_sensitive_header_name(name: str) -> bool:
    normalized = name.lower().replace("_", "-")
    return (
        normalized in SENSITIVE_HEADERS
        or normalized.startswith("x-api-")
        or any(marker in normalized for marker in (
            "authorization", "authentication", "cookie", "token", "api-key",
            "apikey", "secret", "signature", "credential", "password",
        ))
    )


def _validate_url(url: str) -> tuple[str, str, str]:
    if not isinstance(url, str) or not url or any(ch in url for ch in "\r\n\x00"):
        raise ExternalHTTPSPostError("invalid_url", "A valid absolute HTTPS URL is required")
    try:
        parsed = urlsplit(url)
        port = parsed.port
    except ValueError:
        raise ExternalHTTPSPostError("invalid_url", "URL syntax or port is invalid") from None
    if (
        parsed.scheme.lower() != "https"
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.fragment
        or port not in (None, 443)
    ):
        raise ExternalHTTPSPostError(
            "invalid_url",
            "URL must use HTTPS on port 443, without credentials or fragment",
        )
    host = parsed.hostname.lower().rstrip(".")
    if not host:
        raise ExternalHTTPSPostError("invalid_url", "URL hostname is empty")
    origin = "https://" + parsed.netloc
    target = parsed.path or "/"
    if parsed.query:
        target += "?" + parsed.query
    return host, origin, target





def _safe_url(url: str) -> str:
    parsed = urlsplit(url)
    sensitive = ("auth", "token", "key", "signature", "password", "secret", "credential")
    safe_query = [
        (name, "[REDACTED]" if any(term in name.lower() for term in sensitive) else value)
        for name, value in parse_qsl(parsed.query, keep_blank_values=True)
    ]
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urlencode(safe_query), ""))


def _validate_headers(headers: dict[str, str] | None) -> dict[str, str]:
    result = {
        "Accept": "*/*",
        "User-Agent": "AuthiChain-External-HTTPS-POST/1.0",
    }
    if headers is None:
        return result
    if not isinstance(headers, dict):
        raise ExternalHTTPSPostError("invalid_headers", "headers must be a JSON object")
    for name, value in headers.items():
        if not isinstance(name, str) or not isinstance(value, str):
            raise ExternalHTTPSPostError("invalid_headers", "Header names and values must be strings")
        if not re.fullmatch(r"[!#$%&'*+.^_`|~0-9A-Za-z-]+", name):
            raise ExternalHTTPSPostError("invalid_headers", "Header name is invalid")
        normalized = name.lower()
        if normalized in FORBIDDEN_HEADERS or normalized.startswith("proxy-"):
            raise ExternalHTTPSPostError("forbidden_header", f"Caller may not set {name}")
        if "\r" in value or "\n" in value or "\x00" in value:
            raise ExternalHTTPSPostError("invalid_headers", "Header values may not contain control characters")
        result[name] = value
    return result


def _safe_headers(headers: dict[str, str]) -> dict[str, str]:
    safe: dict[str, str] = {}
    for key, value in headers.items():
        normalized = key.lower()
        safe[key] = "[REDACTED]" if _is_sensitive_header_name(key) else value
    return safe


def post_https(
    url: str,
    body: bytes,
    *,
    headers: dict[str, str] | None = None,
    confirm_external_post: bool = False,
    confirmation: str = "",
    evidence_dir: Path,
    env: dict[str, str] | None = None,
    transport: HttpTransport | None = None,
    resolver: Resolver = a2a_client._resolve_public_host,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    """POST exact caller-supplied bytes to one allowlisted public HTTPS URL.

    This function is intentionally single-shot: no retries, redirects, cookie jar,
    session reuse, auth discovery, or implicit credential forwarding.
    """
    if confirm_external_post is not True or confirmation != CONFIRMATION_TOKEN:
        raise ExternalHTTPSPostError(
            "explicit_confirmation_required",
            "One outbound POST requires explicit confirmation POST_ONE_HTTPS_REQUEST",
        )
    if not isinstance(body, bytes):
        raise ExternalHTTPSPostError("invalid_body", "body must be bytes")
    if len(body) > MAX_REQUEST_BYTES:
        raise ExternalHTTPSPostError(
            "request_too_large",
            f"Request body exceeds {MAX_REQUEST_BYTES} bytes",
        )
    host, origin, _target = _validate_url(url)
    supplied = env if env is not None else os.environ
    raw_allow_hosts = supplied.get("EXTERNAL_HTTPS_POST_ALLOWED_HOSTS", "")
    allowed_hosts = {
        item.strip().lower().rstrip(".")
        for item in raw_allow_hosts.split(",")
        if item.strip()
    }
    if host not in allowed_hosts:
        raise ExternalHTTPSPostError(
            "host_not_allowlisted",
            f"Host {host} is not in EXTERNAL_HTTPS_POST_ALLOWED_HOSTS",
        )
    allow_hosts = ",".join(sorted(allowed_hosts))
    request_headers = _validate_headers(headers)
    try:
        _parsed_origin, pinned_ip = a2a_client._validate_origin(
            origin,
            {"A2A_ALLOWED_HOSTS": allow_hosts},
            resolver,
        )
    except a2a_client.A2AClientError as exc:
        raise ExternalHTTPSPostError(exc.code, str(exc)) from None

    evidence_dir = Path(evidence_dir)
    if evidence_dir.exists():
        raise ExternalHTTPSPostError(
            "evidence_path_exists",
            "Evidence directory already exists; refusing to overwrite",
        )
    evidence_dir.mkdir(parents=True, exist_ok=False, mode=0o700)
    try:
        os.chmod(evidence_dir, 0o700)
    except OSError:
        pass
    request_path = evidence_dir / "request-body.bin"
    response_path = evidence_dir / "response-body.bin"
    request_path.write_bytes(body)
    try:
        os.chmod(request_path, 0o600)
    except OSError:
        pass

    manifest: dict[str, Any] = {
        "schema_version": 1,
        "protocol": "HTTPS",
        "method": "POST",
        "url": _safe_url(url),
        "url_sha256": _sha256(url.encode("utf-8")),
        "host": host,
        "created_at": _now(),
        "dns_pinned_ip": pinned_ip,
        "timeout_seconds": min(max(float(timeout_seconds), 1.0), 20.0),
        "request": {
            "body_file": request_path.name,
            "body_bytes": len(body),
            "body_sha256": _sha256(body),
            "headers": _safe_headers(request_headers),
            "started_at": _now(),
        },
        "response": None,
        "redirects_followed": 0,
        "automatic_retries": 0,
    }
    sender = transport or a2a_client._http_transport
    try:
        status, response_headers, response_body = sender(
            "POST",
            url,
            request_headers,
            body,
            manifest["timeout_seconds"],
            pinned_ip,
        )
        response_path.write_bytes(response_body)
        try:
            os.chmod(response_path, 0o600)
        except OSError:
            pass
        manifest["response"] = {
            "http_status": status,
            "headers": _safe_headers(response_headers),
            "body_file": response_path.name,
            "body_bytes": len(response_body),
            "body_sha256": _sha256(response_body),
            "received_at": _now(),
        }
        if len(response_body) > MAX_RESPONSE_BYTES:
            outcome = "response_too_large"
        elif 300 <= status < 400:
            outcome = "redirect_blocked"
        elif 200 <= status < 300:
            outcome = "http_success"
        else:
            outcome = "http_error"
        manifest["outcome"] = outcome
    except Exception as exc:
        manifest["outcome"] = "transport_error"
        manifest["transport_error"] = {
            "type": type(exc).__name__,
            "code": getattr(exc, "code", "transport_error"),
        }
        (evidence_dir / "manifest.json").write_text(
            json.dumps(manifest, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        raise ExternalHTTPSPostError(
            getattr(exc, "code", "transport_error"),
            f"HTTPS POST failed: {type(exc).__name__}",
        ) from None

    (evidence_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    verified = verify_post_evidence(evidence_dir)
    result = {
        "ok": outcome == "http_success" and verified["ok"],
        "outcome": outcome,
        "host": host,
        "url": _safe_url(url),
        "http_status": status,
        "request_sha256": manifest["request"]["body_sha256"],
        "response_sha256": manifest["response"]["body_sha256"],
        "evidence_dir": str(evidence_dir),
        "evidence_verification": verified,
        "semantic_acceptance": "NOT_ASSERTED",
    }
    if outcome == "redirect_blocked":
        result["error"] = "Redirect received; redirects are not followed"
    elif outcome == "http_error":
        result["error"] = f"Remote endpoint returned HTTP {status}"
    elif outcome == "response_too_large":
        result["error"] = "Response exceeds evidence size limit"
    return result


def verify_post_evidence(evidence_dir: Path) -> dict[str, Any]:
    """Re-read saved request/response bytes and independently recompute SHA-256."""
    evidence_dir = Path(evidence_dir)
    try:
        manifest = json.loads((evidence_dir / "manifest.json").read_text(encoding="utf-8"))
        if (
            manifest.get("schema_version") != 1
            or manifest.get("protocol") != "HTTPS"
            or manifest.get("method") != "POST"
            or manifest["request"].get("body_file") != "request-body.bin"
        ):
            raise ExternalHTTPSPostError("evidence_invalid", "Unsupported POST evidence manifest")
        request = (evidence_dir / "request-body.bin").read_bytes()
    except (OSError, KeyError, TypeError, json.JSONDecodeError):
        raise ExternalHTTPSPostError("evidence_invalid", "Request evidence or manifest is missing/invalid") from None
    request_hash = _sha256(request)
    if request_hash != manifest["request"].get("body_sha256"):
        raise ExternalHTTPSPostError("request_hash_mismatch", "Saved request body SHA-256 does not match manifest")

    response_info = manifest.get("response")
    response_hash = None
    if response_info is not None:
        try:
            if response_info.get("body_file") != "response-body.bin":
                raise ExternalHTTPSPostError("evidence_invalid", "Unexpected response evidence path")
            response = (evidence_dir / "response-body.bin").read_bytes()
        except (OSError, KeyError, TypeError):
            raise ExternalHTTPSPostError("evidence_invalid", "Response body evidence is missing") from None
        response_hash = _sha256(response)
        if response_hash != response_info.get("body_sha256"):
            raise ExternalHTTPSPostError("response_hash_mismatch", "Saved response body SHA-256 does not match manifest")

    return {
        "ok": response_hash is not None,
        "request_bytes_verified": len(request),
        "request_sha256_verified": request_hash,
        "response_bytes_verified": None if response_info is None else len(response),
        "response_sha256_verified": response_hash,
        "verified_at": _now(),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Send one guarded arbitrary external HTTPS POST")
    parser.add_argument("url", help="Caller-selected HTTPS URL on an allowlisted public host")
    parser.add_argument("--body-file", required=True, help="File containing exact request body bytes")
    parser.add_argument("--headers-file", help="Optional JSON object of outbound application headers")
    parser.add_argument("--evidence-dir", required=True, help="New directory; must not already exist")
    parser.add_argument("--send", action="store_true", help="Authorize this single external POST")
    parser.add_argument("--confirmation", default="")
    args = parser.parse_args(argv)

    if not args.send or args.confirmation != CONFIRMATION_TOKEN:
        parser.error("live POST requires --send --confirmation POST_ONE_HTTPS_REQUEST")
    try:
        body = Path(args.body_file).read_bytes()
        headers = json.loads(Path(args.headers_file).read_text(encoding="utf-8")) if args.headers_file else None
        result = post_https(
            args.url,
            body,
            headers=headers,
            confirm_external_post=True,
            confirmation=args.confirmation,
            evidence_dir=Path(args.evidence_dir),
        )
    except (OSError, json.JSONDecodeError, ExternalHTTPSPostError) as exc:
        print(json.dumps({
            "ok": False,
            "error": getattr(exc, "code", "request_error"),
            "message": str(exc),
        }, indent=2), file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
