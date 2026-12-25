"""Registry-gated adapters for AuthiChain capabilities.

Hosted MCP tools require live read-only annotations and schema validation.
The one local exception is the bounded, permission-sandboxed signature verifier:
it accepts only record/anchor/expected_subject and never calls /scan, Supabase,
or the QRON reward path. Other host-executable capabilities remain disabled.
"""
from __future__ import annotations

import asyncio
import json
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

import yaml

from agentz.core.capability_policy import decide

REGISTRY_PATH = Path(__file__).resolve().parents[1] / "capabilities" / "registry.yaml"
STATUSES = frozenset({"AVAILABLE", "INTEGRATION_READY", "PARTIAL", "BLOCKED", "PROPOSED"})
REQUIRED_FIELDS = ("id", "name", "purpose", "source", "entrypoint", "risk",
                   "policy_capability", "status", "agentz_executable")
MAX_ATTEMPTS = 3
DEFAULT_TIMEOUT_S = 15.0
MAX_RESPONSE_BYTES = 8 * 1024 * 1024
MAX_SSE_LINE_BYTES = MAX_RESPONSE_BYTES

# A transport takes a JSON-RPC payload and returns (http_status, parsed_body).
Transport = Callable[[dict[str, Any]], tuple[int, Any]]


class CapabilityError(Exception):
    """Structured refusal or failure. `code` is stable for callers and tests."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code

    def as_dict(self) -> dict[str, str]:
        return {"error": self.code, "message": str(self)}


@dataclass(frozen=True)
class Registry:
    endpoint: str
    revision: str
    capabilities: dict[str, dict[str, Any]] = field(default_factory=dict)

    def by_tool(self) -> dict[str, dict[str, Any]]:
        return {c["entrypoint"]["tool"]: c for c in self.capabilities.values()
                if c["entrypoint"].get("adapter") == "mcp"}


def load_registry(path: Path = REGISTRY_PATH) -> Registry:
    """Load and validate the registry. Invalid entries fail loudly, never silently."""
    data = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict) or data.get("schema_version") != 1:
        raise CapabilityError("registry_invalid", "unsupported registry schema_version")
    caps: dict[str, dict[str, Any]] = {}
    for entry in data.get("capabilities") or []:
        missing = [f for f in REQUIRED_FIELDS if f not in entry]
        if missing:
            raise CapabilityError("registry_invalid", f"{entry.get('id')}: missing {missing}")
        cid = entry["id"]
        if cid in caps:
            raise CapabilityError("registry_invalid", f"duplicate capability id {cid}")
        if entry["status"] not in STATUSES:
            raise CapabilityError("registry_invalid", f"{cid}: bad status {entry['status']}")
        if entry["agentz_executable"]:
            adapter = entry["entrypoint"].get("adapter")
            if entry["status"] != "AVAILABLE":
                raise CapabilityError(
                    "registry_invalid",
                    f"{cid}: executable entries must be AVAILABLE")
            if adapter == "local_signature":
                # Explicit, one-function exception. Never generalize this to
                # REST routes (notably POST /scan) or other host executables.
                safe_local_signature = (
                    cid == "agentz.scan.local_signature"
                    and entry["entrypoint"].get("function") == "check_scan_signature"
                    and entry.get("isolation") == "node_permission_model"
                    and entry["risk"] == "host_executable_verifier"
                    and entry["policy_capability"] == "test_isolated"
                )
                if not safe_local_signature:
                    raise CapabilityError(
                        "registry_invalid",
                        f"{cid}: local_signature requires the fixed isolated verifier contract")
                if not decide(entry["policy_capability"], isolated=True).allowed:
                    raise CapabilityError(
                        "registry_invalid",
                        f"{cid}: isolated policy capability is not allowed")
            else:
                if entry["risk"] != "read_only":
                    raise CapabilityError(
                        "registry_invalid",
                        f"{cid}: only read_only entries or the fixed local_signature adapter may execute")
                if not decide(entry["policy_capability"]).allowed:
                    raise CapabilityError(
                        "registry_invalid",
                        f"{cid}: policy capability {entry['policy_capability']} is governed")
        if entry["status"] == "BLOCKED" and not entry.get("blocker"):
            raise CapabilityError("registry_invalid", f"{cid}: BLOCKED needs a blocker")
        caps[cid] = entry
    return Registry(endpoint=data["hosted_mcp_endpoint"],
                    revision=data["baseline_revision"], capabilities=caps)


def _decode_utf8_line(raw: bytearray) -> str:
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        raise CapabilityError(
            "upstream_invalid_response", "SSE response contains invalid UTF-8") from None


def _iter_sse_lines(chunks: Any, max_line_bytes: int = MAX_SSE_LINE_BYTES):
    """Yield UTF-8 SSE lines from arbitrary byte chunks, preserving split code points.

    CR, LF and CRLF are line endings. Delimiters are recognized at the byte level;
    UTF-8 decoding happens only after a complete line is assembled, so a multi-byte
    character split over network chunks is never decoded prematurely.
    """
    line = bytearray()
    skip_lf = False
    for chunk in chunks:
        if not isinstance(chunk, (bytes, bytearray, memoryview)):
            raise CapabilityError(
                "upstream_invalid_response", "SSE transport yielded a non-byte chunk")
        for value in chunk:
            if skip_lf:
                skip_lf = False
                if value == 0x0A:  # LF completing a CRLF split across chunks
                    continue
            if value in (0x0A, 0x0D):
                yield _decode_utf8_line(line)
                line.clear()
                skip_lf = value == 0x0D
            else:
                line.append(value)
                if len(line) > max_line_bytes:
                    raise CapabilityError(
                        "upstream_invalid_response", "SSE line exceeds the response size limit")
    if line:
        yield _decode_utf8_line(line)


def _parse_sse_jsonrpc(chunks: Any, request_id: Any,
                       max_response_bytes: int = MAX_RESPONSE_BYTES) -> dict[str, Any]:
    """Return the SSE JSON-RPC message matching request_id, within a strict byte bound."""
    total_bytes = 0

    def bounded_chunks():
        nonlocal total_bytes
        for chunk in chunks:
            total_bytes += len(chunk)
            if total_bytes > max_response_bytes:
                raise CapabilityError(
                    "upstream_invalid_response", "SSE response exceeds the size limit")
            yield chunk

    event_name = ""
    data_lines: list[str] = []
    first_line = True

    def dispatch() -> dict[str, Any] | None:
        nonlocal event_name, data_lines
        name = event_name or "message"
        raw_data = "\n".join(data_lines)
        event_name = ""
        data_lines = []
        if not raw_data or name != "message":
            return None
        try:
            message = json.loads(raw_data)
        except (TypeError, ValueError):
            raise CapabilityError(
                "upstream_invalid_response", "SSE message event does not contain valid JSON") from None
        if not isinstance(message, dict):
            raise CapabilityError(
                "upstream_invalid_response", "SSE message event is not a JSON-RPC object")
        # Notifications and events for other requests may precede the response on
        # the same stream. Ignore them and return only this POST's matching response.
        if message.get("id") != request_id:
            return None
        if "result" not in message and "error" not in message:
            raise CapabilityError(
                "upstream_invalid_response", "matching SSE message is not a JSON-RPC response")
        return message

    for line in _iter_sse_lines(bounded_chunks()):
        if first_line:
            first_line = False
            if line.startswith("\ufeff"):
                line = line[1:]  # optional UTF-8 BOM at the start of an event stream
        if line == "":
            message = dispatch()
            if message is not None:
                return message
            continue
        if line.startswith(":"):
            continue  # SSE comment / keep-alive
        field, separator, value = line.partition(":")
        if separator and value.startswith(" "):
            value = value[1:]
        if field == "event":
            event_name = value
        elif field == "data":
            data_lines.append(value)

    # SSE dispatches only on a blank line. Pending fields at EOF are an
    # incomplete event and must be discarded rather than accepted as a response.
    raise CapabilityError(
        "upstream_invalid_response", "SSE stream ended without this request's JSON-RPC response")


def _read_bounded_body(chunks: Any, max_bytes: int = MAX_RESPONSE_BYTES) -> bytes:
    body = bytearray()
    for chunk in chunks:
        body.extend(chunk)
        if len(body) > max_bytes:
            raise CapabilityError(
                "upstream_invalid_response", "JSON response exceeds the size limit")
    return bytes(body)


def _decode_mcp_http_response(response: Any, request_id: Any) -> Any:
    media_type = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if media_type == "text/event-stream":
        return _parse_sse_jsonrpc(response.iter_bytes(), request_id)
    if media_type == "application/json" or media_type.endswith("+json"):
        raw = _read_bounded_body(response.iter_bytes())
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise CapabilityError(
                "upstream_invalid_response", "HTTP JSON response is not valid UTF-8 JSON") from None
    return None


def httpx_transport(endpoint: str, timeout: float = DEFAULT_TIMEOUT_S) -> Transport:
    import httpx

    def send(payload: dict[str, Any]) -> tuple[int, Any]:
        # Stream the body so SSE responses can be bounded and closed as soon as the
        # matching JSON-RPC response arrives. httpx decodes transfer/content encoding;
        # the parser below handles UTF-8 and SSE line framing itself.
        with httpx.stream(
            "POST", endpoint, json=payload, timeout=timeout,
            headers={"accept": "application/json, text/event-stream",
                     "user-agent": "agentz-capability-client/1"},
        ) as response:
            # Preserve the client's bounded retry policy for throttling and server errors.
            if response.status_code != 200:
                return response.status_code, None
            body = _decode_mcp_http_response(response, payload.get("id"))
            return response.status_code, body

    return send



class HostedMCPClient:
    def __init__(self, registry: Registry, transport: Transport | None = None,
                 sleep: Callable[[float], None] = time.sleep):
        self.registry = registry
        self.transport = transport or httpx_transport(registry.endpoint)
        self.sleep = sleep
        self._tools: dict[str, dict[str, Any]] | None = None

    def _rpc(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        payload = {"jsonrpc": "2.0", "id": str(uuid.uuid4()), "method": method,
                   "params": params or {}}
        last = "no attempt made"
        for attempt in range(MAX_ATTEMPTS):
            try:
                status, body = self.transport(payload)
            except CapabilityError:
                raise
            except Exception as exc:  # network error: retry; every call here is read-only
                last = f"transport error: {type(exc).__name__}"
            else:
                if status >= 500 or status == 429:
                    last = f"http {status}"
                elif status != 200 or not isinstance(body, dict):
                    raise CapabilityError("upstream_rejected", f"http {status}")
                elif "error" in body:
                    err = body["error"] or {}
                    raise CapabilityError("rpc_error", str(err.get("message", err))[:300])
                else:
                    return body.get("result") or {}
            if attempt < MAX_ATTEMPTS - 1:
                self.sleep(0.5 * 2 ** attempt)
        raise CapabilityError("upstream_unavailable", last)

    def discover(self, refresh: bool = False) -> dict[str, dict[str, Any]]:
        if self._tools is None or refresh:
            tools = self._rpc("tools/list").get("tools") or []
            self._tools = {t["name"]: t for t in tools if isinstance(t, dict) and "name" in t}
        return self._tools

    def drift(self) -> dict[str, list[str]]:
        """Compare the live tool list with the registry. Empty lists mean no drift."""
        live = self.discover()
        registered = self.registry.by_tool()
        unsafe = []
        for name, cap in registered.items():
            if cap["agentz_executable"] and name in live and not _read_only(live[name]):
                unsafe.append(name)
        return {
            "unregistered_live_tools": sorted(set(live) - set(registered)),
            "registered_but_not_live": sorted(set(registered) - set(live)),
            "executable_but_live_not_read_only": sorted(unsafe),
        }

    def call(self, capability_id: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
        arguments = arguments or {}
        cap = self.registry.capabilities.get(capability_id)
        if cap is None:
            raise CapabilityError("unknown_capability", capability_id)
        if cap["entrypoint"].get("adapter") != "mcp":
            raise CapabilityError("wrong_adapter", f"{capability_id} is not a hosted MCP tool")
        if not cap["agentz_executable"] or cap["status"] != "AVAILABLE":
            raise CapabilityError(
                "not_executable", cap.get("blocker") or f"status {cap['status']}")
        decision = decide(cap["policy_capability"])
        if not decision.allowed:
            raise CapabilityError("policy_refused", decision.reason)
        tool_name = cap["entrypoint"]["tool"]
        tool = self.discover().get(tool_name)
        if tool is None:
            raise CapabilityError("not_live", f"{tool_name} is not in the live tool list")
        if not _read_only(tool):
            raise CapabilityError("live_not_read_only",
                                  f"{tool_name} live annotations are not read-only")
        _validate(tool.get("inputSchema") or {"type": "object"}, arguments)

        started = time.monotonic()
        result = self._rpc("tools/call", {"name": tool_name, "arguments": arguments})
        return {
            "capability_id": capability_id,
            "tool": tool_name,
            "ok": not result.get("isError", False),
            "result": _content(result),
            "endpoint": self.registry.endpoint,
            "registry_revision": self.registry.revision,
            "elapsed_ms": round((time.monotonic() - started) * 1000),
        }


class LocalSignatureClient:
    """Invoke only the isolated local record-signature check; never POST /scan."""

    MAX_ARGUMENT_BYTES = 256 * 1024
    ARGUMENT_SCHEMA = {
        "type": "object",
        "required": ["record", "expected_subject"],
        "additionalProperties": False,
        "properties": {
            "record": {"type": ["object", "null"]},
            "anchor": {"type": ["object", "null"]},
            "expected_subject": {"type": ["string", "null"], "maxLength": 2048},
        },
    }

    def __init__(self, registry: Registry):
        self.registry = registry

    def validate(self, capability_id: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
        arguments = arguments or {}
        cap = self.registry.capabilities.get(capability_id)
        if cap is None:
            raise CapabilityError("unknown_capability", capability_id)
        entrypoint = cap.get("entrypoint") or {}
        if entrypoint.get("adapter") != "local_signature":
            raise CapabilityError("wrong_adapter", f"{capability_id} is not a local signature capability")
        if not cap.get("agentz_executable") or cap.get("status") != "AVAILABLE":
            raise CapabilityError("not_executable", cap.get("blocker") or f"status {cap.get('status')}")
        if (
            capability_id != "agentz.scan.local_signature"
            or entrypoint.get("function") != "check_scan_signature"
            or cap.get("isolation") != "node_permission_model"
            or cap.get("risk") != "host_executable_verifier"
            or cap.get("policy_capability") != "test_isolated"
        ):
            raise CapabilityError("registry_invalid", "local verifier contract does not match the fixed adapter")
        decision = decide(cap["policy_capability"], isolated=True)
        if not decision.allowed:
            raise CapabilityError("policy_refused", decision.reason)
        _validate(self.ARGUMENT_SCHEMA, arguments)
        try:
            encoded = json.dumps(arguments, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        except (TypeError, ValueError, UnicodeError):
            raise CapabilityError("invalid_arguments", "arguments must be UTF-8 JSON-compatible") from None
        if len(encoded) > self.MAX_ARGUMENT_BYTES:
            raise CapabilityError("invalid_arguments", "local verifier arguments exceed 256 KiB")
        return arguments

    async def acall(self, capability_id: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
        arguments = self.validate(capability_id, arguments)
        started = time.monotonic()
        try:
            from agentz.core.signature import check_scan_signature
            result = await check_scan_signature(
                arguments["record"],
                arguments.get("anchor"),
                arguments["expected_subject"],
            )
        except Exception as exc:
            raise CapabilityError(
                "local_execution_failed",
                f"local verifier failed ({type(exc).__name__})",
            ) from None
        return {
            "capability_id": capability_id,
            "adapter": "local_signature",
            "function": "check_scan_signature",
            "ok": True,
            "result": result,
            "registry_revision": self.registry.revision,
            "elapsed_ms": round((time.monotonic() - started) * 1000),
        }

    def call(self, capability_id: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            return asyncio.run(self.acall(capability_id, arguments))
        raise CapabilityError(
            "local_execution_unavailable",
            "use acall() when already inside an async execution context",
        )


AGENT_CARD_URL = "https://authichain.com/.well-known/agent-card.json"
AGENT_CARD_REQUIRED = ("name", "url", "version", "skills")


def summarize_agent_card(card: Any, mcp_endpoint: str) -> dict[str, Any]:
    """Check an A2A agent card's basic shape and cross-check it with the registry.

    Read-only discovery. It never invokes a skill; the published skills are paid.
    """
    if not isinstance(card, dict):
        raise CapabilityError("agent_card_invalid", "agent card is not a JSON object")
    missing = [k for k in AGENT_CARD_REQUIRED if k not in card]
    skills = card.get("skills") if isinstance(card.get("skills"), list) else []
    interfaces = [i for i in (card.get("additionalInterfaces") or [])
                  + (card.get("supportedInterfaces") or []) if isinstance(i, dict)]
    urls = sorted({i.get("url") for i in interfaces if i.get("url")})
    return {
        "name": card.get("name"),
        "version": card.get("version"),
        "a2a_url": card.get("url"),
        "missing_fields": missing,
        "skills": [s.get("id") for s in skills if isinstance(s, dict)],
        "interface_urls": urls,
        "advertises_registry_mcp_endpoint": mcp_endpoint in urls,
        "x402_declared": "x402" in card,
        "valid": not missing,
    }


def fetch_agent_card(url: str = AGENT_CARD_URL, timeout: float = DEFAULT_TIMEOUT_S) -> Any:
    import httpx

    try:
        resp = httpx.get(url, timeout=timeout, headers={"accept": "application/json"})
    except httpx.HTTPError as exc:
        raise CapabilityError("upstream_unavailable", type(exc).__name__) from None
    if resp.status_code != 200:
        raise CapabilityError("upstream_rejected", f"http {resp.status_code}")
    try:
        return resp.json()
    except ValueError:
        raise CapabilityError("agent_card_invalid", "response is not JSON") from None


def _read_only(tool: dict[str, Any]) -> bool:
    ann = tool.get("annotations") or {}
    return ann.get("readOnlyHint") is True and ann.get("destructiveHint") is False


def _validate(schema: dict[str, Any], arguments: dict[str, Any]) -> None:
    import jsonschema

    try:
        jsonschema.validate(arguments, schema)
    except jsonschema.ValidationError as exc:
        raise CapabilityError("invalid_arguments", exc.message[:300]) from None


def _content(result: dict[str, Any]) -> Any:
    """Return parsed JSON from text content when it is JSON, otherwise the raw content."""
    parts = result.get("content") or []
    texts = [p.get("text", "") for p in parts if isinstance(p, dict) and p.get("type") == "text"]
    if len(texts) == 1:
        try:
            return json.loads(texts[0])
        except ValueError:
            return texts[0]
    return parts


def cli_capabilities(action: str, *, capability_id: str | None = None,
                     args_json: str | None = None, status: str | None = None) -> int:
    try:
        registry = load_registry()
        if action == "list":
            rows = [c for c in registry.capabilities.values()
                    if status is None or c["status"] == status]
            for c in rows:
                flag = "exec" if c["agentz_executable"] else "-"
                print(f"{c['status']:<18} {flag:<5} {c['id']:<36} {c['name']}")
            return 0
        if action == "agent-card":
            print(json.dumps(summarize_agent_card(fetch_agent_card(), registry.endpoint),
                             indent=2))
            return 0
        if action == "discover":
            client = HostedMCPClient(registry)
            print(json.dumps({"live_tools": sorted(client.discover()),
                              "drift": client.drift()}, indent=2))
            return 0
        if action == "call":
            arguments = json.loads(args_json) if args_json else {}
            if not isinstance(arguments, dict):
                raise CapabilityError("invalid_arguments", "--args must be a JSON object")
            target = registry.capabilities.get(capability_id or "")
            adapter = (target or {}).get("entrypoint", {}).get("adapter")
            if adapter == "local_signature":
                result = LocalSignatureClient(registry).call(capability_id or "", arguments)
            else:
                result = HostedMCPClient(registry).call(capability_id or "", arguments)
            print(json.dumps(result, indent=2))
            return 0
        raise CapabilityError("unknown_action", action)
    except CapabilityError as exc:
        print(json.dumps(exc.as_dict()))
        return 2
    except json.JSONDecodeError as exc:
        print(json.dumps({"error": "invalid_arguments", "message": str(exc)}))
        return 2
