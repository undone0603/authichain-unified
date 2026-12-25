"""Durable, shared AgentZ workflow budget reservations.

The old runs.jsonl file lives inside a GitHub Actions checkout and is removed by
checkout cleanup. This module uses the existing Supabase project as a shared
ledger. Admission is atomic in Postgres; if the ledger is unavailable, a
budgeted live workflow is blocked rather than being treated as having spent $0.

Only workflows with a positive registry financial_limit_usd use this ledger.
Dry-runs do not reserve budget. No payment credentials or provider payloads are
stored here.
"""
from __future__ import annotations

import uuid
from decimal import Decimal, InvalidOperation
from typing import Any


class BudgetLedgerError(RuntimeError):
    """The shared budget ledger could not safely process a workflow run."""


class BudgetLedgerUnavailable(BudgetLedgerError):
    """The shared ledger or its existing credentials are unavailable."""


class BudgetExceeded(BudgetLedgerError):
    """No daily budget remains for this workflow."""


def _client():
    try:
        from agentz.core.credentials import get
        from supabase import create_client

        url = get("supabase_url", required=False)
        key = get("supabase_service_key", required=False)
        if not url or not key:
            raise BudgetLedgerUnavailable(
                "Supabase service credentials are required for budgeted live workflows"
            )
        return create_client(url, key)
    except BudgetLedgerUnavailable:
        raise
    except Exception as exc:  # noqa: BLE001 - fail closed, do not leak credentials
        raise BudgetLedgerUnavailable("could not initialize the shared budget ledger") from exc


def _result_data(response: Any) -> dict[str, Any]:
    data = getattr(response, "data", None)
    if isinstance(data, list) and len(data) == 1 and isinstance(data[0], dict):
        data = data[0]
    if not isinstance(data, dict):
        raise BudgetLedgerUnavailable("budget ledger RPC returned an invalid response")
    return data


def _money(value: Any, field: str) -> str:
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise BudgetLedgerError(f"{field} must be a valid decimal amount") from None
    if not amount.is_finite() or amount < 0:
        raise BudgetLedgerError(f"{field} must be a finite, non-negative amount")
    return format(amount.quantize(Decimal("0.000001")), "f")


def reserve_workflow_run(
    *, run_id: str, workflow_id: str, daily_limit_usd: Any
) -> dict[str, Any]:
    """Atomically reserve the remaining daily budget for one in-flight run.

    One active reservation per workflow is intentionally conservative. It
    serializes budgeted runs so concurrent Actions/API invocations cannot each
    observe and spend the same remaining balance.
    """
    limit = _money(daily_limit_usd, "daily_limit_usd")
    if Decimal(limit) <= 0:
        raise BudgetLedgerError("a positive daily limit is required for reservation")
    try:
        uuid.UUID(run_id)
    except (TypeError, ValueError, AttributeError):
        raise BudgetLedgerError("run_id must be a UUID") from None
    if not isinstance(workflow_id, str) or not workflow_id.strip() or len(workflow_id) > 128:
        raise BudgetLedgerError("workflow_id must be 1-128 characters")

    try:
        result = _result_data(
            _client().rpc(
                "agentz_workflow_budget_reserve",
                {
                    "p_run_id": run_id,
                    "p_workflow_id": workflow_id,
                    "p_daily_limit_usd": limit,
                },
            ).execute()
        )
    except BudgetLedgerError:
        raise
    except Exception as exc:  # noqa: BLE001 - a DB error is never a zero balance
        raise BudgetLedgerUnavailable("shared budget reservation failed; live run refused") from exc

    if result.get("approved") is not True:
        reason = result.get("reason")
        if reason == "daily_budget_exhausted":
            raise BudgetExceeded("daily workflow budget exhausted")
        raise BudgetLedgerUnavailable("shared budget ledger refused the reservation")
    return result


def finish_workflow_run(
    *, run_id: str, actual_cost_usd: Any, result_status: str
) -> dict[str, Any]:
    """Persist actual usage for the reserved run, including failed/aborted runs."""
    amount = _money(actual_cost_usd, "actual_cost_usd")
    allowed_statuses = {"ok", "skipped", "failed", "blocked", "interrupted"}
    if result_status not in allowed_statuses:
        raise BudgetLedgerError("invalid workflow result status")
    try:
        uuid.UUID(run_id)
    except (TypeError, ValueError, AttributeError):
        raise BudgetLedgerError("run_id must be a UUID") from None

    try:
        return _result_data(
            _client().rpc(
                "agentz_workflow_budget_finish",
                {
                    "p_run_id": run_id,
                    "p_actual_cost_usd": amount,
                    "p_result_status": result_status,
                },
            ).execute()
        )
    except BudgetLedgerError:
        raise
    except Exception as exc:  # noqa: BLE001 - caller must surface unrecorded spend
        raise BudgetLedgerUnavailable(
            "could not persist final workflow spend; run outcome requires reconciliation"
        ) from exc
