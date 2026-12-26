"""No-network contract tests for AgentZ's guarded external MCP client."""
import json

import pytest

from agentz.integrations import mcp_client as mcp


HOST = "partner.example"
CARD_URL = "https://" + HOST + "/mcp/server-card"
CARD = {
    "$schema": "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    "name": "com.partner/partner",
    "version": "1.2.3",
    "remotes": [{
        "type": "streamable-http",
        "url": "https://" + HOST + "/mcp",
        "supportedProtocolVersions": ["2025-06-18", "2025-03-26"],
    }],
}
TOOLS = [
    {
        "name": "get_services",
        "annotations": {"readOnlyHint": True, "destructiveHint": False},
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "submit_purchase_order",
        "annotations": {"readOnlyHint": False, "destructiveHint": True},
        "inputSchema": {
            "type": "object",
            "required": ["purchase_order_id"],
            "properties": {"purchase_order_id": {"type": "string"}},
        },
    },
]


class FakeTransport:
    def __init__(self):
        self.calls = []

    def __call__(self, method, url, headers, body, timeout, pinned_ip):
        self.calls.append((method, url, headers, body, timeout, pinned_ip))
        if method == "GET":
            return 200, {"content-type": "application/mcp-server-card+json"}, json.dumps(CARD).encode()

        payload = json.loads(body)
        rpc_method = payload["method"]
        if rpc_method == "initialize":
            response = {
                "jsonrpc": "2.0",
                "id": payload["id"],
                "result": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "partner", "version": "1.2.3"},
                },
            }
            return 200, {"content-type": "application/json"}, json.dumps(response).encode()
        if rpc_method == "notifications/initialized":
            return 202, {}, b""
        if rpc_method == "tools/list":
            response = {"jsonrpc": "2.0", "id": payload["id"], "result": {"tools": TOOLS}}
            return 200, {"content-type": "application/json"}, json.dumps(response).encode()
        if rpc_method == "tools/call":
            response = {
                "jsonrpc": "2.0",
                "id": payload["id"],
                "result": {"content": [{"type": "text", "text": "ok"}]},
            }
            return 200, {"content-type": "application/json"}, json.dumps(response).encode()
        raise AssertionError("unexpected MCP method " + rpc_method)


def env():
    return {
        "MCP_ALLOWED_HOSTS": HOST,
        "MCP_TOOL_ALLOWLIST": HOST + ":get_services," + HOST + ":submit_purchase_order",
    }


def pin_origin(monkeypatch):
    import urllib.parse
    monkeypatch.setattr(
        mcp,
        "_validate_origin",
        lambda _origin, _settings: (urllib.parse.urlsplit("https://" + HOST), "93.184.216.34"),
    )


def test_discovery_fetches_card_initializes_and_lists_tools(monkeypatch, tmp_path):
    fake = FakeTransport()
    pin_origin(monkeypatch)
    monkeypatch.setattr(mcp, "_http_transport", fake)
    result = mcp.discover_mcp_server(
        CARD_URL,
        env=env(),
        audit_path=tmp_path / "events.jsonl",
    )
    assert result["ok"] is True
    assert result["server"]["name"] == "com.partner/partner"
    assert result["server"]["endpoint"] == "https://" + HOST + "/mcp"
    assert result["handshake"]["protocol_version"] == "2025-06-18"
    assert result["tool_names"] == ["get_services", "submit_purchase_order"]
    assert [call[0] for call in fake.calls] == ["GET", "POST", "POST", "POST"]
    assert fake.calls[1][2].get("MCP-Protocol-Version") is None
    assert fake.calls[2][2]["MCP-Protocol-Version"] == "2025-06-18"
    assert all(call[5] == "93.184.216.34" for call in fake.calls)


def test_discovery_requires_mcp_host_allowlist_before_network(monkeypatch, tmp_path):
    import urllib.parse

    fake = FakeTransport()

    def reject(_origin, _settings):
        raise mcp.A2AClientError("host_not_allowlisted", "host not allowed")

    monkeypatch.setattr(mcp, "_validate_origin", reject)
    monkeypatch.setattr(mcp, "_http_transport", fake)
    with pytest.raises(mcp.MCPClientError) as exc:
        mcp.discover_mcp_server(CARD_URL, env={}, audit_path=tmp_path / "events.jsonl")
    assert exc.value.code == "host_not_allowlisted"
    assert fake.calls == []


