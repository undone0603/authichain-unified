"""No-network contract tests for guarded AgentZ A2A discovery and sends."""
import json

import pytest

from agentz.integrations import a2a_client as a2a


HOST = "partner.example"
ORIGIN = "https://" + HOST
CARD = {
    "name": "Partner Agent",
    "version": "1.0.0",
    "url": ORIGIN + "/",
    "supportedInterfaces": [
        {"url": ORIGIN + "/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0"}
    ],
    "skills": [{"id": "supplier-intake", "name": "Supplier Intake"}],
}


class FakeTransport:
    def __init__(self, card=None, reply=None):
        self.card = card or CARD
        self.reply = reply
        self.calls = []

    def __call__(self, method, url, headers, body, timeout, pinned_ip):
        self.calls.append((method, url, headers, body, timeout, pinned_ip))
        if method == "GET":
            return 200, {"content-type": "application/json"}, json.dumps(self.card).encode()
        payload = self.reply
        if payload is None:
            request = json.loads(body)
            payload = {
                "jsonrpc": "2.0",
                "id": request["id"],
                "result": {"task": {"id": "task-1", "status": {"state": "SUBMITTED"}}},
            }
        return 200, {"content-type": "application/json"}, json.dumps(payload).encode()


def allow_env():
    return {
        "A2A_ALLOWED_HOSTS": HOST,
        "A2A_SKILL_ALLOWLIST": HOST + ":supplier-intake",
    }


def resolver(_host):
    return ["93.184.216.34"]


def test_discovery_requires_exact_allowlist_and_validates_card(tmp_path):
    transport = FakeTransport()
    result = a2a.discover_agent(
        ORIGIN,
        env=allow_env(),
        transport=transport,
        resolver=resolver,
        audit_path=tmp_path / "events.jsonl",
    )
    assert result["ok"] is True
    assert result["agent"]["endpoint"] == ORIGIN + "/a2a"
    assert result["dns_pinned_ip"] == "93.184.216.34"
    assert transport.calls[0][5] == "93.184.216.34"
    assert [call[0] for call in transport.calls] == ["GET"]
    assert result["stages"]["authorization"] == "NOT_GRANTED_BY_DISCOVERY"
    assert result["stages"]["invocation"] == "NOT_ATTEMPTED"


@pytest.mark.parametrize("url", [
    "http://" + HOST,
    "https://" + HOST + "/path",
    "https://user:pass@" + HOST,
    "https://localhost",
    "https://127.0.0.1",
])
def test_discovery_blocks_invalid_origins(tmp_path, url):
    transport = FakeTransport()
    with pytest.raises(a2a.A2AClientError):
        a2a.discover_agent(
            url,
            env=allow_env(),
            transport=transport,
            resolver=resolver,
            audit_path=tmp_path / "events.jsonl",
        )
    assert transport.calls == []


def test_discovery_blocks_unadvertised_or_cross_origin_interfaces(tmp_path):
    bad = dict(CARD)
    bad["supportedInterfaces"] = [{
        "url": "https://attacker.example/a2a",
        "protocolBinding": "JSONRPC",
        "protocolVersion": "1.0",
    }]
    result = a2a.discover_agent(
        ORIGIN,
        env=allow_env(),
        transport=FakeTransport(card=bad),
        resolver=resolver,
        audit_path=tmp_path / "events.jsonl",
    )
    assert result["ok"] is False
    assert result["error"]["code"] == "cross_origin_interface"
    assert result["stages"]["discovery"] == "FAILED"


def test_discovery_rejects_non_public_dns_resolution(tmp_path):
    with pytest.raises(a2a.A2AClientError) as exc:
        a2a.discover_agent(
            ORIGIN,
            env=allow_env(),
            transport=FakeTransport(),
            resolver=lambda _host: ["10.0.0.8"],
            audit_path=tmp_path / "events.jsonl",
        )
    assert exc.value.code == "private_address_blocked"


