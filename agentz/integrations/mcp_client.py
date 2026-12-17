"""Guarded external MCP client for AgentZ.

The client fetches a canonical MCP Server Card, pins HTTPS to a checked public
IP, performs an MCP initialize/tools/list handshake, and invokes one tool only
when exact host:tool authorization is present. Non-read-only tools require a
fresh one-call confirmation. Discovery and invocation are audited separately.
"""
from __future__ import annotations

import hashlib
import json
import os
import time
import uuid
from pathlib import Path
from typing import Any

from agentz.integrations.a2a_client import (
    A2AClientError,
    _checked_response,
    _http_transport,
    _make_event,
    _now,
    _record,
    _sha256,
    _validate_origin,
)

MCP_TOOL_CONFIRMATION = "CALL_ONE_MCP_TOOL"
CLIENT_PROTOCOL_VERSIONS = ("2025-06-18", "2025-03-26", "2024-11-05")
DEFAULT_TIMEOUT_SECONDS = 10.0
DEFAULT_AUDIT_PATH = Path(__file__).resolve().parents[1] / "logs" / "agentic-protocol-events.jsonl"


class MCPClientError(Exception):
    """A guarded MCP failure with a stable code."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _parse_allowlist(raw: str | None) -> set[str]:
    return {value.strip().lower() for value in (raw or "").split(",") if value.strip()}


def _parse_tool_allowlist(raw: str | None) -> set[str]:
    result: set[str] = set()
    for item in (raw or "").split(","):
        value = item.strip()
        if not value or ":" not in value:
            continue
        host, tool = value.split(":", 1)
        if host.strip() and tool.strip():
            result.add(host.strip().lower() + ":" + tool.strip())
    return result


def _card_url_parts(server_card_url: str) -> tuple[str, str, str]:
    from urllib.parse import urlsplit

    try:
        parsed = urlsplit(server_card_url)
        port = parsed.port
    except (TypeError, ValueError):
        raise MCPClientError("invalid_card_url", "MCP Server Card URL is invalid") from None
    if (
        parsed.scheme.lower() != "https"
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or port not in (None, 443)
        or parsed.path in ("", "/")
    ):
        raise MCPClientError("invalid_card_url", "Server Card URL must be an HTTPS resource URL on the default port")
    host = parsed.hostname.lower().rstrip(".")
    origin = "https://" + parsed.netloc.lower()
    return host, origin, parsed.path


def _rpc(
    endpoint: str,
    pinned_ip: str,
    method: str,
    request_id: str | None,
    params: dict[str, Any] | None = None,
    *,
    protocol_version: str | None = None,
    session_id: str | None = None,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
) -> tuple[int, dict[str, str], bytes, Any, str]:
    body: dict[str, Any] = {
        "jsonrpc": "2.0",
        "method": method,
        "params": params or {},
    }
    if request_id is not None:
        body["id"] = request_id
    raw_request = json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    headers = {
        "Accept": "application/json, text/event-stream",
        "Content-Type": "application/json",
        "User-Agent": "AuthiChain-AgentZ-MCP/1.0",
    }
    if protocol_version:
        headers["MCP-Protocol-Version"] = protocol_version
    if session_id:
        headers["Mcp-Session-Id"] = session_id
    try:
        status, response_headers, raw = _http_transport(
            "POST",
            endpoint,
            headers,
            raw_request,
            min(max(timeout_seconds, 1), 20),
            pinned_ip,
        )
    except A2AClientError as exc:
        raise MCPClientError(exc.code, str(exc)) from None
    response_hash = _sha256(raw)
    if method == "notifications/initialized":
        if status not in (200, 202, 204):
            raise MCPClientError("initialize_notification_failed", f"Initialized notification returned HTTP {status}")
        return status, response_headers, raw, None, _sha256(raw_request)
    try:
        parsed = _checked_response(status, response_headers, raw, 262_144)
    except A2AClientError as exc:
        code = "auth_required" if status in (401, 403) else exc.code
        raise MCPClientError(code, str(exc)) from None
    if not isinstance(parsed, dict) or parsed.get("jsonrpc") != "2.0" or parsed.get("id") != request_id:
        raise MCPClientError("rpc_response_mismatch", f"{method} response has an invalid JSON-RPC version or request id")
    if parsed.get("error"):
        error = parsed["error"]
        raise MCPClientError("rpc_error", str(error.get("message", error))[:500])
    return status, response_headers, raw, parsed.get("result"), _sha256(raw_request)


def _validate_server_card(card: Any, origin: str) -> dict[str, Any]:
    from urllib.parse import urlsplit

    if not isinstance(card, dict):
        raise MCPClientError("server_card_invalid", "MCP Server Card is not a JSON object")
    schema = card.get("$schema")
    if schema != "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json":
        raise MCPClientError("server_card_schema_unsupported", "MCP Server Card does not identify the supported v1 schema")
    name = card.get("name")
    if not isinstance(name, str) or "/" not in name or name.count("/") != 1:
        raise MCPClientError("server_card_invalid", "MCP Server Card name must be in reverse-DNS namespace/server form")
    if not isinstance(card.get("version"), str) or not card["version"].strip():
        raise MCPClientError("server_card_invalid", "MCP Server Card is missing version")
    remotes = card.get("remotes")
    if not isinstance(remotes, list):
        raise MCPClientError("server_card_invalid", "MCP Server Card is missing remotes")
    selected = None
    for remote in remotes:
        if not isinstance(remote, dict) or remote.get("type") != "streamable-http":
            continue
        url = remote.get("url")
        if not isinstance(url, str):
            continue
        try:
            endpoint = urlsplit(url)
            endpoint_port = endpoint.port
        except ValueError:
            continue
        if (
            endpoint.scheme.lower() == "https"
            and endpoint.netloc.lower() == urlsplit(origin).netloc.lower()
            and endpoint.username is None
            and endpoint.password is None
            and not endpoint.query
            and not endpoint.fragment
            and endpoint.path.startswith("/")
            and endpoint_port in (None, 443)
        ):
            selected = remote
            break
    if selected is None:
        raise MCPClientError("cross_origin_remote", "No streamable HTTP remote remains on the Server Card's exact HTTPS origin")
    versions = selected.get("supportedProtocolVersions")
    if not isinstance(versions, list) or not all(isinstance(value, str) for value in versions):
        raise MCPClientError("protocol_versions_missing", "MCP remote does not advertise supportedProtocolVersions")
    chosen = next((version for version in CLIENT_PROTOCOL_VERSIONS if version in versions), None)
    if chosen is None:
        raise MCPClientError("protocol_unsupported", "MCP server card has no protocol version supported by this AgentZ client")
    return {
        "name": name,
        "version": card["version"],
        "endpoint": selected["url"],
        "protocol_version": chosen,
        "supported_protocol_versions": versions,
        "remote_headers": selected.get("headers") or [],
        "remote_variables": selected.get("variables") or {},
    }


def discover_mcp_server(
    server_card_url: str,
    *,
    env: dict[str, str] | None = None,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    audit_path: Path = DEFAULT_AUDIT_PATH,
) -> dict[str, Any]:
    settings = env if env is not None else os.environ
    host, origin, _path = _card_url_parts(server_card_url)
    try:
        parsed_origin, pinned_ip = _validate_origin(origin, {**settings, "A2A_ALLOWED_HOSTS": settings.get("MCP_ALLOWED_HOSTS", "")})
    except A2AClientError as exc:
        raise MCPClientError(exc.code, str(exc)) from None
    if parsed_origin.hostname.lower().rstrip(".") != host:
        raise MCPClientError("origin_mismatch", "Card URL hostname and validated origin do not match")

    request_hash = _sha256(server_card_url.encode("utf-8"))
    card_request_hash = request_hash
    started = time.monotonic()
    requested_at = _now()
    status: int | None = None
    response_hash: str | None = None
    card_body = b""
    error: dict[str, str] | None = None
    server: dict[str, Any] | None = None
    handshake: dict[str, Any] | None = None
    tools: list[dict[str, Any]] = []
    session_id: str | None = None
    evidence_steps: list[dict[str, Any]] = []

    try:
        status, headers, card_body = _http_transport(
            "GET",
            server_card_url,
            {"Accept": "application/mcp-server-card+json, application/json", "User-Agent": "AuthiChain-AgentZ-MCP/1.0"},
            None,
            min(max(timeout_seconds, 1), 20),
            pinned_ip,
        )
        response_hash = _sha256(card_body)
        try:
            card = _checked_response(status, headers, card_body, 65_536)
        except A2AClientError as exc:
            code = "auth_required" if status in (401, 403) else exc.code
            raise MCPClientError(code, str(exc)) from None
        server = _validate_server_card(card, origin)
        evidence_steps.append({
            "stage": "server_card",
            "request_sha256": card_request_hash,
            "response_sha256": response_hash,
            "response_body_utf8": card_body.decode("utf-8", errors="replace"),
            "http_status": status,
            "requested_at": requested_at,
            "received_at": _now(),
        })

        init_id = str(uuid.uuid4())
        init_status, init_headers, init_raw, init_result, init_request_hash = _rpc(
            server["endpoint"],
            pinned_ip,
            "initialize",
            init_id,
            {
                "protocolVersion": server["protocol_version"],
                "capabilities": {},
                "clientInfo": {"name": "authichain-agentz", "version": "1.0.0"},
            },
            timeout_seconds=timeout_seconds,
        )
        session_id = init_headers.get("mcp-session-id")
        server_info = init_result.get("serverInfo") if isinstance(init_result, dict) else None
        if not isinstance(init_result, dict) or init_result.get("protocolVersion") != server["protocol_version"]:
            raise MCPClientError("initialize_version_mismatch", "MCP initialize did not select the advertised protocol version")
        expected_short_name = server["name"].split("/", 1)[1]
        if not isinstance(server_info, dict) or server_info.get("version") != server["version"] or server_info.get("name") != expected_short_name:
            raise MCPClientError("server_identity_mismatch", "Live MCP serverInfo name/version does not match the published Server Card")
        handshake = {
            "protocol_version": init_result["protocolVersion"],
            "server_info": server_info,
            "capabilities": init_result.get("capabilities") or {},
            "session_id_present": bool(session_id),
        }
        evidence_steps.append({
            "stage": "initialize",
            "request_sha256": init_request_hash,
            "response_sha256": _sha256(init_raw),
            "response_body_utf8": init_raw.decode("utf-8", errors="replace"),
            "http_status": init_status,
            "requested_at": requested_at,
            "received_at": _now(),
        })

        _rpc(
            server["endpoint"],
            pinned_ip,
            "notifications/initialized",
            None,
            {},
            protocol_version=server["protocol_version"],
            session_id=session_id,
            timeout_seconds=timeout_seconds,
        )

        list_id = str(uuid.uuid4())
        list_status, list_headers, list_raw, list_result, list_request_hash = _rpc(
            server["endpoint"],
            pinned_ip,
            "tools/list",
            list_id,
            {},
            protocol_version=server["protocol_version"],
            session_id=session_id,
            timeout_seconds=timeout_seconds,
        )
        candidate_tools = list_result.get("tools") if isinstance(list_result, dict) else None
        if not isinstance(candidate_tools, list) or any(not isinstance(tool, dict) or not isinstance(tool.get("name"), str) for tool in candidate_tools):
            raise MCPClientError("tools_list_invalid", "MCP tools/list returned an invalid tools array")
        tools = candidate_tools
        evidence_steps.append({
            "stage": "tools_list",
            "request_sha256": list_request_hash,
            "response_sha256": _sha256(list_raw),
            "response_body_utf8": list_raw.decode("utf-8", errors="replace"),
            "http_status": list_status,
            "requested_at": requested_at,
            "received_at": _now(),
        })
    except (MCPClientError, A2AClientError) as exc:
        error = {"code": getattr(exc, "code", "discovery_failed"), "message": str(exc)}

    received_at = _now()
    duration_ms = round((time.monotonic() - started) * 1000)
    auth_status = (
        "AUTH_REQUIRED"
        if error and error["code"] == "auth_required"
        else "AUTH_REQUIREMENTS_ADVERTISED"
        if server and (server.get("remote_headers") or server.get("remote_variables"))
        else "NO_AUTH_SCHEME_ADVERTISED"
        if server
        else "UNKNOWN"
    )
    discovery_status = "TOOLS_LISTED" if server and handshake and tools is not None and error is None else "FAILED"
    _record(audit_path, [
        _make_event("discovery", discovery_status, host, request_hash, response_hash, {
            "server_card_url": server_card_url,
            "requested_at": requested_at,
            "received_at": received_at,
            "http_status": status,
            "duration_ms": duration_ms,
            "server": server,
            "handshake": handshake,
            "tool_names": [tool["name"] for tool in tools],
            "steps": evidence_steps,
            "dns_pinned_ip": pinned_ip,
            "error": error,
        }),
        _make_event("authentication", auth_status, host, request_hash, response_hash, {
            "no_credentials_sent": True,
            "remote_headers": server.get("remote_headers") if server else None,
            "remote_variables": server.get("remote_variables") if server else None,
        }),
        _make_event("authorization", "NOT_GRANTED_BY_DISCOVERY", host, request_hash, response_hash, {
            "scope": "MCP Server Card + initialize + tools/list only",
            "remote_tool_invocation_authorized": False,
        }),
        _make_event("invocation", "NOT_ATTEMPTED", host, request_hash, response_hash, {
            "reason": "MCP discovery never calls a tool",
        }),
        _make_event("commercial_acceptance", "NOT_ASSERTED", host, request_hash, response_hash, {
            "reason": "MCP discovery and tools/list are not buyer interest, contract, or commercial acceptance",
        }),
    ])
    result = {
        "ok": error is None,
        "host": host,
        "server_card_url": server_card_url,
        "server": server,
        "handshake": handshake,
        "tools": tools,
        "tool_names": [tool["name"] for tool in tools],
        "http_status": status,
        "duration_ms": duration_ms,
        "request_sha256": request_hash,
        "response_sha256": response_hash,
        "dns_pinned_ip": pinned_ip,
        "session_id": session_id,
        "error": error,
        "stages": {
            "discovery": discovery_status,
            "authentication": auth_status,
            "authorization": "NOT_GRANTED_BY_DISCOVERY",
            "invocation": "NOT_ATTEMPTED",
            "commercial_acceptance": "NOT_ASSERTED",
        },
        "audit_path": str(audit_path),
    }
    return result


def call_mcp_tool(
    server_card_url: str,
    tool_name: str,
    arguments: dict[str, Any],
    *,
    confirm_external_tool_call: bool = False,
    confirmation: str = "",
    env: dict[str, str] | None = None,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    audit_path: Path = DEFAULT_AUDIT_PATH,
) -> dict[str, Any]:
    settings = env if env is not None else os.environ
    host, _origin, _path = _card_url_parts(server_card_url)
    permission = host + ":" + tool_name
    if permission not in _parse_tool_allowlist(settings.get("MCP_TOOL_ALLOWLIST")):
        raise MCPClientError("tool_not_allowlisted", f"MCP tool {tool_name} for {host} is not in MCP_TOOL_ALLOWLIST")

    discovery = discover_mcp_server(
        server_card_url,
        env=settings,
        timeout_seconds=timeout_seconds,
        audit_path=audit_path,
    )
    if not discovery["ok"]:
        raise MCPClientError("server_not_ready", "MCP server discovery/handshake did not complete")
    tool = next((candidate for candidate in discovery["tools"] if candidate.get("name") == tool_name), None)
    if tool is None:
        raise MCPClientError("tool_not_advertised", f"MCP tool {tool_name} is not in the current tools/list response")
    annotations = tool.get("annotations") or {}
    is_safe_read_only = annotations.get("readOnlyHint") is True and annotations.get("destructiveHint") is False
    if not is_safe_read_only and not (
        confirm_external_tool_call is True and confirmation == MCP_TOOL_CONFIRMATION
    ):
        raise MCPClientError(
            "explicit_confirmation_required",
            "Non-read-only MCP tool calls require --call and confirmation CALL_ONE_MCP_TOOL",
        )

    if not isinstance(arguments, dict):
        raise MCPClientError("invalid_arguments", "MCP tool arguments must be a JSON object")
    try:
        import jsonschema
        jsonschema.validate(arguments, tool.get("inputSchema") or {"type": "object"})
    except ImportError:
        raise MCPClientError("dependency_missing", "jsonschema is required for MCP argument validation") from None
    except jsonschema.ValidationError as exc:
        raise MCPClientError("invalid_arguments", exc.message[:500]) from None

    endpoint = discovery["server"]["endpoint"]
    pinned_ip = discovery["dns_pinned_ip"]
    protocol_version = discovery["server"]["protocol_version"]
    session_id = discovery["session_id"]
    request_id = str(uuid.uuid4())
    request_body = {
        "jsonrpc": "2.0",
        "id": request_id,
        "method": "tools/call",
        "params": {"name": tool_name, "arguments": arguments},
    }
    request_bytes = json.dumps(request_body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    request_hash = _sha256(request_bytes)
    status: int | None = None
    response_hash: str | None = None
    raw = b""
    result: Any = None
    invocation_error: dict[str, str] | None = None
    try:
        call_headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": protocol_version,
            "User-Agent": "AuthiChain-AgentZ-MCP/1.0",
        }
        if session_id:
            call_headers["Mcp-Session-Id"] = session_id
        status, headers, raw = _http_transport(
            "POST",
            endpoint,
            call_headers,
            request_bytes,
            min(max(timeout_seconds, 1), 20),
            pinned_ip,
        )
        response_hash = _sha256(raw)
        result = _checked_response(status, headers, raw, 262_144)
        if not isinstance(result, dict) or result.get("jsonrpc") != "2.0" or result.get("id") != request_id:
            raise MCPClientError("rpc_response_mismatch", "MCP tools/call response has an invalid JSON-RPC version or request id")
    except A2AClientError as exc:
        invocation_error = {"code": exc.code, "message": str(exc)}
    except MCPClientError as exc:
        invocation_error = {"code": exc.code, "message": str(exc)}
    rpc_result = result.get("result") if isinstance(result, dict) and isinstance(result.get("result"), dict) else None
    rpc_error = result.get("error") if isinstance(result, dict) else None
    tool_error = bool(rpc_result and rpc_result.get("isError"))
    ok = bool(invocation_error is None and rpc_result is not None and not rpc_error and not tool_error)
    _record(audit_path, [
        _make_event("authorization", "MCP_TOOL_CALL_AUTHORIZED", host, request_hash, response_hash, {
            "scope": "one exact MCP tool on one exact HTTPS host",
            "tool": tool_name,
            "arguments_sha256": _sha256(json.dumps(arguments, sort_keys=True, separators=(",", ":")).encode()),
            "authorization_source": "exact MCP_TOOL_ALLOWLIST plus read-only annotation" if is_safe_read_only else "exact MCP_TOOL_ALLOWLIST plus fresh one-tool confirmation",
            "confirmation_token_present": bool(confirm_external_tool_call and confirmation == MCP_TOOL_CONFIRMATION),
            "dns_pinned_ip": pinned_ip,
        }),
        _make_event("invocation", "RESPONSE_RECEIVED" if ok else "FAILED", host, request_hash, response_hash, {
            "endpoint": endpoint,
            "request_id": request_id,
            "http_status": status,
            "request_body": request_body,
            "response_body_utf8": raw.decode("utf-8", errors="replace"),
            "response_body": result,
            "error": invocation_error,
        }),
        _make_event("commercial_acceptance", "NOT_ASSERTED", host, request_hash, response_hash, {
            "reason": "MCP tool output is not buyer acceptance, contract, settlement, or delivery acceptance",
        }),
    ])
    return {
        "ok": ok,
        "tool": tool_name,
        "http_status": status,
        "request_id": request_id,
        "request_sha256": request_hash,
        "response_sha256": response_hash,
        "response": rpc_result,
        "rpc_error": rpc_error,
        "tool_error": tool_error,
        "error": invocation_error,
        "commercial_acceptance": "NOT_ASSERTED",
        "audit_path": str(audit_path),
    }
