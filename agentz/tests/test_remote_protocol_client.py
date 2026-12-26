"""No-network contract tests for the unified guarded remote protocol client."""
import pytest

from agentz.integrations import a2a_client, mcp_client, remote_protocol_client as remote


A2A_URL = "https://partner.example"
MCP_CARD_URL = "https://partner.example/.well-known/mcp/server-card.json"


def test_discover_dispatches_a2a_and_preserves_protocol_result(monkeypatch, tmp_path):
    calls = []

    def fake_discover(url, **kwargs):
        calls.append((url, kwargs))
        return {
            "ok": True,
            "agent": {"name": "Partner Agent"},
            "stages": {
                "discovery": "CARD_VALIDATED",
                "authorization": "NOT_GRANTED_BY_DISCOVERY",
                "invocation": "NOT_ATTEMPTED",
                "commercial_acceptance": "NOT_ASSERTED",
            },
        }

    monkeypatch.setattr(a2a_client, "discover_agent", fake_discover)
    client = remote.RemoteProtocolClient(
        env={"A2A_ALLOWED_HOSTS": "partner.example"},
        audit_path=tmp_path / "events.jsonl",
    )
    result = client.discover("A2A", A2A_URL)

    assert result["protocol"] == "a2a"
    assert result["ok"] is True
    assert result["stages"]["invocation"] == "NOT_ATTEMPTED"
    assert result["commercial_acceptance"] == "NOT_ASSERTED"
    assert calls[0][0] == A2A_URL
    assert calls[0][1]["env"]["A2A_ALLOWED_HOSTS"] == "partner.example"


def test_discover_dispatches_mcp_server_card(monkeypatch, tmp_path):
    calls = []

    def fake_discover(url, **kwargs):
        calls.append((url, kwargs))
        return {
            "ok": True,
            "server": {"name": "com.partner/server"},
            "tool_names": ["get_status"],
            "stages": {
                "discovery": "TOOLS_LISTED",
                "authorization": "NOT_GRANTED_BY_DISCOVERY",
                "invocation": "NOT_ATTEMPTED",
                "commercial_acceptance": "NOT_ASSERTED",
            },
        }

    monkeypatch.setattr(mcp_client, "discover_mcp_server", fake_discover)
    client = remote.RemoteProtocolClient(audit_path=tmp_path / "events.jsonl")
    result = client.discover("mcp", MCP_CARD_URL)

    assert result["protocol"] == "mcp"
    assert result["ok"] is True
    assert result["result"]["tool_names"] == ["get_status"]
    assert calls[0][0] == MCP_CARD_URL


def test_a2a_invocation_maps_skill_message_and_confirmation(monkeypatch, tmp_path):
    calls = []

    def fake_send(url, skill_id, message, **kwargs):
        calls.append((url, skill_id, message, kwargs))
        return {
            "ok": True,
            "accepted_by_agent": True,
            "task_completed": False,
            "commercial_acceptance": "NOT_ASSERTED",
            "audit_path": str(tmp_path / "events.jsonl"),
        }

    monkeypatch.setattr(a2a_client, "send_message", fake_send)
    client = remote.RemoteProtocolClient(audit_path=tmp_path / "events.jsonl")
    result = client.invoke(
        "a2a",
        A2A_URL,
        "supplier-review",
        {"message": "Please compare the fictional cases."},
        confirm=True,
        confirmation=a2a_client.CONFIRMATION_TOKEN,
    )

    assert result["ok"] is True
    assert result["operation"] == "SendMessage"
    assert result["operation_name"] == "supplier-review"
    assert result["commercial_acceptance"] == "NOT_ASSERTED"
    assert calls[0][0:3] == (A2A_URL, "supplier-review", "Please compare the fictional cases.")
    assert calls[0][3]["confirm_external_send"] is True
    assert calls[0][3]["confirmation"] == a2a_client.CONFIRMATION_TOKEN


def test_a2a_payload_is_narrow_and_rejected_before_network(monkeypatch, tmp_path):
    calls = []
    monkeypatch.setattr(
        a2a_client,
        "send_message",
        lambda *args, **kwargs: calls.append((args, kwargs)) or {"ok": True},
    )
    client = remote.RemoteProtocolClient(audit_path=tmp_path / "events.jsonl")

    with pytest.raises(remote.RemoteProtocolClientError) as exc:
        client.invoke("a2a", A2A_URL, "supplier-review", {"message": "hello", "metadata": {"x": 1}})

    assert exc.value.code == "invalid_payload"
    assert calls == []


