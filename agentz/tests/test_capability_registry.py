"""Contract tests for the AgentZ capability registry and hosted MCP adapter.

No network, no credentials: the transport is a fake that records payloads.
"""
import json

import pytest
import yaml

from agentz.integrations import authichain_mcp as m

READ_ONLY = {"readOnlyHint": True, "destructiveHint": False}


def live_tools():
    return [
        {"name": "get_pricing", "annotations": READ_ONLY,
         "inputSchema": {"type": "object", "properties": {}}},
        {"name": "dpp_readiness_check", "annotations": READ_ONLY,
         "inputSchema": {"type": "object", "required": ["category"],
                         "properties": {"category": {"type": "string"}}}},
        {"name": "query_provenance", "annotations": READ_ONLY,
         "inputSchema": {"type": "object", "required": ["assetId"],
                         "properties": {"assetId": {"type": "string"}}}},
        {"name": "verify", "annotations": {"readOnlyHint": False, "destructiveHint": True},
         "inputSchema": {"type": "object"}},
    ]


class FakeTransport:
    def __init__(self, tools=None, call_result=None, failures=0, status=200):
        self.tools = tools if tools is not None else live_tools()
        self.call_result = call_result or {
            "content": [{"type": "text", "text": json.dumps({"score": 0})}]}
        self.failures = failures
        self.status = status
        self.payloads = []

    def __call__(self, payload):
        self.payloads.append(payload)
        if self.failures:
            self.failures -= 1
            raise ConnectionError("boom")
        if payload["method"] == "tools/list":
            return self.status, {"jsonrpc": "2.0", "id": payload["id"],
                                 "result": {"tools": self.tools}}
        return self.status, {"jsonrpc": "2.0", "id": payload["id"], "result": self.call_result}

    def calls(self):
        return [p for p in self.payloads if p["method"] == "tools/call"]


@pytest.fixture
def registry():
    return m.load_registry()


def client(registry, transport):
    return m.HostedMCPClient(registry, transport=transport, sleep=lambda _s: None)


def test_shipped_registry_loads_and_is_consistent(registry):
    assert registry.endpoint == "https://authichain.com/mcp"
    executable = {c["id"] for c in registry.capabilities.values() if c["agentz_executable"]}
    assert "authichain.mcp.dpp_readiness_check" in executable
    for c in registry.capabilities.values():
        if c["risk"] == "financial":
            assert c["agentz_executable"] is False, c["id"]
        if c["risk"] == "host_executable_verifier" and c["id"] != "agentz.scan.local_signature":
            assert c["agentz_executable"] is False, c["id"]
    local = registry.capabilities["agentz.scan.local_signature"]
    assert local["status"] == "AVAILABLE"
    assert local["agentz_executable"] is True
    assert local["entrypoint"] == {
        "adapter": "local_signature",
        "function": "check_scan_signature",
    }
    assert local["isolation"] == "node_permission_model"
    assert registry.capabilities["authichain.mcp.verify"]["status"] == "BLOCKED"
    assert registry.capabilities["agentz.ard.discovery_search"]["status"] == "INTEGRATION_READY"
    assert registry.capabilities["agentz.ard.discovery_search"]["agentz_executable"] is False
    assert registry.capabilities["agentz.a2a.one_message_send"]["status"] == "BLOCKED"
    assert registry.capabilities["agentz.a2a.one_message_send"]["agentz_executable"] is False
    assert registry.capabilities["agentz.mcp.external_server_discovery"]["status"] == "INTEGRATION_READY"
    assert registry.capabilities["agentz.mcp.one_tool_call"]["status"] == "BLOCKED"


def write(tmp_path, entries):
    doc = {"schema_version": 1, "registry_version": 1, "baseline_revision": "x",
           "hosted_mcp_endpoint": "https://example.invalid/mcp", "capabilities": entries}
    p = tmp_path / "r.yaml"
    p.write_text(yaml.safe_dump(doc))
    return p


def entry(**over):
    e = {"id": "a", "name": "n", "purpose": "p", "source": "s",
         "entrypoint": {"adapter": "mcp", "tool": "get_pricing"}, "risk": "read_only",
         "policy_capability": "research", "status": "AVAILABLE", "agentz_executable": True}
    e.update(over)
    return e


@pytest.mark.parametrize("bad", [
    [entry(status="PARTIAL")],                                  # executable but not AVAILABLE
    [entry(risk="financial")],                                  # executable but not read_only
    [entry(policy_capability="payment")],                       # governed capability
    [entry(), entry()],                                         # duplicate id
    [entry(status="NOPE", agentz_executable=False)],            # unknown status
    [entry(status="BLOCKED", agentz_executable=False)],         # BLOCKED without blocker
    [entry(risk="host_executable_verifier")],                    # host-executable without fixed local adapter
])
def test_invalid_registries_fail_closed(tmp_path, bad):
    with pytest.raises(m.CapabilityError) as exc:
        m.load_registry(write(tmp_path, bad))
    assert exc.value.code == "registry_invalid"


