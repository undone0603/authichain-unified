"""Guarded A2A 1.0 client for AgentZ.

Public card discovery and outbound task submission are separate operations.
Outbound sends require an exact HTTPS host allowlist, an exact host:skill
allowlist, a freshly fetched same-origin Agent Card, and one-message
operator confirmation. Both allowlists default to empty. DNS is resolved once
per request, checked for public addresses, and pinned to the selected address
while preserving TLS hostname verification and the HTTP Host header.
"""
from __future__ import annotations

import hashlib
import http.client
import ipaddress
import json
import os
import socket
import ssl
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit

MAX_CARD_BYTES = 65_536
MAX_MESSAGE_RESPONSE_BYTES = 131_072
MAX_MESSAGE_CHARS = 4_000
CONFIRMATION_TOKEN = "SEND_ONE_A2A_MESSAGE"
DEFAULT_AUDIT_PATH = Path(__file__).resolve().parents[1] / "logs" / "agentic-protocol-events.jsonl"
DEFAULT_TIMEOUT_SECONDS = 10.0

HttpTransport = Callable[[str, str, dict[str, str], bytes | None, float, str], tuple[int, dict[str, str], bytes]]
Resolver = Callable[[str], list[str]]


class A2AClientError(Exception):
    """A guarded A2A failure with a stable code."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _sha256(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _allowlist(raw: str | None) -> set[str]:
    return {item.strip().lower() for item in (raw or "").split(",") if item.strip()}


def _skill_allowlist(raw: str | None) -> set[str]:
    permissions: set[str] = set()
    for item in (raw or "").split(","):
        value = item.strip()
        if not value or ":" not in value:
            continue
        host, skill = value.split(":", 1)
        if host and skill:
            # DNS hostnames are case-insensitive; A2A skill IDs are not.
            permissions.add(host.strip().lower() + ":" + skill.strip())
    return permissions


def _resolve_public_host(host: str) -> list[str]:
    try:
        return sorted({
            item[4][0]
            for item in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        })
    except OSError:
        raise A2AClientError("dns_resolution_failed", "A2A host could not be resolved") from None


def _is_public_address(value: str) -> bool:
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        return False
    return address.is_global


def _validate_origin(
    raw_url: str,
    env: dict[str, str] | None = None,
    resolver: Resolver = _resolve_public_host,
) -> tuple[Any, str]:
    settings = env if env is not None else os.environ
    try:
        parsed = urlsplit(raw_url)
        port = parsed.port
    except ValueError:
        raise A2AClientError("invalid_origin", "agentBaseUrl must be a valid HTTPS origin") from None
    if parsed.scheme.lower() != "https" or not parsed.hostname:
        raise A2AClientError("invalid_origin", "A2A requires an HTTPS origin")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise A2AClientError("invalid_origin", "agentBaseUrl must not contain credentials, query, or fragment")
    if parsed.path not in ("", "/") or port not in (None, 443):
        raise A2AClientError("invalid_origin", "agentBaseUrl must be a default-port HTTPS origin without a path")
    host = parsed.hostname.lower().rstrip(".")
    if host.endswith((".local", ".internal", ".localhost")) or host == "localhost":
        raise A2AClientError("private_host_blocked", "Private or local A2A hosts are blocked")
    if host not in _allowlist(settings.get("A2A_ALLOWED_HOSTS")):
        raise A2AClientError("host_not_allowlisted", f"A2A host {host} is not in A2A_ALLOWED_HOSTS")
    addresses = [host] if _looks_like_ip(host) else resolver(host)
    if not addresses or any(not _is_public_address(address) for address in addresses):
        raise A2AClientError("private_address_blocked", "A2A host resolved to a non-public address")
    return parsed, addresses[0]


def _looks_like_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    """Connect to a checked IP while retaining the hostname for SNI and TLS SAN."""

    def __init__(self, hostname: str, pinned_ip: str, timeout: float):
        super().__init__(
            host=hostname,
            port=443,
            timeout=timeout,
            context=ssl.create_default_context(),
        )
        self._pinned_ip = pinned_ip

    def connect(self) -> None:
        # No proxy/tunnel is configured. Connect to the address validated by
        # _validate_origin, but wrap TLS using the canonical DNS host.
        sock = socket.create_connection((self._pinned_ip, self.port), self.timeout)
        try:
            self.sock = self._context.wrap_socket(sock, server_hostname=self.host)
        except Exception:
            sock.close()
            raise


def _http_transport(
    method: str,
    url: str,
    headers: dict[str, str],
    body: bytes | None,
    timeout: float,
    pinned_ip: str,
) -> tuple[int, dict[str, str], bytes]:
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.port not in (None, 443):
        raise A2AClientError("invalid_endpoint", "A2A endpoint must use the pinned HTTPS origin")
    connection = _PinnedHTTPSConnection(
        parsed.hostname.lower().rstrip("."),
        pinned_ip,
        timeout=min(max(timeout, 1), 20),
    )
    try:
        path = parsed.path or "/"
        if parsed.query:
            path += "?" + parsed.query
        connection.request(method, path, body=body, headers=headers)
        response = connection.getresponse()
        raw = response.read(MAX_MESSAGE_RESPONSE_BYTES + 1)
        if len(raw) > MAX_MESSAGE_RESPONSE_BYTES:
            raise A2AClientError("response_too_large", "A2A response exceeds the evidence size limit")
        return response.status, {key.lower(): value for key, value in response.getheaders()}, raw
    except A2AClientError:
        raise
    except (OSError, http.client.HTTPException, ssl.SSLError) as exc:
        raise A2AClientError("transport_error", type(exc).__name__) from None
    finally:
        connection.close()


def _checked_response(
    status: int,
    headers: dict[str, str],
    raw: bytes,
    max_bytes: int,
) -> Any:
    if len(raw) > max_bytes:
        raise A2AClientError("response_too_large", "A2A response exceeds the evidence size limit")
    if 300 <= status < 400:
        raise A2AClientError("redirect_blocked", "A2A redirects are blocked")
    if status < 200 or status >= 300:
        raise A2AClientError("http_error", f"A2A endpoint returned HTTP {status}")
    content_type = next(
        (value for key, value in headers.items() if key.lower() == "content-type"),
        "",
    ).lower()
    if "json" not in content_type and not raw.lstrip().startswith(b"{"):
        raise A2AClientError("invalid_content_type", "A2A endpoint did not return JSON")
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise A2AClientError("invalid_json", "A2A endpoint did not return valid JSON") from None


def _validate_card(card: Any, expected_origin: str) -> dict[str, Any]:
    if not isinstance(card, dict):
        raise A2AClientError("agent_card_invalid", "Agent Card is not a JSON object")
    if not isinstance(card.get("name"), str) or not card["name"].strip():
        raise A2AClientError("agent_card_invalid", "Agent Card is missing name")
    if not isinstance(card.get("version"), str) or not card["version"].strip():
        raise A2AClientError("agent_card_invalid", "Agent Card is missing version")
    interfaces = card.get("supportedInterfaces")
    if not isinstance(interfaces, list):
        raise A2AClientError("agent_card_invalid", "Agent Card is missing supportedInterfaces")
    candidate = next(
        (
            item for item in interfaces
            if isinstance(item, dict)
            and item.get("protocolBinding") == "JSONRPC"
            and item.get("protocolVersion") == "1.0"
            and isinstance(item.get("url"), str)
        ),
        None,
    )
    if not candidate:
        raise A2AClientError("protocol_unsupported", "Agent Card does not advertise A2A 1.0 JSON-RPC")
    primary_url = card.get("url")
    if primary_url is not None:
        try:
            primary = urlsplit(primary_url)
        except (TypeError, ValueError):
            raise A2AClientError("agent_card_invalid", "Agent Card primary URL is invalid") from None
        if (
            primary.scheme.lower() != "https"
            or primary.netloc.lower() != urlsplit(expected_origin).netloc.lower()
            or primary.username
            or primary.password
            or primary.query
            or primary.fragment
        ):
            raise A2AClientError("cross_origin_primary_url", "Agent Card primary URL must remain on the exact HTTPS origin")
    endpoint = urlsplit(candidate["url"])
    if (
        endpoint.scheme.lower() != "https"
        or endpoint.netloc.lower() != urlsplit(expected_origin).netloc.lower()
        or endpoint.username
        or endpoint.password
        or endpoint.query
        or endpoint.fragment
        or not endpoint.path.startswith("/")
    ):
        raise A2AClientError("cross_origin_interface", "A2A interface must remain on the exact HTTPS origin")
    skills = card.get("skills") if isinstance(card.get("skills"), list) else []
    if any(not isinstance(skill, dict) or not isinstance(skill.get("id"), str) or not skill["id"].strip() for skill in skills):
        raise A2AClientError("agent_card_invalid", "Agent Card contains a skill without a valid id")
    return {
        "name": card["name"],
        "version": card["version"],
        "endpoint": candidate["url"],
        "protocolBinding": "JSONRPC",
        "protocolVersion": "1.0",
        "skills": skills,
        "authentication": card.get("securitySchemes") or {},
    }


def _record(path: Path, events: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        for event in events:
            handle.write(json.dumps(event, sort_keys=True, separators=(",", ":")) + "\n")


def _make_event(
    stage: str,
    status: str,
    host: str,
    request_hash: str,
    response_hash: str | None = None,
    details: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "event_id": str(uuid.uuid4()),
        "occurred_at": _now(),
        "stage": stage,
        "provider": host,
        "status": status,
        "request_sha256": request_hash,
        "response_sha256": response_hash,
        "details": details or {},
    }


def discover_agent(
    agent_base_url: str,
    *,
    env: dict[str, str] | None = None,
    transport: HttpTransport | None = None,
    resolver: Resolver = _resolve_public_host,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    audit_path: Path = DEFAULT_AUDIT_PATH,
) -> dict[str, Any]:
    settings = env if env is not None else os.environ
    parsed, pinned_ip = _validate_origin(agent_base_url, settings, resolver)
    origin = f"https://{parsed.netloc.lower()}"
    host = parsed.hostname.lower().rstrip(".")
    card_url = origin + "/.well-known/agent-card.json"
    request_hash = _sha256(card_url.encode())
    sender = transport or _http_transport
    started = time.monotonic()
    requested_at = _now()
    status: int | None = None
    response_hash: str | None = None
    raw = b""
    validated: dict[str, Any] | None = None
    error: dict[str, str] | None = None
    try:
        status, headers, raw = sender(
            "GET",
            card_url,
            {"Accept": "application/json", "User-Agent": "AuthiChain-AgentZ-A2A/1.0"},
            None,
            min(max(timeout_seconds, 1), 20),
            pinned_ip,
        )
        response_hash = _sha256(raw)
        card = _checked_response(status, headers, raw, MAX_CARD_BYTES)
        validated = _validate_card(card, origin)
    except A2AClientError as exc:
        code = "auth_required" if status in (401, 403) else exc.code
        error = {"code": code, "message": str(exc)}
    received_at = _now()
    duration_ms = round((time.monotonic() - started) * 1000)
    skill_ids = [item["id"] for item in validated["skills"]] if validated else []
    discovery_status = "CARD_VALIDATED" if validated else "FAILED"
    auth_status = "AUTH_REQUIRED" if status in (401, 403) else "AUTH_REQUIREMENTS_ADVERTISED" if validated and validated["authentication"] else "NO_AUTH_SCHEME_ADVERTISED" if validated else "UNKNOWN"
    events = [
        _make_event("discovery", discovery_status, host, request_hash, response_hash, {
            "card_url": card_url,
            "requested_at": requested_at,
            "received_at": received_at,
            "http_status": status,
            "duration_ms": duration_ms,
            "agent_name": validated["name"] if validated else None,
            "agent_version": validated["version"] if validated else None,
            "skills": skill_ids,
            "dns_pinned_ip": pinned_ip,
            "response_body_utf8": raw.decode("utf-8", errors="replace"),
            "error": error,
        }),
        _make_event("authentication", auth_status, host, request_hash, response_hash, {
            "authentication_requirements": validated["authentication"] if validated else None,
            "no_credentials_sent": True,
        }),
        _make_event("authorization", "NOT_GRANTED_BY_DISCOVERY", host, request_hash, response_hash, {
            "scope": "public Agent Card read only",
            "remote_skill_invocation_authorized": False,
        }),
        _make_event("invocation", "NOT_ATTEMPTED", host, request_hash, response_hash, {
            "reason": "Agent Card discovery never executes a remote skill",
        }),
        _make_event("commercial_acceptance", "NOT_ASSERTED", host, request_hash, response_hash, {
            "reason": "Agent Card publication does not imply endorsement, buyer interest, or commercial acceptance",
        }),
    ]
    _record(audit_path, events)
    common = {
        "host": host,
        "card_url": card_url,
        "http_status": status,
        "request_sha256": request_hash,
        "response_sha256": response_hash,
        "dns_pinned_ip": pinned_ip,
        "stages": {
            "discovery": discovery_status,
            "authentication": auth_status,
            "authorization": "NOT_GRANTED_BY_DISCOVERY",
            "invocation": "NOT_ATTEMPTED",
            "commercial_acceptance": "NOT_ASSERTED",
        },
        "audit_path": str(audit_path),
    }
    if not validated:
        return {**common, "ok": False, "error": error}
    return {
        **common,
        "ok": True,
        "duration_ms": duration_ms,
        "agent": validated,
    }


def send_message(
    agent_base_url: str,
    skill_id: str,
    message: str,
    *,
    confirm_external_send: bool,
    confirmation: str,
    env: dict[str, str] | None = None,
    transport: HttpTransport | None = None,
    resolver: Resolver = _resolve_public_host,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    audit_path: Path = DEFAULT_AUDIT_PATH,
) -> dict[str, Any]:
    settings = env if env is not None else os.environ
    parsed, pinned_ip = _validate_origin(agent_base_url, settings, resolver)
    host = parsed.hostname.lower().rstrip(".")
    request_id = str(uuid.uuid4())

    def record_blocked(code: str, reason: str, request_hash: str) -> None:
        _record(audit_path, [
            _make_event("authorization", "BLOCKED", host, request_hash, details={"error": code, "reason": reason}),
            _make_event("invocation", "NOT_ATTEMPTED", host, request_hash, details={"reason": reason}),
            _make_event("commercial_acceptance", "NOT_ASSERTED", host, request_hash, details={"reason": "No outbound message was accepted"}),
        ])

    if not confirm_external_send or confirmation != CONFIRMATION_TOKEN:
        request_hash = _sha256((skill_id + "\n" + message).encode())
        record_blocked("explicit_confirmation_required", "One-message confirmation is missing", request_hash)
        raise A2AClientError("explicit_confirmation_required", "Outbound A2A requires explicit one-message confirmation")
    if not isinstance(skill_id, str) or not skill_id.strip():
        raise A2AClientError("invalid_skill", "skill_id is required")
    if not isinstance(message, str) or not message.strip() or len(message) > MAX_MESSAGE_CHARS:
        raise A2AClientError("invalid_message", "message must contain 1 to 4000 characters")
    permission = host + ":" + skill_id
    if permission not in _skill_allowlist(settings.get("A2A_SKILL_ALLOWLIST")):
        request_hash = _sha256((skill_id + "\n" + message).encode())
        record_blocked("skill_not_allowlisted", "Exact host:skill pair is not allowlisted", request_hash)
        raise A2AClientError("skill_not_allowlisted", f"A2A skill {skill_id} for {host} is not in A2A_SKILL_ALLOWLIST")

    # Re-fetch the card immediately before the send; reuse its DNS-pinned IP
    # for the subsequent POST so the endpoint cannot switch addresses.
    discovery = discover_agent(
        agent_base_url,
        env=settings,
        transport=transport,
        resolver=resolver,
        timeout_seconds=timeout_seconds,
        audit_path=audit_path,
    )
    if not discovery["ok"]:
        raise A2AClientError("agent_card_invalid", "Current Agent Card could not be validated")
    pinned_ip = discovery["dns_pinned_ip"]
    skills = discovery["agent"]["skills"]
    if not any(item["id"] == skill_id for item in skills):
        request_hash = _sha256((skill_id + "\n" + message).encode())
        record_blocked("skill_not_advertised", "Current Agent Card does not advertise this skill", request_hash)
        raise A2AClientError("skill_not_advertised", f"Skill {skill_id} is not advertised by the current Agent Card")

    request_body = {
        "jsonrpc": "2.0",
        "id": request_id,
        "method": "SendMessage",
        "params": {
            "message": {
                "messageId": request_id,
                "role": "ROLE_USER",
                "parts": [{"text": message.strip()}],
                "metadata": {"skillId": skill_id},
            },
        },
    }
    request_bytes = json.dumps(request_body, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    request_hash = _sha256(request_bytes)
    endpoint = discovery["agent"]["endpoint"]
    sender = transport or _http_transport
    started = time.monotonic()
    status: int | None = None
    response_hash: str | None = None
    error: dict[str, str] | None = None
    parsed_response: Any = None
    try:
        status, headers, raw = sender(
            "POST",
            endpoint,
            {
                "Content-Type": "application/json",
                "Accept": "application/json",
                "A2A-Version": "1.0",
            },
            request_bytes,
            min(max(timeout_seconds, 1), 20),
            pinned_ip,
        )
        response_hash = _sha256(raw)
        parsed_response = _checked_response(status, headers, raw, MAX_MESSAGE_RESPONSE_BYTES)
        if not isinstance(parsed_response, dict) or parsed_response.get("jsonrpc") != "2.0" or parsed_response.get("id") != request_id:
            raise A2AClientError("response_mismatch", "A2A response version or id did not match the request")
    except A2AClientError as exc:
        error = {"code": exc.code, "message": str(exc)}

    duration_ms = round((time.monotonic() - started) * 1000)
    rpc_error = parsed_response.get("error") if isinstance(parsed_response, dict) else None
    result = parsed_response.get("result") if isinstance(parsed_response, dict) else None
    accepted = bool(
        error is None
        and isinstance(result, dict)
        and (isinstance(result.get("task"), dict) or isinstance(result.get("message"), dict))
    )
    response_kind = "task" if accepted and isinstance(result.get("task"), dict) else "message" if accepted else None
    task_id = result.get("task", {}).get("id") if accepted and response_kind == "task" else None

    _record(audit_path, [
        _make_event("authorization", "ONE_MESSAGE_AUTHORIZED", host, request_hash, response_hash, {
            "scope": "one A2A SendMessage to exact host and advertised skill",
            "skill_id": skill_id,
            "confirmation_token_present": True,
            "dns_pinned_ip": pinned_ip,
        }),
        _make_event("invocation", "RESPONSE_RECEIVED" if accepted else "FAILED", host, request_hash, response_hash, {
            "endpoint": endpoint,
            "request_id": request_id,
            "http_status": status,
            "duration_ms": duration_ms,
            "request_body": request_body,
            "response_body": parsed_response,
            "response_body_utf8": raw.decode("utf-8", errors="replace") if "raw" in locals() else None,
            "error": error,
        }),
        _make_event("commercial_acceptance", "NOT_ASSERTED", host, request_hash, response_hash, {
            "reason": "A2A task/message receipt is not commercial acceptance, contract, settlement, or delivery acceptance",
        }),
    ])
    return {
        "ok": accepted,
        "accepted_by_agent": accepted,
        "request_id": request_id,
        "http_status": status,
        "duration_ms": duration_ms,
        "response_kind": response_kind,
        "task_id": task_id,
        "task_state": (
            result.get("task", {}).get("status", {}).get("state")
            if accepted and response_kind == "task"
            else None
        ),
        "rpc_error": rpc_error,
        "error": error,
        "task_completed": False,
        "commercial_acceptance": "NOT_ASSERTED",
        "request_sha256": request_hash,
        "response_sha256": response_hash,
        "dns_pinned_ip": pinned_ip,
        "audit_path": str(audit_path),
    }


def cli_probe(args: Any) -> int:
    result = discover_agent(args.agent_base_url)
    print(json.dumps(result, indent=2))
    return 0 if result["ok"] else 1


def cli_send(args: Any) -> int:
    try:
        result = send_message(
            args.agent_base_url,
            args.skill_id,
            args.message,
            confirm_external_send=args.send,
            confirmation=args.confirmation or "",
        )
    except A2AClientError as exc:
        print(json.dumps({"ok": False, "error": exc.code, "message": str(exc)}, indent=2))
        return 1
    print(json.dumps(result, indent=2))
    return 0 if result["ok"] else 1
