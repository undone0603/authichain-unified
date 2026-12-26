"""Byte-preserving evidence capture for one explicitly authorized A2A SendMessage.

This module does not create authorization. It delegates all host/skill allowlisting,
Agent Card validation, confirmation-token enforcement, pinned-DNS transport, and
JSON-RPC response correlation to the existing guarded A2A client.

Captured files are HTTP entity bodies (the bytes passed to/from the HTTP transport),
not packet captures or complete TLS/HTTP wire frames.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit

from agentz.integrations import a2a_client

HttpTransport = Callable[[str, str, dict[str, str], bytes | None, float, str], tuple[int, dict[str, str], bytes]]

SENSITIVE_HEADERS = {"authorization", "cookie", "set-cookie", "proxy-authorization", "x-api-key"}
DEFAULT_DEMO_MESSAGE = "compare"
DEFAULT_DEMO_SKILL = "review_supplier_demo"


class EvidenceCaptureError(Exception):
    """Raised when evidence cannot be safely created or validated."""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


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


def _safe_agent_origin(value: str) -> str:
    """Keep only the HTTPS host in manifests; never echo URL credentials or parameters."""
    try:
        parsed = urlsplit(value)
        host = parsed.hostname
        if not host:
            return "[REDACTED_INVALID_URL]"
        if ":" in host:
            host = f"[{host}]"
        return f"{parsed.scheme.lower()}://{host.lower().rstrip('.')}"
    except ValueError:
        return "[REDACTED_INVALID_URL]"


def _safe_headers(headers: dict[str, str]) -> dict[str, str]:
    return {
        str(key).lower(): ("[REDACTED]" if _is_sensitive_header_name(str(key)) else str(value))
        for key, value in headers.items()
    }


class EvidenceTransport:
    """Wrap an A2A HTTP transport and preserve request/response entity-body bytes."""

    def __init__(self, evidence_dir: Path, transport: HttpTransport | None = None):
        self.evidence_dir = evidence_dir
        self.transport = transport or a2a_client._http_transport
        self.exchanges: list[dict[str, Any]] = []

    def __call__(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        body: bytes | None,
        timeout: float,
        pinned_ip: str,
    ) -> tuple[int, dict[str, str], bytes]:
        sequence = len(self.exchanges) + 1
        prefix = f"{sequence:03d}"
        request_body = body if body is not None else b""
        request_path = self.evidence_dir / f"{prefix}.request-body.bin"
        response_path = self.evidence_dir / f"{prefix}.response-body.bin"
        started_at = _now()
        request_path.write_bytes(request_body)
        try:
            os.chmod(request_path, 0o600)
        except OSError:
            pass

        entry: dict[str, Any] = {
            "sequence": sequence,
            "method": method.upper(),
            "url": url,
            "request_started_at": started_at,
            "request_headers": _safe_headers(headers),
            "request_body_file": request_path.name,
            "request_body_size": len(request_body),
            "request_body_sha256": _sha256(request_body),
            "dns_pinned_ip": pinned_ip,
            "timeout_seconds": timeout,
            "http_status": None,
            "response_headers": None,
            "response_body_file": response_path.name,
            "response_body_size": None,
            "response_body_sha256": None,
            "response_received_at": None,
            "transport_error": None,
        }
        try:
            status, response_headers, response_body = self.transport(
                method, url, headers, body, timeout, pinned_ip
            )
        except Exception as exc:
            entry["transport_error"] = type(exc).__name__
            entry["response_received_at"] = _now()
            self.exchanges.append(entry)
            raise

        response_path.write_bytes(response_body)
        try:
            os.chmod(response_path, 0o600)
        except OSError:
            pass
        entry.update({
            "http_status": status,
            "response_headers": _safe_headers(response_headers),
            "response_body_size": len(response_body),
            "response_body_sha256": _sha256(response_body),
            "response_received_at": _now(),
        })
        self.exchanges.append(entry)
        return status, response_headers, response_body


def verify_exchange_manifest(evidence_dir: Path) -> dict[str, Any]:
    """Re-read captured bytes, recompute hashes, and independently check JSON-RPC IDs."""
    manifest_path = evidence_dir / "manifest.json"
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        raise EvidenceCaptureError("manifest.json is missing or invalid") from None

    if manifest.get("schema_version") != 1 or manifest.get("protocol") != "A2A":
        raise EvidenceCaptureError("unsupported evidence manifest schema or protocol")
    exchanges = manifest.get("exchanges")
    if not isinstance(exchanges, list):
        raise EvidenceCaptureError("manifest exchanges must be an array")

    verified: list[dict[str, Any]] = []
    for index, item in enumerate(exchanges, start=1):
        if not isinstance(item, dict):
            raise EvidenceCaptureError("manifest exchange entry must be an object")
        expected_request_file = f"{index:03d}.request-body.bin"
        expected_response_file = f"{index:03d}.response-body.bin"
        if (
            item.get("request_body_file") != expected_request_file
            or item.get("response_body_file") != expected_response_file
        ):
            raise EvidenceCaptureError("manifest contains an unexpected evidence file path")
        req_path = evidence_dir / expected_request_file
        resp_path = evidence_dir / expected_response_file
        request_bytes = req_path.read_bytes()
        request_hash = _sha256(request_bytes)
        if request_hash != item.get("request_body_sha256"):
            raise EvidenceCaptureError(f"request body digest mismatch for exchange {item.get('sequence')}")
        response_hash = None
        response_bytes = b""
        if item.get("http_status") is not None:
            response_bytes = resp_path.read_bytes()
            response_hash = _sha256(response_bytes)
            if response_hash != item.get("response_body_sha256"):
                raise EvidenceCaptureError(f"response body digest mismatch for exchange {item.get('sequence')}")

        rpc: dict[str, Any] = {"checked": False}
        if item.get("method") == "POST" and request_bytes and item.get("http_status") is not None:
            try:
                request = json.loads(request_bytes.decode("utf-8"))
                response = json.loads(response_bytes.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise EvidenceCaptureError("A2A POST exchange contains invalid UTF-8 JSON") from None
            if not isinstance(request, dict) or not isinstance(response, dict):
                raise EvidenceCaptureError("A2A request and response must be JSON objects")
            if request.get("jsonrpc") != "2.0" or request.get("method") != "SendMessage":
                raise EvidenceCaptureError("captured request is not a JSON-RPC 2.0 SendMessage")
            if response.get("jsonrpc") != "2.0" or response.get("id") != request.get("id"):
                raise EvidenceCaptureError("JSON-RPC response does not correlate to captured request")
            rpc = {
                "checked": True,
                "request_id": request.get("id"),
                "method": request.get("method"),
                "response_id": response.get("id"),
                "id_matches": True,
                "http_status": item.get("http_status"),
                "rpc_error_present": bool(response.get("error")),
                "result_present": isinstance(response.get("result"), dict),
            }
        verified.append({
            "sequence": item.get("sequence"),
            "request_body_sha256": request_hash,
            "response_body_sha256": response_hash,
            "jsonrpc": rpc,
        })

    posts = [item for item in verified if item["jsonrpc"]["checked"]]
    return {
        "ok": bool(posts) and all(item["jsonrpc"]["id_matches"] for item in posts),
        "exchanges_verified": len(verified),
        "jsonrpc_posts_verified": len(posts),
        "results": verified,
        "verified_at": _now(),
    }


def capture_a2a_send_message(
    agent_base_url: str,
    skill_id: str,
    message: str,
    *,
    confirm_external_send: bool,
    confirmation: str,
    evidence_dir: Path,
    env: dict[str, str] | None = None,
    transport: HttpTransport | None = None,
    resolver: a2a_client.Resolver = a2a_client._resolve_public_host,
    timeout_seconds: float = a2a_client.DEFAULT_TIMEOUT_SECONDS,
    audit_path: Path = a2a_client.DEFAULT_AUDIT_PATH,
) -> dict[str, Any]:
    """Run one guarded A2A SendMessage and save exact body bytes plus hashes."""
    evidence_dir = Path(evidence_dir)
    if evidence_dir.exists():
        raise EvidenceCaptureError("evidence directory already exists; refusing to overwrite")
    evidence_dir.mkdir(parents=True, exist_ok=False, mode=0o700)
    try:
        os.chmod(evidence_dir, 0o700)
    except OSError:
        pass

    parsed = urlsplit(agent_base_url)
    if parsed.scheme.lower() != "https" or not parsed.hostname:
        raise EvidenceCaptureError("agent_base_url must be an HTTPS origin")
    host = parsed.hostname.lower().rstrip(".")

    capture = EvidenceTransport(evidence_dir, transport)
    try:
        result = a2a_client.send_message(
            agent_base_url,
            skill_id,
            message,
            confirm_external_send=confirm_external_send,
            confirmation=confirmation,
            env=env,
            transport=capture,
            resolver=resolver,
            timeout_seconds=timeout_seconds,
            audit_path=audit_path,
        )
    except Exception as exc:
        result = {
            "ok": False,
            "error": {
                "code": getattr(exc, "code", "capture_or_protocol_error"),
                "message": str(exc),
            },
            "commercial_acceptance": "NOT_ASSERTED",
        }

    manifest = {
        "schema_version": 1,
        "protocol": "A2A",
        "created_at": _now(),
        "agent_base_url": _safe_agent_origin(agent_base_url),
        "host": host,
        "skill_id": skill_id,
        "message": message,
        "invocation_confirmation_supplied": bool(
            confirm_external_send and confirmation == a2a_client.CONFIRMATION_TOKEN
        ),
        "exchanges": capture.exchanges,
        "client_result": result,
        "limits": {
            "captured_bytes": "HTTP entity bodies supplied to/returned by the transport; not TLS records or full HTTP wire frames",
            "task_completion": "not inferred from message/task acknowledgement",
            "commercial_acceptance": "not asserted",
        },
    }
    (evidence_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )

    try:
        verification = verify_exchange_manifest(evidence_dir)
    except EvidenceCaptureError as exc:
        verification = {
            "ok": False,
            "error": "evidence_verification_failed",
            "message": str(exc),
            "verified_at": _now(),
        }
    (evidence_dir / "verification.json").write_text(
        json.dumps(verification, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return {
        "ok": bool(result.get("ok")) and verification["ok"],
        "host": host,
        "skill_id": skill_id,
        "http_exchanges": len(capture.exchanges),
        "http_post_count": sum(1 for item in capture.exchanges if item["method"] == "POST"),
        "verification": verification,
        "client_result": result,
        "evidence_dir": str(evidence_dir),
        "commercial_acceptance": "NOT_ASSERTED",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Capture one guarded A2A demo exchange")
    parser.add_argument("--agent-origin", default="https://mcp.digitranshq.com")
    parser.add_argument("--skill-id", default=DEFAULT_DEMO_SKILL)
    parser.add_argument("--message", default=DEFAULT_DEMO_MESSAGE)
    parser.add_argument("--evidence-dir", required=True)
    parser.add_argument("--audit-path", default=None)
    parser.add_argument("--send", action="store_true", help="Authorize exactly this one external message")
    parser.add_argument("--confirmation", default="")
    args = parser.parse_args(argv)

    if not args.send or args.confirmation != a2a_client.CONFIRMATION_TOKEN:
        parser.error(
            "live send requires --send --confirmation SEND_ONE_A2A_MESSAGE; "
            "this is a single externally visible A2A invocation"
        )

    audit_path = Path(args.audit_path) if args.audit_path else a2a_client.DEFAULT_AUDIT_PATH
    try:
        result = capture_a2a_send_message(
            args.agent_origin,
            args.skill_id,
            args.message,
            confirm_external_send=True,
            confirmation=args.confirmation,
            evidence_dir=Path(args.evidence_dir),
            audit_path=audit_path,
        )
    except (EvidenceCaptureError, a2a_client.A2AClientError) as exc:
        print(json.dumps({
            "ok": False,
            "error": getattr(exc, "code", "evidence_capture_error"),
            "message": str(exc),
        }, indent=2), file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