def test_mcp_tool_call_requires_exact_host_tool_allowlist_and_valid_arguments(monkeypatch, tmp_path):
    fake = FakeTransport()
    pin_origin(monkeypatch)
    monkeypatch.setattr(mcp, "_http_transport", fake)
    result = mcp.call_mcp_tool(
        CARD_URL,
        "get_services",
        {},
        env=env(),
        audit_path=tmp_path / "events.jsonl",
    )
    assert result["ok"] is True
    assert result["tool"] == "get_services"
    assert result["commercial_acceptance"] == "NOT_ASSERTED"
    assert [call[0] for call in fake.calls] == ["GET", "POST", "POST", "POST", "POST"]
    assert json.loads(fake.calls[-1][3])["method"] == "tools/call"

    before = len(fake.calls)
    with pytest.raises(mcp.MCPClientError) as exc:
        mcp.call_mcp_tool(
            CARD_URL,
            "not_allowlisted",
            {},
            env=env(),
            audit_path=tmp_path / "blocked.jsonl",
        )
    assert exc.value.code == "tool_not_allowlisted"
    assert len(fake.calls) == before


def test_non_read_only_mcp_tool_requires_fresh_one_call_confirmation(monkeypatch, tmp_path):
    fake = FakeTransport()
    pin_origin(monkeypatch)
    monkeypatch.setattr(mcp, "_http_transport", fake)
    with pytest.raises(mcp.MCPClientError) as exc:
        mcp.call_mcp_tool(
            CARD_URL,
            "submit_purchase_order",
            {"purchase_order_id": "PO-1"},
            env=env(),
            audit_path=tmp_path / "blocked.jsonl",
        )
    assert exc.value.code == "explicit_confirmation_required"
    assert [call[0] for call in fake.calls] == ["GET", "POST", "POST", "POST"]

    fake.calls.clear()
    result = mcp.call_mcp_tool(
        CARD_URL,
        "submit_purchase_order",
        {"purchase_order_id": "PO-1"},
        confirm_external_tool_call=True,
        confirmation=mcp.MCP_TOOL_CONFIRMATION,
        env=env(),
        audit_path=tmp_path / "authorized.jsonl",
    )
    assert result["ok"] is True
    assert [call[0] for call in fake.calls] == ["GET", "POST", "POST", "POST", "POST"]


def test_mcp_rejects_argument_schema_violation_before_tools_call(monkeypatch, tmp_path):
    fake = FakeTransport()
    pin_origin(monkeypatch)
    monkeypatch.setattr(mcp, "_http_transport", fake)
    with pytest.raises(mcp.MCPClientError) as exc:
        mcp.call_mcp_tool(
            CARD_URL,
            "submit_purchase_order",
            {},
            confirm_external_tool_call=True,
            confirmation=mcp.MCP_TOOL_CONFIRMATION,
            env=env(),
            audit_path=tmp_path / "invalid.jsonl",
        )
    assert exc.value.code == "invalid_arguments"
    assert [call[0] for call in fake.calls] == ["GET", "POST", "POST", "POST"]


def test_cli_parser_separates_mcp_discovery_from_one_tool_call():
    from agentz.cli import build_parser

    parser = build_parser()
    discover = parser.parse_args(["mcp", "discover", CARD_URL])
    call = parser.parse_args([
        "mcp", "call", CARD_URL,
        "--tool", "submit_purchase_order",
        "--arguments", '{"purchase_order_id":"PO-1"}',
        "--call",
        "--confirmation", "CALL_ONE_MCP_TOOL",
    ])
    assert discover.mcp_action == "discover"
    assert call.mcp_action == "call"
    assert call.call is True


def test_mcp_server_card_401_is_reported_as_auth_required(monkeypatch, tmp_path):
    import urllib.parse

    def transport(method, url, headers, body, timeout, pinned_ip):
        return 401, {"content-type": "application/json"}, b'{"error":"unauthorized"}'

    monkeypatch.setattr(
        mcp,
        "_validate_origin",
        lambda _origin, _settings: (urllib.parse.urlsplit("https://" + HOST), "93.184.216.34"),
    )
    monkeypatch.setattr(mcp, "_http_transport", transport)
    result = mcp.discover_mcp_server(
        CARD_URL,
        env=env(),
        audit_path=tmp_path / "auth-required.jsonl",
    )
    assert result["ok"] is False
    assert result["stages"]["authentication"] == "AUTH_REQUIRED"
    assert result["stages"]["invocation"] == "NOT_ATTEMPTED"
