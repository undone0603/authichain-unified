import json
from types import SimpleNamespace

from agentz.core.modes import Mode
from agentz.workflows.handlers import a2a_buyer_discovery as discovery


def test_dry_run_does_not_query_finder(monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("dry-run must not query the public finder")

    monkeypatch.setattr(discovery, "search_registries", forbidden)
    result = discovery.run(SimpleNamespace(mode=Mode.DRY_RUN))
    assert result["status"] == "skipped"


def test_live_campaign_is_read_only_and_auditable(tmp_path, monkeypatch):
    audit_path = tmp_path / "campaign.jsonl"
    monkeypatch.setattr(discovery, "_campaign_log_path", lambda: audit_path)

    def fake_search(query, *, page_size):
        assert page_size == discovery.PAGE_SIZE
        return {
            "total_results": 1,
            "results_by_finder": [{
                "provider": "huggingface",
                "ok": True,
                "http_status": 200,
                "result_count": 1,
                "request_sha256": "a" * 64,
                "response_sha256": "b" * 64,
                "results": [{"name": "candidate", "url": "https://example.com"}],
                "error": None,
            }],
        }

    monkeypatch.setattr(discovery, "search_registries", fake_search)
    result = discovery.run(SimpleNamespace(mode=Mode.AUTO))

    rows = [json.loads(line) for line in audit_path.read_text().splitlines()]
    assert result["status"] == "ok"
    assert len(rows) == len(discovery.QUERIES)
    assert all(row["outbound_messages"] == 0 for row in rows)
    assert all(row["remote_agent_invocations"] == 0 for row in rows)
    assert all(row["remote_mcp_tool_calls"] == 0 for row in rows)
    assert all(row["paid_calls"] == 0 and row["wallet_operations"] == 0 for row in rows)
    assert all(row["commercial_acceptance"] == "NOT_ASSERTED" for row in rows)
    assert all(row["providers"][0]["candidate_sha256"] for row in rows)
    assert "sha256=" in result["notes"]