def test_send_requires_confirmation_and_exact_skill_allowlist(tmp_path):
    transport = FakeTransport()
    with pytest.raises(a2a.A2AClientError) as exc:
        a2a.send_message(
            ORIGIN,
            "supplier-intake",
            "Please share your supplier intake process.",
            confirm_external_send=False,
            confirmation="",
            env=allow_env(),
            transport=transport,
            resolver=resolver,
            audit_path=tmp_path / "events.jsonl",
        )
    assert exc.value.code == "explicit_confirmation_required"
    assert transport.calls == []

    blocked_env = {"A2A_ALLOWED_HOSTS": HOST, "A2A_SKILL_ALLOWLIST": ""}
    with pytest.raises(a2a.A2AClientError) as exc:
        a2a.send_message(
            ORIGIN,
            "supplier-intake",
            "Hello",
            confirm_external_send=True,
            confirmation=a2a.CONFIRMATION_TOKEN,
            env=blocked_env,
            transport=transport,
            resolver=resolver,
            audit_path=tmp_path / "blocked.jsonl",
        )
    assert exc.value.code == "skill_not_allowlisted"
    assert transport.calls == []


def test_send_refetches_card_and_requires_advertised_skill(tmp_path):
    bad = dict(CARD)
    bad["skills"] = [{"id": "other-skill"}]
    transport = FakeTransport(card=bad)
    with pytest.raises(a2a.A2AClientError) as exc:
        a2a.send_message(
            ORIGIN,
            "supplier-intake",
            "Hello",
            confirm_external_send=True,
            confirmation=a2a.CONFIRMATION_TOKEN,
            env=allow_env(),
            transport=transport,
            resolver=resolver,
            audit_path=tmp_path / "events.jsonl",
        )
    assert exc.value.code == "skill_not_advertised"
    assert [call[0] for call in transport.calls] == ["GET"]


def test_send_validates_rpc_response_and_does_not_claim_acceptance(tmp_path):
    transport = FakeTransport()
    result = a2a.send_message(
        ORIGIN,
        "supplier-intake",
        "Please share your supplier intake process.",
        confirm_external_send=True,
        confirmation=a2a.CONFIRMATION_TOKEN,
        env=allow_env(),
        transport=transport,
        resolver=resolver,
        audit_path=tmp_path / "events.jsonl",
    )
    assert result["ok"] is True
    assert result["accepted_by_agent"] is True
    assert result["task_id"] == "task-1"
    assert result["task_completed"] is False
    assert result["commercial_acceptance"] == "NOT_ASSERTED"
    assert [call[0] for call in transport.calls] == ["GET", "POST"]
    assert transport.calls[0][5] == transport.calls[1][5] == "93.184.216.34"


def test_cli_parser_has_explicit_probe_and_send_modes():
    from agentz.cli import build_parser
    parser = build_parser()
    probe = parser.parse_args(["a2a", "probe", ORIGIN])
    send = parser.parse_args([
        "a2a", "send", ORIGIN,
        "--skill-id", "supplier-intake",
        "--message", "Hello",
        "--send",
        "--confirmation", "SEND_ONE_A2A_MESSAGE",
    ])
    assert probe.a2a_action == "probe"
    assert send.a2a_action == "send"
    assert send.send is True


def test_discovery_rejects_cross_origin_primary_agent_url(tmp_path):
    bad = dict(CARD)
    bad["url"] = "https://attacker.example/agent"
    result = a2a.discover_agent(
        ORIGIN,
        env=allow_env(),
        transport=FakeTransport(card=bad),
        resolver=resolver,
        audit_path=tmp_path / "events.jsonl",
    )
    assert result["ok"] is False
    assert result["error"]["code"] == "cross_origin_primary_url"
    assert result["stages"]["discovery"] == "FAILED"


def test_skill_allowlist_preserves_case_sensitive_skill_ids(tmp_path):
    env = {
        "A2A_ALLOWED_HOSTS": HOST,
        "A2A_SKILL_ALLOWLIST": HOST + ":Supplier-Intake",
    }
    transport = FakeTransport()
    with pytest.raises(a2a.A2AClientError) as exc:
        a2a.send_message(
            ORIGIN,
            "supplier-intake",
            "Please share your supplier intake process.",
            confirm_external_send=True,
            confirmation=a2a.CONFIRMATION_TOKEN,
            env=env,
            transport=transport,
            resolver=resolver,
            audit_path=tmp_path / "events.jsonl",
        )
    assert exc.value.code == "skill_not_allowlisted"
    assert transport.calls == []
