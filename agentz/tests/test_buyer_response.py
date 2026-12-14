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
    "buyer_authority_confirmed": False, "delivery_readiness": {},
}


def test_request_is_actionable_not_confirmed_buyer():
    result = prepare_buyer_response(BASE, as_of=date(2026, 12, 14))
    assert result["classification"] == "actionable_buyer_request"
    assert result["buyer_commitment"] == "not_established"
    assert result["send_enabled"] is False


def test_demand_search_alone_is_not_a_buyer():
    data = {**BASE, "evidence": [{
        "kind": "demand_search", "source_url": "https://example.test/demand",
        "observed_at": "2026-12-13T12:00:00Z", "summary": "Search activity.",
    }]}
    assert prepare_buyer_response(data, as_of=date(2026, 12, 14))["classification"] == "demand_signal_only"


def test_confirmed_buyer_requires_authority_request_and_budget():
    data = {**BASE, "buyer_authority_confirmed": True, "budget_usd": 75,
            "evidence": BASE["evidence"] + [{
                "kind": "explicit_budget", "source_url": "https://example.test/budget",
                "observed_at": "2026-12-13T12:00:00Z", "summary": "$75 stated budget.",
            }]}
    assert prepare_buyer_response(data, as_of=date(2026, 12, 14))["classification"] == "confirmed_active_buyer_signal"


def test_stale_evidence_does_not_qualify():
    data = {**BASE, "evidence": [{**BASE["evidence"][0], "observed_at": "2026-10-01T12:00:00Z"}]}
    result = prepare_buyer_response(data, as_of=date(2026, 12, 14))
    assert result["classification"] == "unqualified_or_stale"
    assert result["stale_evidence_count"] == 1


def test_all_delivery_checks_are_required():
    flags = {key: True for key in (
        "runner_end_to_end_tested", "exception_report_end_to_end_tested",
        "evidence_packaging_end_to_end_tested", "delivery_replay_end_to_end_tested",
    )}
    assert delivery_ready(flags)
    assert not delivery_ready({"runner_end_to_end_tested": True})


def test_no_price_or_turnaround_before_delivery_gate():
    result = prepare_buyer_response(BASE, as_of=date(2026, 12, 14))
    assert result["can_accept_payment"] is False
    assert result["can_promise_two_business_day_turnaround"] is False
    assert "$75" not in result["draft"]
    assert "two business days" not in result["draft"]


def test_paid_offer_only_after_all_delivery_checks():
    data = {**BASE, "delivery_readiness": {key: True for key in (
        "runner_end_to_end_tested", "exception_report_end_to_end_tested",
        "evidence_packaging_end_to_end_tested", "delivery_replay_end_to_end_tested",
    )}}
    result = prepare_buyer_response(data, as_of=date(2026, 12, 14))
    assert result["can_accept_payment"] is True
    assert "$75" in result["draft"] and "two business days" in result["draft"]
    assert result["send_enabled"] is False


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
