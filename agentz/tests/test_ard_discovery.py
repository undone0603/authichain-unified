"""No-network contract tests for AgentZ's ARD finder client."""
import json

import pytest

from agentz.integrations import ard_discovery as ard


class ResponseTransport:
    def __init__(self, status=200, document=None):
        self.status = status
        self.document = document if document is not None else {"results": [{"identifier": "urn:air:sample.example:mcp:test"}]}
        self.calls = []

    def __call__(self, endpoint, payload, timeout):
        self.calls.append((endpoint, payload, timeout))
        return self.status, json.dumps(self.document).encode(), {"content-type": "application/json"}


def test_search_uses_only_a_preconfigured_finder_and_spec_request(tmp_path):
    transport = ResponseTransport()
    result = ard.search_registry(
        "find signed-record verification tools",
        provider="github",
        transport=transport,
        audit_path=tmp_path / "ard-events.jsonl",
    )
    endpoint, payload, timeout = transport.calls[0]
    assert endpoint == ard.PROVIDERS["github"]
    assert payload["query"]["text"] == "find signed-record verification tools"
    assert payload["query"]["filter"]["type"] == list(ard.ARD_RESOURCE_TYPES)
    assert payload["federation"] == "referrals"
    assert payload["pageSize"] == 5
    assert timeout <= 20
    assert result["ok"] is True
    assert result["result_count"] == 1


def test_rejects_arbitrary_or_unknown_provider_before_network(tmp_path):
    transport = ResponseTransport()
    with pytest.raises(ard.ArDDiscoveryError) as exc:
        ard.search_registry(
            "lookup",
            provider="https://attacker.example/search",
            transport=transport,
            audit_path=tmp_path / "events.jsonl",
        )
    assert exc.value.code == "unknown_provider"
    assert transport.calls == []


def test_caps_page_size_and_rejects_empty_or_long_query(tmp_path):
    transport = ResponseTransport(document={"items": []})
    result = ard.search_registry(
        "  evidence  ",
        provider="ora",
        page_size=1000,
        transport=transport,
        audit_path=tmp_path / "events.jsonl",
    )
    assert transport.calls[0][1]["pageSize"] == ard.MAX_PAGE_SIZE
    assert result["query"] == "evidence"
    with pytest.raises(ard.ArDDiscoveryError):
        ard.search_registry(" ", provider="ora", transport=transport, audit_path=tmp_path / "events.jsonl")
    with pytest.raises(ard.ArDDiscoveryError):
        ard.search_registry("x" * 1001, provider="ora", transport=transport, audit_path=tmp_path / "events.jsonl")


def test_401_records_auth_required_without_invocation_or_acceptance(tmp_path):
    result = ard.search_registry(
        "evidence checking",
        provider="desvela",
        transport=ResponseTransport(status=401),
        audit_path=tmp_path / "events.jsonl",
    )
    assert result["ok"] is False
    assert result["stages"]["authentication"] == "AUTH_REQUIRED"
    assert result["stages"]["invocation"] == "NOT_ATTEMPTED_DISCOVERY_ONLY"
    assert result["stages"]["commercial_acceptance"] == "NOT_ASSERTED"


def test_audit_log_records_all_five_stages_as_separate_events(tmp_path):
    path = tmp_path / "audit" / "ard-events.jsonl"
    ard.search_registry(
        "find MCP server",
        provider="huggingface",
        transport=ResponseTransport(),
        audit_path=path,
    )
    events = [json.loads(line) for line in path.read_text().splitlines()]
    assert [event["stage"] for event in events] == [
        "discovery",
        "authentication",
        "authorization",
        "invocation",
        "commercial_acceptance",
    ]
    assert all(event["request_sha256"] for event in events)
    assert events[0]["response_sha256"]


def test_rejects_oversized_response_and_records_failure(tmp_path):
    def huge(_endpoint, _payload, _timeout):
        return 200, b" " * (ard.MAX_RESPONSE_BYTES + 1), {}
    result = ard.search_registry(
        "test",
        provider="github",
        transport=huge,
        audit_path=tmp_path / "events.jsonl",
    )
    assert result["ok"] is False
    assert result["error"]["code"] == "response_too_large"


def test_multi_finder_search_reports_results_without_claiming_acceptance(tmp_path):
    output = ard.search_registries(
        "signed evidence verification",
        providers=("github", "ora"),
        transport=ResponseTransport(),
        audit_path=tmp_path / "events.jsonl",
    )
    assert output["providers_queried"] == ["github", "ora"]
    assert output["successful_finders"] == ["github", "ora"]
    assert output["total_results"] == 2
    assert output["commercial_acceptance"] == "NOT_ASSERTED"


def test_cli_exposes_read_only_ard_search_without_arbitrary_registry_url():
    from agentz.cli import build_parser
    args = build_parser().parse_args([
        "ard", "search", "find evidence verification",
        "--providers", "github", "ora",
        "--page-size", "8",
    ])
    assert args.command == "ard"
    assert args.ard_action == "search"
    assert args.query == "find evidence verification"
    assert args.providers == ["github", "ora"]
    assert args.page_size == 8
    assert not hasattr(args, "registry_url")
