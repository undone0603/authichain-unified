"""Offline, evidence-gated buyer response preparation for AgentZ.

This module classifies supplied public evidence and prepares a response draft.
It never searches, sends messages, accepts payment, creates checkout links,
writes to a CRM, or claims buyer acceptance. Submitted evidence is not
independently authenticated by this offline tool.
"""
from __future__ import annotations

import json
import math
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

READINESS_KEYS = (
    "runner_end_to_end_tested",
    "exception_report_end_to_end_tested",
    "evidence_packaging_end_to_end_tested",
    "delivery_replay_end_to_end_tested",
)
EVIDENCE_KINDS = frozenset({
    "buyer_request", "buyer_authority", "explicit_budget",
    "explicit_commitment", "paid_activity", "demand_search",
    "listing_activity", "response_route",
})


class BuyerResponseError(ValueError):
    """Invalid buyer evidence or readiness input."""


def _parse_observed_at(value: Any) -> date:
    if not isinstance(value, str):
        raise BuyerResponseError("observed_at must be an ISO-8601 timestamp")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise BuyerResponseError("observed_at must be an ISO-8601 timestamp") from None
    if parsed.tzinfo is None:
        raise BuyerResponseError("observed_at must include a timezone")
    return parsed.astimezone(timezone.utc).date()


