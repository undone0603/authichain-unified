"""Zero-spend A2A <-> MCP <-> x402 Bridge Adapter for AuthiChain / AgentZ.

Translates cleanly between:
- A2A v1.0 (`SendMessage`, `ROLE_USER`, `A2A-Version: 1.0`)
- A2A v0.3 (`message/send`, `role: "user"`)
- MCP JSON-RPC 2.0 (`tools/call`)
- `/.well-known/agent-hello?echo=...` handshakes

Includes read-only endpoint capability-gating with graceful
`route_pending_deploy` fallback on HTTP 404 responses.

Guardrails:
- Strictly $0 spend (read-only GET checks and dry_run=true only)
- Zero real private keys or API secrets
- Leaves AGENTZ_RUNTIME_HOLD = True intact
"""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass
from typing import Any, Callable, Dict, List, Optional, Tuple

AGENTZ_RUNTIME_HOLD: bool = True
DEFAULT_USER_AGENT: str = (
    "Mozilla/5.0 (compatible; Google-Agent; "
    "+https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"
)

A2A_V1_VERSION = "1.0"
A2A_V03_VERSION = "0.3"
MCP_PROTOCOL_VERSION = "2025-06-18"

DEFAULT_ENDPOINTS: Dict[str, str] = {
    "agent_card": "https://authichain.com/.well-known/agent-card.json",
    "agent_hello": "https://authichain.com/.well-known/agent-hello?echo={echo}",
    "x402_well_known": "https://authichain.com/.well-known/x402",
    "x402_dry_run": "https://authichain.com/api/x402?dry_run=true",
    "spam_to_a2a_board_draft": (
        "https://authichain.com/api/x402/spam-to-a2a-board-draft?dry_run=true"
    ),
}

FetcherFn = Callable[[str, int], Tuple[int, str]]


@dataclass(frozen=True)
class CapabilityStatus:
    name: str
    url: str
    http_status: Optional[int]
    state: str  # "live" | "route_pending_deploy" | "degraded" | "error"
    detail: str