def local_signature_entry(**over):
    return {
        "id": "agentz.scan.local_signature",
        "name": "Local signature",
        "purpose": "Verify input locally",
        "source": "agentz/core/signature.py",
        "entrypoint": {"adapter": "local_signature", "function": "check_scan_signature"},
        "isolation": "node_permission_model",
        "risk": "host_executable_verifier",
        "policy_capability": "test_isolated",
        "status": "AVAILABLE",
        "agentz_executable": True,
    } | over


@pytest.mark.parametrize("override", [
    {"entrypoint": {"adapter": "rest", "route": "POST /scan"}},
    {"entrypoint": {"adapter": "local_signature", "function": "other"}},
    {"isolation": "none"},
    {"risk": "read_only"},
    {"policy_capability": "research"},
    {"status": "INTEGRATION_READY"},
])
def test_local_signature_registry_exception_is_narrow(tmp_path, override):
    with pytest.raises(m.CapabilityError) as exc:
        m.load_registry(write(tmp_path, [local_signature_entry(**override)]))
    assert exc.value.code == "registry_invalid"


def test_local_signature_registry_exception_accepts_fixed_contract(tmp_path):
    reg = m.load_registry(write(tmp_path, [local_signature_entry()]))
    client = m.LocalSignatureClient(reg)
    assert client.registry.capabilities["agentz.scan.local_signature"]["agentz_executable"] is True


def test_local_signature_adapter_calls_only_signature_function(monkeypatch, tmp_path):
    reg = m.load_registry(write(tmp_path, [local_signature_entry()]))
    observed = {}

    async def fake_check(record, anchor, expected_subject):
        observed.update({"record": record, "anchor": anchor, "expected_subject": expected_subject})
        return {"signature_valid": False, "reason": "signature_invalid", "verdict": "invalid"}

    import agentz.core.signature as signature_module
    monkeypatch.setattr(signature_module, "check_scan_signature", fake_check)

    result = m.LocalSignatureClient(reg).call(
        "agentz.scan.local_signature",
        {"record": {"proof": {}}, "anchor": None, "expected_subject": "urn:test:one"},
    )
    assert observed == {
        "record": {"proof": {}},
        "anchor": None,
        "expected_subject": "urn:test:one",
    }
    assert result["ok"] is True
    assert result["result"]["signature_valid"] is False
    assert result["adapter"] == "local_signature"


def test_local_signature_adapter_rejects_large_or_extra_arguments(monkeypatch, tmp_path):
    reg = m.load_registry(write(tmp_path, [local_signature_entry()]))
    client = m.LocalSignatureClient(reg)
    with pytest.raises(m.CapabilityError) as exc:
        client.call("agentz.scan.local_signature", {
            "record": {"x": "a" * (256 * 1024)},
            "anchor": None,
            "expected_subject": "urn:test",
        })
    assert exc.value.code == "invalid_arguments"

    with pytest.raises(m.CapabilityError) as exc:
        client.call("agentz.scan.local_signature", {
            "record": None,
            "anchor": None,
            "expected_subject": "urn:test",
            "wallet": "0xabc",
        })
    assert exc.value.code == "invalid_arguments"


def test_cli_local_signature_dispatch_bypasses_hosted_mcp(monkeypatch, tmp_path, capsys):
    reg = m.load_registry(write(tmp_path, [local_signature_entry()]))
    monkeypatch.setattr(m, "load_registry", lambda: reg)

    async def fake_check(record, anchor, expected_subject):
        return {"signature_valid": None, "reason": "no_trusted_issuers", "verdict": None}

    import agentz.core.signature as signature_module
    monkeypatch.setattr(signature_module, "check_scan_signature", fake_check)

    def forbidden_hosted_client(*_args, **_kwargs):
        raise AssertionError("local adapter must not instantiate a hosted MCP client")

    monkeypatch.setattr(m, "HostedMCPClient", forbidden_hosted_client)
    args = {
        "record": {"proof": {}},
        "anchor": None,
        "expected_subject": "urn:test:one",
    }
    assert m.cli_capabilities(
        "call",
        capability_id="agentz.scan.local_signature",
        args_json=json.dumps(args),
    ) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["adapter"] == "local_signature"
    assert out["result"]["signature_valid"] is None


