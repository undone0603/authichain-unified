"""Unit tests for AgentZ's shared, fail-closed workflow budget ledger."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from agentz.core import budget_ledger


class FakeClient:
    def __init__(self, payload):
        self.payload = payload
        self.calls = []

    def rpc(self, name, args):
        self.calls.append((name, args))
        return SimpleNamespace(
            execute=lambda: SimpleNamespace(data=self.payload)
        )


def test_reserve_uses_atomic_supabase_rpc(monkeypatch):
    client = FakeClient({
        "approved": True,
        "reserved_usd": 2.5,
        "remaining_usd": 2.5,
    })
    monkeypatch.setattr(budget_ledger, "_client", lambda: client)

    result = budget_ledger.reserve_workflow_run(
        run_id="11111111-1111-4111-8111-111111111111",
        workflow_id="launch_followup",
        daily_limit_usd=5,
    )

    assert result["approved"] is True
    assert client.calls == [(
        "agentz_workflow_budget_reserve",
        {
            "p_run_id": "11111111-1111-4111-8111-111111111111",
            "p_workflow_id": "launch_followup",
            "p_daily_limit_usd": "5.000000",
        },
    )]


def test_exhausted_budget_is_distinct_from_ledger_unavailable(monkeypatch):
    client = FakeClient({
        "approved": False,
        "reason": "daily_budget_exhausted",
        "remaining_usd": 0,
    })
    monkeypatch.setattr(budget_ledger, "_client", lambda: client)

    with pytest.raises(budget_ledger.BudgetExceeded):
        budget_ledger.reserve_workflow_run(
            run_id="11111111-1111-4111-8111-111111111111",
            workflow_id="launch_followup",
            daily_limit_usd=5,
        )


def test_missing_shared_ledger_fails_closed(monkeypatch):
    def unavailable():
        raise budget_ledger.BudgetLedgerUnavailable("database offline")

    monkeypatch.setattr(budget_ledger, "_client", unavailable)
    with pytest.raises(budget_ledger.BudgetLedgerUnavailable):
        budget_ledger.reserve_workflow_run(
            run_id="11111111-1111-4111-8111-111111111111",
            workflow_id="launch_followup",
            daily_limit_usd=5,
        )


def test_finish_persists_cost_and_status(monkeypatch):
    client = FakeClient({
        "status": "settled",
        "actual_cost_usd": 0.25,
        "over_reserved_amount": False,
    })
    monkeypatch.setattr(budget_ledger, "_client", lambda: client)

    result = budget_ledger.finish_workflow_run(
        run_id="11111111-1111-4111-8111-111111111111",
        actual_cost_usd=0.25,
        result_status="failed",
    )

    assert result["status"] == "settled"
    assert client.calls == [(
        "agentz_workflow_budget_finish",
        {
            "p_run_id": "11111111-1111-4111-8111-111111111111",
            "p_actual_cost_usd": "0.250000",
            "p_result_status": "failed",
        },
    )]


@pytest.mark.parametrize("amount", ["-1", "NaN", "Infinity", "not-money"])
def test_invalid_spend_never_reaches_rpc(monkeypatch, amount):
    client = FakeClient({})
    monkeypatch.setattr(budget_ledger, "_client", lambda: client)

    with pytest.raises(budget_ledger.BudgetLedgerError):
        budget_ledger.finish_workflow_run(
            run_id="11111111-1111-4111-8111-111111111111",
            actual_cost_usd=amount,
            result_status="ok",
        )
    assert client.calls == []


def test_missing_credentials_are_not_interpreted_as_zero_budget(monkeypatch):
    monkeypatch.setattr(
        budget_ledger,
        "_client",
        lambda: (_ for _ in ()).throw(budget_ledger.BudgetLedgerUnavailable(
            "Supabase service credentials are required"
        )),
    )
    with pytest.raises(budget_ledger.BudgetLedgerUnavailable):
        budget_ledger.reserve_workflow_run(
            run_id="11111111-1111-4111-8111-111111111111",
            workflow_id="launch_followup",
            daily_limit_usd=5,
        )