def default_http_get(url: str, timeout: int = 10) -> Tuple[int, str]:
    """Read-only HTTP GET helper using stdlib urllib."""
    req = urllib.request.Request(
        url,
        headers={"User-Agent": DEFAULT_USER_AGENT, "Accept": "application/json"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return int(resp.status), resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace") if exc.fp else ""
        return int(exc.code), body


def build_agent_hello_url(
    base_url: str = "https://authichain.com",
    echo: str = "bridge-check-001",
) -> str:
    """Build a read-only `/.well-known/agent-hello?echo=...` handshake URL."""
    clean_base = base_url.rstrip("/")
    clean_echo = echo.strip()
    if not clean_echo:
        raise ValueError("echo nonce must be non-empty")
    return f"{clean_base}/.well-known/agent-hello?{urllib.parse.urlencode({'echo': clean_echo})}"


def validate_agent_hello_response(payload: Dict[str, Any], expected_echo: str) -> Dict[str, Any]:
    """Validate an `agent-hello` JSON response against the expected echo nonce."""
    nonce_echo = payload.get("nonce_echo")
    protocols = payload.get("protocols") if isinstance(payload.get("protocols"), dict) else {}
    return {
        "valid": bool(nonce_echo == expected_echo and payload.get("read_only") is True),
        "nonce_matched": nonce_echo == expected_echo,
        "read_only": payload.get("read_only") is True,
        "protocols": protocols,
        "a2a_v1_ready": str(protocols.get("a2a", "")).startswith("1."),
        "x402_v2_ready": str(protocols.get("x402", "")) == "2",
        "price_usd": payload.get("price_usd"),
    }


def a2a_v1_headers(extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    """Standard headers for A2A v1.0 JSON-RPC requests."""
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "A2A-Version": A2A_V1_VERSION,
    }
    if extra:
        headers.update(extra)
    return headers


def mcp_to_a2a_v1(
    tool_name: str,
    arguments: Dict[str, Any],
    summary_text: str,
    request_id: str = "req-1",
    message_id: str = "msg-1",
) -> Dict[str, Any]:
    """Translate an MCP tool call into an A2A v1.0 `SendMessage` request."""
    if not tool_name or not tool_name.strip():
        raise ValueError("tool_name must be non-empty")
    if not isinstance(arguments, dict):
        raise ValueError("arguments must be a dict")
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "method": "SendMessage",
        "params": {
            "message": {
                "messageId": message_id,
                "role": "ROLE_USER",
                "parts": [
                    {"text": summary_text},
                    {
                        "data": {
                            "protocol": "mcp-tool-call",
                            "mcpVersion": MCP_PROTOCOL_VERSION,
                            "tool": tool_name,
                            "arguments": arguments,
                        }
                    },
                ],
            },
            "configuration": {
                "acceptedOutputModes": ["application/json", "text/plain"],
            },
        },
    }


def a2a_v1_to_v03(v1_payload: Dict[str, Any]) -> Dict[str, Any]:
    """Downgrade an A2A v1.0 `SendMessage` payload to A2A v0.3 `message/send`."""
    if v1_payload.get("method") != "SendMessage":
        raise ValueError("Expected A2A v1.0 method 'SendMessage'")
    params = v1_payload.get("params", {})
    msg = params.get("message", {})
    role_map = {"ROLE_USER": "user", "ROLE_AGENT": "agent"}
    v03_role = role_map.get(msg.get("role", "ROLE_USER"), "user")
    v03_parts: List[Dict[str, Any]] = []
    for part in msg.get("parts", []):
        if "text" in part:
            v03_parts.append({"kind": "text", "text": part["text"]})
        elif "data" in part:
            v03_parts.append({"kind": "data", "data": part["data"]})
        else:
            v03_parts.append(dict(part))
    return {
        "jsonrpc": "2.0",
        "id": v1_payload.get("id", "req-1"),
        "method": "message/send",
        "params": {
            "message": {
                "messageId": msg.get("messageId", "msg-1"),
                "role": v03_role,
                "parts": v03_parts,
            },
            "configuration": params.get(
                "configuration",
                {"acceptedOutputModes": ["application/json", "text/plain"]},
            ),
        },
    }


def a2a_v03_to_v1(v03_payload: Dict[str, Any]) -> Dict[str, Any]:
    """Upgrade an A2A v0.3 `message/send` payload to A2A v1.0 `SendMessage`."""
    if v03_payload.get("method") != "message/send":
        raise ValueError("Expected A2A v0.3 method 'message/send'")
    params = v03_payload.get("params", {})
    msg = params.get("message", {})
    role_map = {"user": "ROLE_USER", "agent": "ROLE_AGENT"}
    v1_role = role_map.get(str(msg.get("role", "user")).lower(), "ROLE_USER")
    v1_parts: List[Dict[str, Any]] = []
    for part in msg.get("parts", []):
        kind = part.get("kind")
        if kind == "text" or ("text" in part and "kind" not in part):
            v1_parts.append({"text": part["text"]})
        elif kind == "data" or ("data" in part and "kind" not in part):
            v1_parts.append({"data": part["data"]})
        else:
            v1_parts.append({k: v for k, v in part.items() if k != "kind"})
    return {
        "jsonrpc": "2.0",
        "id": v03_payload.get("id", "req-1"),
        "method": "SendMessage",
        "params": {
            "message": {
                "messageId": msg.get("messageId", "msg-1"),
                "role": v1_role,
                "parts": v1_parts,
            },
            "configuration": params.get(
                "configuration",
                {"acceptedOutputModes": ["application/json", "text/plain"]},
            ),
        },
    }


def a2a_to_mcp_tool_call(a2a_payload: Dict[str, Any]) -> Dict[str, Any]:
    """Extract an MCP JSON-RPC `tools/call` payload from A2A v1.0 or v0.3."""
    parts = a2a_payload.get("params", {}).get("message", {}).get("parts", [])
    for part in parts:
        data = part.get("data") if isinstance(part, dict) else None
        if isinstance(data, dict) and data.get("protocol") == "mcp-tool-call":
            return {
                "jsonrpc": "2.0",
                "id": a2a_payload.get("id", "req-1"),
                "method": "tools/call",
                "params": {
                    "name": data["tool"],
                    "arguments": data.get("arguments", {}),
                },
            }
    raise ValueError("No embedded MCP tool call found in A2A message parts")


def check_capabilities(
    endpoints: Optional[Dict[str, str]] = None,
    echo: str = "bridge-smoke-2026",
    fetcher: FetcherFn = default_http_get,
    timeout: int = 10,
) -> Dict[str, Any]:
    """Run read-only capability gating across configured endpoints."""
    targets = dict(endpoints or DEFAULT_ENDPOINTS)
    results: Dict[str, Dict[str, Any]] = {}

    for name, raw_url in targets.items():
        url = raw_url.format(echo=urllib.parse.quote(echo, safe=""))
        try:
            status, body = fetcher(url, timeout)
            if status == 200:
                detail = "ok"
                if name == "agent_hello":
                    parsed = json.loads(body)
                    validation = validate_agent_hello_response(parsed, echo)
                    detail = (
                        f"nonce_matched={validation['nonce_matched']}, "
                        f"a2a_v1={validation['a2a_v1_ready']}, "
                        f"x402_v2={validation['x402_v2_ready']}"
                    )
                cap = CapabilityStatus(name=name, url=url, http_status=status, state="live", detail=detail)
            elif status == 404:
                cap = CapabilityStatus(
                    name=name,
                    url=url,
                    http_status=status,
                    state="route_pending_deploy",
                    detail="HTTP 404; route not yet live on production (fallback enabled)",
                )
            else:
                cap = CapabilityStatus(
                    name=name,
                    url=url,
                    http_status=status,
                    state="degraded",
                    detail=f"Unexpected HTTP {status}",
                )
        except Exception as exc:
            cap = CapabilityStatus(name=name, url=url, http_status=None, state="error", detail=str(exc))
        results[name] = asdict(cap)

    return {
        "runtime_hold": AGENTZ_RUNTIME_HOLD,
        "spend_usd": 0,
        "echo": echo,
        "capabilities": results,
    }


def route_with_fallback(
    capability_report: Dict[str, Any],
    preferred_name: str = "spam_to_a2a_board_draft",
    fallback_name: str = "x402_dry_run",
) -> Dict[str, Any]:
    """Select preferred endpoint if live, otherwise fall back cleanly."""
    caps = capability_report.get("capabilities", {})
    preferred = caps.get(preferred_name, {})
    fallback = caps.get(fallback_name, {})
    if preferred.get("state") == "live":
        return {
            "selected_route": preferred_name,
            "url": preferred.get("url"),
            "state": "live",
            "fallback_used": False,
        }
    return {
        "selected_route": fallback_name,
        "url": fallback.get("url"),
        "state": preferred.get("state", "route_pending_deploy"),
        "fallback_used": True,
        "reason": f"{preferred_name} returned {preferred.get('http_status')} ({preferred.get('state', 'unavailable')})",
    }


if __name__ == "__main__":
    report = check_capabilities()
    routing = route_with_fallback(report)
    print(json.dumps({"report": report, "routing": routing}, indent=2))