def test_call_returns_parsed_receipt(registry):
    t = FakeTransport()
    out = client(registry, t).call("authichain.mcp.dpp_readiness_check", {"category": "textiles"})
    assert out["ok"] is True and out["result"] == {"score": 0}
    assert out["tool"] == "dpp_readiness_check"
    assert t.calls()[0]["params"] == {"name": "dpp_readiness_check",
                                      "arguments": {"category": "textiles"}}


def test_schema_violation_never_reaches_server(registry):
    t = FakeTransport()
    with pytest.raises(m.CapabilityError) as exc:
        client(registry, t).call("authichain.mcp.dpp_readiness_check", {})
    assert exc.value.code == "invalid_arguments"
    assert t.calls() == []


def test_blocked_paid_tool_is_refused_without_network(registry):
    t = FakeTransport()
    with pytest.raises(m.CapabilityError) as exc:
        client(registry, t).call("authichain.mcp.verify", {})
    assert exc.value.code == "not_executable"
    assert t.payloads == []


def test_live_annotation_change_blocks_call(registry):
    tools = live_tools()
    tools[0]["annotations"] = {"readOnlyHint": False, "destructiveHint": True}
    t = FakeTransport(tools=tools)
    c = client(registry, t)
    with pytest.raises(m.CapabilityError) as exc:
        c.call("authichain.mcp.get_pricing")
    assert exc.value.code == "live_not_read_only"
    assert t.calls() == []
    assert "get_pricing" in c.drift()["executable_but_live_not_read_only"]


def test_tool_missing_live_is_refused(registry):
    t = FakeTransport(tools=[])
    with pytest.raises(m.CapabilityError) as exc:
        client(registry, t).call("authichain.mcp.get_pricing")
    assert exc.value.code == "not_live"


def test_unknown_and_non_mcp_capabilities_refused(registry):
    c = client(registry, FakeTransport())
    with pytest.raises(m.CapabilityError) as exc:
        c.call("does.not.exist")
    assert exc.value.code == "unknown_capability"
    with pytest.raises(m.CapabilityError) as exc:
        c.call("agentz.control_plane.state")
    assert exc.value.code == "wrong_adapter"


def test_drift_reports_both_directions(registry):
    tools = live_tools() + [{"name": "brand_new_tool", "annotations": READ_ONLY}]
    d = client(registry, FakeTransport(tools=tools)).drift()
    assert d["unregistered_live_tools"] == ["brand_new_tool"]
    assert "scan_living_qr" in d["registered_but_not_live"]


def test_transient_failures_retry_with_bound(registry):
    t = FakeTransport(failures=2)
    assert "get_pricing" in client(registry, t).discover()
    assert len(t.payloads) == 3

    t = FakeTransport(failures=5)
    with pytest.raises(m.CapabilityError) as exc:
        client(registry, t).discover()
    assert exc.value.code == "upstream_unavailable"
    assert len(t.payloads) == m.MAX_ATTEMPTS


def test_client_errors_are_not_retried(registry):
    t = FakeTransport(status=403)
    with pytest.raises(m.CapabilityError) as exc:
        client(registry, t).discover()
    assert exc.value.code == "upstream_rejected"
    assert len(t.payloads) == 1


def test_rpc_tool_error_flag_is_surfaced(registry):
    t = FakeTransport(call_result={"isError": True,
                                   "content": [{"type": "text", "text": "nope"}]})
    out = client(registry, t).call("authichain.mcp.get_pricing")
    assert out["ok"] is False and out["result"] == "nope"


def test_cli_list_needs_no_network(capsys):
    assert m.cli_capabilities("list", status="BLOCKED") == 0
    out = capsys.readouterr().out
    assert "authichain.mcp.verify" in out and "AVAILABLE" not in out


def test_agent_card_summary_cross_checks_registry_endpoint():
    card = {"name": "AuthiChain", "url": "https://authichain.com/api/a2a", "version": "1",
            "skills": [{"id": "paid-evidence-check"}], "x402": {},
            "additionalInterfaces": [{"url": "https://authichain.com/mcp"}]}
    out = m.summarize_agent_card(card, "https://authichain.com/mcp")
    assert out["valid"] and out["advertises_registry_mcp_endpoint"]
    assert out["skills"] == ["paid-evidence-check"] and out["x402_declared"]


def test_agent_card_missing_fields_and_non_object():
    out = m.summarize_agent_card({"name": "x"}, "https://authichain.com/mcp")
    assert not out["valid"] and set(out["missing_fields"]) == {"url", "version", "skills"}
    assert out["advertises_registry_mcp_endpoint"] is False
    with pytest.raises(m.CapabilityError) as exc:
        m.summarize_agent_card([], "https://authichain.com/mcp")
    assert exc.value.code == "agent_card_invalid"
