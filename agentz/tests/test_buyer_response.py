"""Tests for the offline, draft-only AgentZ buyer response capability."""
from datetime import date

import pytest

from agentz.integrations.buyer_response import (
    BuyerResponseError, delivery_ready, prepare_buyer_response,
)

BASE = {
    "prospect": "Example Directory",
    "contact_route": "buyer@example.test",
    "requested_problem": "MCP listing verification",
    "evidence": [
        {"kind": "buyer_request", "source_url": "https://example.test/request",
         "observed_at": "2026-12-13T12:00:00Z", "summary": "Explicit request."},
        {"kind": "response_route", "source_url": "https://example.test/contact",
         "observed_at": "2026-12-13T12:00:00Z", "summary": "Published route."},
    ],
    "delivery_readiness": {},
}


def evidence(kind, summary="Supporting record."):
    return {
        "kind": kind, "source_url": f"https://example.test/{kind}",
        "observed_at": "2026-12-13T12:00:00Z", "summary": summary,
    }


def test_request_is_actionable_not_confirmed_buyer():
    result = prepare_buyer_response(BASE, as_of=date(2026, 12, 14))
    assert result["classification"] == "actionable_buyer_request"
    assert result["buyer_commitment"] == "not_established"
    assert result["independent_verification"] == "not_performed"
    assert result["send_enabled"] is False


def test_demand_search_alone_is_not_a_buyer():
    data = {**BASE, "evidence": [evidence("demand_search")]}
    assert prepare_buyer_response(data, as_of=date(2026, 12, 14))["classification"] == "demand_signal_only"


def test_buyer_signal_requires_separate_fresh_request_authority_and_budget_evidence():
    data = {
        **BASE,
        "budget_usd": 75,
        "evidence": BASE["evidence"] + [
            evidence("buyer_authority", "Authority evidence link."),
            evidence("explicit_budget", "$75 stated budget."),
        ],
    }
    result = prepare_buyer_response(data, as_of=date(2026, 12, 14))
    assert result["classification"] == "qualified_buyer_signal_pending_independent_verification"
    assert result["independent_verification"] == "not_performed"


def test_boolean_authority_and_budget_claims_do_not_qualify():
    data = {
        **BASE, "buyer_authority_confirmed": True, "explicit_commitment": True,
        "budget_usd": 75,
    }
    assert prepare_buyer_response(data, as_of=date(2026, 12, 14))["classification"] == "actionable_buyer_request"


def test_commitment_requires_its_own_fresh_evidence_record():
    data = {
        **BASE,
        "evidence": BASE["evidence"] + [evidence("buyer_authority"), evidence("explicit_commitment")],
    }
    assert prepare_buyer_response(data, as_of=date(2026, 12, 14))["classification"] == "qualified_buyer_signal_pending_independent_verification"


def test_stale_evidence_does_not_qualify():
    data = {**BASE, "evidence": [{**BASE["evidence"][0], "observed_at": "2026-10-01T12:00:00Z"}]}
    result = prepare_buyer_response(data, as_of=date(2026, 12, 14))
    assert result["classification"] == "unqualified_or_stale"
    assert result["stale_evidence_count"] == 1


def test_caller_supplied_readiness_booleans_never_unlock_payment():
    flags = {key: True for key in (
        "runner_end_to_end_tested", "exception_report_end_to_end_tested",
        "evidence_packaging_end_to_end_tested", "delivery_replay_end_to_end_tested",
    )}
    assert delivery_ready(flags) is False
    result = prepare_buyer_response({**BASE, "delivery_readiness": flags}, as_of=date(2026, 12, 14))
    assert result["can_accept_payment"] is False
    assert result["can_promise_two_business_day_turnaround"] is False
    assert "$75" not in result["draft"]
    assert "two business days" not in result["draft"]


@pytest.mark.parametrize("budget", [0, -1, float("nan"), float("inf"), True, "75"])
def test_invalid_budget_values_rejected(budget):
    with pytest.raises(BuyerResponseError):
        prepare_buyer_response({**BASE, "budget_usd": budget}, as_of=date(2026, 12, 14))


@pytest.mark.parametrize("url", ["http://example.test/x", "https://u:p@example.test/x", "javascript:alert(1)"])
def test_only_public_https_sources(url):
    data = {**BASE, "evidence": [{**BASE["evidence"][0], "source_url": url}]}
    with pytest.raises(BuyerResponseError):
        prepare_buyer_response(data, as_of=date(2026, 12, 14))


def test_future_evidence_rejected():
    data = {**BASE, "evidence": [{**BASE["evidence"][0], "observed_at": "2026-12-15T12:00:00Z"}]}
    with pytest.raises(BuyerResponseError):
        prepare_buyer_response(data, as_of=date(2026, 12, 14))


def test_unknown_evidence_kind_rejected():
    data = {**BASE, "evidence": [{**BASE["evidence"][0], "kind": "buyer_paid"}]}
    with pytest.raises(BuyerResponseError):
        prepare_buyer_response(data, as_of=date(2026, 12, 14))