def test_a2a_requires_one_message_confirmation(monkeypatch, tmp_path):
    calls = []

    def fake_send(*args, **kwargs):
        calls.append((args, kwargs))
        raise a2a_client.A2AClientError(
            "explicit_confirmation_required",
            "Outbound A2A requires explicit one-message confirmation",
        )

    monkeypatch.setattr(a2a_client, "send_message", fake_send)
    client = remote.RemoteProtocolClient(audit_path=tmp_path / "events.jsonl")

    with pytest.raises(remote.RemoteProtocolClientError) as exc:
        client.invoke("a2a", A2A_URL, "supplier-review", {"message": "hello"})

    assert exc.value.code == "explicit_confirmation_required"
    assert calls[0][1]["confirm_external_send"] is False


def test_mcp_invocation_maps_tool_arguments_and_confirmation(monkeypatch, tmp_path):
    calls = []

    def fake_call(url, tool_name, arguments, **kwargs):
        calls.append((url, tool_name, arguments, kwargs))
        return {
            "ok": True,
            "tool": tool_name,
            "commercial_acceptance": "NOT_ASSERTED",
            "audit_path": str(tmp_path / "events.jsonl"),
        }

    monkeypatch.setattr(mcp_client, "call_mcp_tool", fake_call)
    client = remote.RemoteProtocolClient(audit_path=tmp_path / "events.jsonl")
    args = {"request": "compare"}
    result = client.invoke(
        "mcp",
        MCP_CARD_URL,
        "review_supplier_demo",
        args,
        confirm=True,
        confirmation=mcp_client.MCP_TOOL_CONFIRMATION,
    )

    assert result["ok"] is True
    assert result["operation"] == "tools/call"
    assert calls[0][0:3] == (MCP_CARD_URL, "review_supplier_demo", args)
    assert calls[0][3]["confirm_external_tool_call"] is True
    assert calls[0][3]["confirmation"] == mcp_client.MCP_TOOL_CONFIRMATION


def test_mcp_native_policy_error_is_preserved(monkeypatch, tmp_path):
    def fake_call(*args, **kwargs):
        raise mcp_client.MCPClientError("tool_not_allowlisted", "tool is not allowlisted")

    monkeypatch.setattr(mcp_client, "call_mcp_tool", fake_call)
    client = remote.RemoteProtocolClient(audit_path=tmp_path / "events.jsonl")

    with pytest.raises(remote.RemoteProtocolClientError) as exc:
        client.invoke("mcp", MCP_CARD_URL, "delete_all", {}, confirm=True)

    assert exc.value.code == "tool_not_allowlisted"


@pytest.mark.parametrize("protocol", ["http", "", "jsonrpc", None])
def test_unsupported_protocol_is_rejected(protocol, tmp_path):
    client = remote.RemoteProtocolClient(audit_path=tmp_path / "events.jsonl")
    with pytest.raises(remote.RemoteProtocolClientError) as exc:
        client.discover(protocol, A2A_URL)
    assert exc.value.code == "protocol_unsupported"


def test_invalid_arguments_are_rejected_without_invocation(tmp_path):
    client = remote.RemoteProtocolClient(audit_path=tmp_path / "events.jsonl")

    with pytest.raises(remote.RemoteProtocolClientError) as exc:
        client.invoke("mcp", MCP_CARD_URL, "get_status", ["not", "an", "object"])  # type: ignore[arg-type]

    assert exc.value.code == "invalid_payload"


def test_generic_remote_cli_parser():
    from agentz.cli import build_parser

    parser = build_parser()
    discover = parser.parse_args(["remote", "discover", "a2a", A2A_URL])
    invoke = parser.parse_args([
        "remote", "invoke", "mcp", MCP_CARD_URL, "review_supplier_demo",
        "--payload", '{"request":"compare"}',
    ])

    assert discover.command == "remote"
    assert discover.remote_action == "discover"
    assert discover.protocol == "a2a"
    assert invoke.remote_action == "invoke"
    assert invoke.operation == "review_supplier_demo"
    assert invoke.payload == '{"request":"compare"}'


def test_generic_external_post_cli_parser():
    from agentz.cli import build_parser

    parser = build_parser()
    args = parser.parse_args([
        "remote", "post", "https://api.example.test/v1/check",
        "--body-file", "request.bin",
        "--headers-file", "headers.json",
        "--evidence-dir", "evidence/post-001",
        "--send",
        "--confirmation", "POST_ONE_HTTPS_REQUEST",
    ])

    assert args.command == "remote"
    assert args.remote_action == "post"
    assert args.url == "https://api.example.test/v1/check"
    assert args.send is True
