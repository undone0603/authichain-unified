import json
from types import SimpleNamespace

from agentz.core.modes import Mode
from agentz.workflows.handlers import a2a_negotiation_prepare as negotiation


def test_negotiation_dry_run_does_not_read_evidence(monkeypatch):
    monkeypatch.setattr(
        negotiation, "_input_path",
        lambda: (_ for _ in ()).throw(AssertionError("dry-run read evidence")),
    )
    result = negotiation.run(SimpleNamespace(mode=Mode.DRY_RUN))
    assert result["status"] == "skipped"


def test_negotiation_requires_attributable_evidence_file(tmp_path, monkeypatch):
    missing = tmp_path / "missing.json"
    monkeypatch.setattr(negotiation, "_input_path", lambda: missing)
    result = negotiation.run(SimpleNamespace(mode=Mode.AUTO))
    assert result["status"] == "skipped"
    assert "No attributable buyer conversation evidence" in result["notes"]


def test_negotiation_draft_is_never_sent(tmp_path, monkeypatch):
    source = tmp_path / "buyer.json"
    destination = tmp_path / "drafts.jsonl"
    source.write_text(json.dumps({
        "prospect": "Example Buyer",
        "contact_route": "https://example.com/contact",
        "requested_problem": "independent MCP/A2A interoperability verification",
        "evidence": [{
            "kind": "buyer_request",
            "source_url": "https://example.com/request",
            "observed_at": "2026-12-22T12:00:00Z",
            "summary": "Buyer asked about a bounded protocol review.",
        }],
    }))
    monkeypatch.setattr(negotiation, "_input_path", lambda: source)
    monkeypatch.setattr(negotiation, "_output_path", lambda: destination)

    result = negotiation.run(SimpleNamespace(mode=Mode.AUTO))
    record = json.loads(destination.read_text().splitlines()[0])
    assert result["status"] == "ok"
    assert record["send_enabled"] is False
    assert record["human_review_required"] is True
    assert record["buyer_commitment"] == "not_established"
    assert record["commercial_acceptance"] == "NOT_ASSERTED"
    assert record["can_accept_payment"] is False
