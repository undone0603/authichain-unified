from __future__ import annotations

import pytest

from agentz.domains.discovery_workspace import DiscoveryWorkspace


class BrokerSpy:
    def __init__(self):
        self.calls = []

    def execute(self, envelope, **kwargs):
        self.calls.append(kwargs)
        return kwargs["action"](), None, {"status": "executed"}


class Reader:
    def fetch_json(self, url):
        return {"url": url, "name": "public-card"}

    def mcp_tools_list(self, endpoint):
        return {"tools": [{"name": "lookup"}]}

    def read_dataset(self, dataset_id):
        return {"dataset_id": dataset_id, "rows": []}


@pytest.fixture
def workspace():
    return DiscoveryWorkspace(
        BrokerSpy(), {"subject": "test-agent"},
        {"schema_version": "1.0.0", "sources": [{"id": "seed"}]},
        {"parcels": {"source_url": "https://data.example.gov/api", "license": "CC0-1.0"}},
        Reader(), {"data.example.gov", "agents.example.org"},
    )


def test_source_and_dataset_reads_route_through_kernel(workspace):
    sources, _, _ = workspace.list_sources({})
    rows, _, _ = workspace.list_public_datasets({})
    dataset, _, _ = workspace.inspect_public_dataset({}, "parcels")
    assert sources[0]["id"] == "seed"
    assert rows[0]["license"] == "CC0-1.0"
    assert dataset["dataset_id"] == "parcels"
    assert [c["operation"] for c in workspace.broker.calls] == [
        "discovery.list_sources", "public_data.list_datasets", "public_data.read_dataset"
    ]


def test_card_fetch_and_tools_list_are_read_only(workspace):
    card, _, _ = workspace.inspect_a2a_card({}, "ora", "https://agents.example.org/.well-known/agent-card.json")
    tools, _, _ = workspace.list_mcp_capabilities({}, "ora", "https://agents.example.org/mcp")
    assert card["name"] == "public-card"
    assert tools["tools"][0]["name"] == "lookup"
    assert workspace.broker.calls[0]["mode"] == "read"
    assert workspace.broker.calls[1]["mode"] == "read"


@pytest.mark.parametrize("url", [
    "http://agents.example.org/card.json",
    "https://user:pass@agents.example.org/card.json",
    "https://127.0.0.1/card.json",
    "https://not-allowlisted.example/card.json",
    "https://agents.example.org:8443/card.json",
])
def test_rejects_unsafe_or_unapproved_urls_before_network(url, workspace):
    with pytest.raises(ValueError):
        workspace.inspect_a2a_card({}, "untrusted", url)
    assert workspace.broker.calls == []


def test_unknown_dataset_rejected(workspace):
    with pytest.raises(KeyError):
        workspace.inspect_public_dataset({}, "private-or-unknown")
    assert workspace.broker.calls == []


def test_no_a2a_task_submission_or_mcp_tool_call_surface(workspace):
    assert not hasattr(workspace, "submit_a2a_task")
    assert not hasattr(workspace, "call_mcp_tool")


def test_dataset_config_url_is_checked_and_attached_to_evidence(workspace):
    workspace.datasets = {
        "public": {
            "url": "https://data.example.gov/api",
            "license": "CC0-1.0",
            "provenance": "publisher catalog",
        }
    }
    workspace.inspect_public_dataset({}, "public")
    evidence = workspace.broker.calls[0]["evidence"]
    assert evidence[0]["source_url"] == "https://data.example.gov/api"
    assert evidence[0]["license"] == "CC0-1.0"


def test_dataset_config_url_rejects_unapproved_host(workspace):
    workspace.datasets = {"public": {"url": "https://evil.example/api"}}
    with pytest.raises(ValueError):
        workspace.inspect_public_dataset({}, "public")
    assert workspace.broker.calls == []