def _valid_source(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    parsed = urlparse(value)
    return (
        parsed.scheme == "https"
        and bool(parsed.netloc)
        and not parsed.username
        and not parsed.password
    )


def delivery_ready(readiness: Any) -> bool:
    """Fail closed: caller-supplied booleans cannot attest delivery readiness.

    This offline classifier has no independent verifier or trusted attestation
    key. A future release may enable paid offers only after a separately
    implemented, independently verifiable delivery attestation is validated.
    """
    return False


def prepare_buyer_response(payload: Any, *, as_of: date | None = None) -> dict[str, Any]:
    """Classify a lead and draft a human-reviewed response from supplied evidence."""
    if not isinstance(payload, dict):
        raise BuyerResponseError("input must be a JSON object")
    prospect, route = payload.get("prospect"), payload.get("contact_route")
    if not isinstance(prospect, str) or not prospect.strip() or len(prospect) > 160:
        raise BuyerResponseError("prospect must be a non-empty string (max 160 chars)")
    if not isinstance(route, str) or not route.strip() or len(route) > 320:
        raise BuyerResponseError("contact_route must be a non-empty string (max 320 chars)")

    evidence = payload.get("evidence", [])
    if not isinstance(evidence, list) or len(evidence) > 50:
        raise BuyerResponseError("evidence must be a list of at most 50 items")
    today = as_of or datetime.now(timezone.utc).date()
    fresh, stale = [], []
    for item in evidence:
        if not isinstance(item, dict) or item.get("kind") not in EVIDENCE_KINDS:
            raise BuyerResponseError("each evidence item needs a recognized kind")
        if not _valid_source(item.get("source_url")):
            raise BuyerResponseError("evidence source_url must be an HTTPS URL")
        observed = _parse_observed_at(item.get("observed_at"))
        if observed > today:
            raise BuyerResponseError("evidence timestamps cannot be in the future")
        summary = item.get("summary", "")
        if not isinstance(summary, str) or len(summary) > 600:
            raise BuyerResponseError("evidence summary must be text (max 600 chars)")
        row = {
            "kind": item["kind"], "source_url": item["source_url"],
            "observed_at": observed.isoformat(), "summary": summary,
            "age_days": (today - observed).days,
        }
        (fresh if row["age_days"] <= 30 else stale).append(row)

    kinds = {item["kind"] for item in fresh}
    has_request = "buyer_request" in kinds
    has_authority_evidence = "buyer_authority" in kinds
    has_budget_evidence = "explicit_budget" in kinds
    has_commitment_evidence = "explicit_commitment" in kinds
    budget = payload.get("budget_usd")
    if budget is not None and (
        isinstance(budget, bool)
        or not isinstance(budget, (int, float))
        or not math.isfinite(budget)
        or budget <= 0
    ):
        raise BuyerResponseError("budget_usd must be a finite positive number or null")

    # This is a qualified signal from supplied records, not a verified buyer
    # or proof of consent, authority, payment, or acceptance.
    if (
        has_request
        and has_authority_evidence
        and ((has_budget_evidence and budget is not None) or has_commitment_evidence)
    ):
        classification = "qualified_buyer_signal_pending_independent_verification"
    elif has_request:
        classification = "actionable_buyer_request"
    elif "demand_search" in kinds:
        classification = "demand_signal_only"
    elif {"paid_activity", "listing_activity"} & kinds:
        classification = "active_operator_prospect"
    else:
        classification = "unqualified_or_stale"

    readiness_claim = payload.get("delivery_readiness")
    ready = delivery_ready(readiness_claim)
    need = payload.get("requested_problem", "independent, reproducible verification evidence")
    if not isinstance(need, str) or len(need) > 500:
        raise BuyerResponseError("requested_problem must be text (max 500 chars)")
    sample = payload.get("sample_finding")
    if sample is not None and (not isinstance(sample, str) or len(sample) > 800):
        raise BuyerResponseError("sample_finding must be text (max 800 chars)")

    if ready:
        offer = (
            "We can offer a fixed-scope review of up to 25 public listings for $75, "
            "with delivery within two business days after payment and complete inputs. "
            "Would you like to commission that review?"
        )
        mode = "paid_pilot_offer"
    else:
        offer = (
            "We are validating the end-to-end collection, exception-report, and evidence "
            "packaging workflow. We are not accepting payment or promising a delivery "
            "date yet. Would a short, read-only sample finding help establish whether "
            "a 25-record independent review would be useful?"
        )
        mode = "interest_only_no_payment_or_turnaround"

    if classification in {
        "qualified_buyer_signal_pending_independent_verification",
        "actionable_buyer_request",
    }:
        opening = f"Thanks for outlining the need around {need}."
    elif classification == "demand_signal_only":
        opening = f"We noticed public demand around {need}."
    elif classification == "active_operator_prospect":
        opening = f"We reviewed the public information about {prospect} and its work around {need}."
    else:
        opening = f"We are reaching out about a possible independent review related to {need}."
    draft = opening + (f" One bounded public-data observation: {sample}" if sample else "") + " " + offer

    return {
        "prospect": prospect, "contact_route": route,
        "classification": classification,
        "fresh_evidence_count": len(fresh), "stale_evidence_count": len(stale),
        "fresh_evidence": fresh, "stale_evidence": stale,
        "delivery_readiness_claimed": readiness_claim,
        "delivery_ready": ready, "can_accept_payment": ready,
        "can_promise_two_business_day_turnaround": ready,
        "response_mode": mode, "draft": draft,
        "send_enabled": False, "human_review_required": True,
        "buyer_commitment": "not_established",
        "independent_verification": "not_performed",
        "limitations": [
            "Submitted HTTPS links and summaries are not independently authenticated by this offline tool.",
            "A qualified buyer signal requires fresh buyer request, authority evidence, and budget or commitment evidence; it remains pending independent verification.",
            "Caller-supplied delivery-readiness booleans never unlock payment or turnaround promises.",
            "This tool performs no outreach, payment, checkout, or external action.",
        ],
    }


def cli_prepare(input_path: str, as_of: str | None = None) -> int:
    try:
        payload = json.loads(Path(input_path).read_text(encoding="utf-8"))
        result = prepare_buyer_response(payload, as_of=date.fromisoformat(as_of) if as_of else None)
    except (OSError, json.JSONDecodeError, BuyerResponseError, ValueError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        return 2
    print(json.dumps({"ok": True, **result}, indent=2))
    return 0
