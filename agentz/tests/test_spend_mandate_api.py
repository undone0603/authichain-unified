"""API auth separation and fail-closed tests for AgentZ spend mandates."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from agentz.api import main as api
from agentz.core import credentials as creds


@pytest.fixture(autouse=True)
def spend_environment(monkeypatch, tmp_path):
    monkeypatch.setattr(creds, "_loaded", True)
    # main's runtime HOLD denies every mutating request with 503 before auth.
    # These tests exercise the spend handlers' own auth, so lift the hold here;
    # test_runtime_hold_still_denies_spend_writes proves the hold covers them.
    monkeypatch.setattr(api, "AGENTZ_RUNTIME_HOLD", False)
    for key in (
        "AGENT_SECRET",
        "AGENT_SECRET_RUN",
        "AGENT_SECRET_SPEND_OWNER",
        "AGENT_SECRET_SPEND_EXECUTOR",
        "AGENTZ_SPEND_OWNER_PUBLIC_KEY_PEM",
        "AGENTZ_SPEND_EXECUTOR_PUBLIC_KEY_PEM",
    ):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("AGENTZ_SPEND_DB", str(tmp_path / "spend.sqlite3"))


@pytest.fixture
def client():
    return TestClient(api.app)


def bearer(value):
    return {"Authorization": f"Bearer {value}"}


def test_runtime_hold_still_denies_spend_writes(monkeypatch, client):
    monkeypatch.setattr(api, "AGENTZ_RUNTIME_HOLD", True)
    monkeypatch.setenv("AGENT_SECRET_SPEND_OWNER", "owner-only-token")
    response = client.post("/agentz/spend/mandate", headers=bearer("owner-only-token"), json={})
    assert response.status_code == 503
    assert response.json()["error"] == "agentz_execution_held"


def test_spend_owner_and_executor_tokens_are_distinct_from_run_and_general(monkeypatch, client):
    monkeypatch.setenv("AGENT_SECRET", "general-token")
    monkeypatch.setenv("AGENT_SECRET_RUN", "run-token")
    monkeypatch.setenv("AGENT_SECRET_SPEND_OWNER", "owner-only-token")
    monkeypatch.setenv("AGENT_SECRET_SPEND_EXECUTOR", "executor-only-token")

    assert client.get("/agentz/spend/mandate", headers=bearer("run-token")).status_code == 401
    assert client.get("/agentz/spend/mandate", headers=bearer("general-token")).status_code == 401
    owner_read = client.get("/agentz/spend/mandate", headers=bearer("owner-only-token"))
    assert owner_read.status_code == 200
    assert owner_read.json() == {"active": False}

    assert client.get(
        "/agentz/spend/reservations/unknown",
        headers=bearer("run-token"),
    ).status_code == 401
    assert client.get(
        "/agentz/spend/reservations/unknown",
        headers=bearer("owner-only-token"),
    ).status_code == 401
    assert client.get(
        "/agentz/spend/reservations/unknown",
        headers=bearer("executor-only-token"),
    ).status_code == 404
    executor_claim_without_executor_auth = client.post(
        "/agentz/spend/reservations/unknown/claim",
        headers=bearer("run-token"),
        json={"claim_id": "executor-claim-test-001"},
    )
    assert executor_claim_without_executor_auth.status_code == 401
    executor_bind_without_executor_auth = client.post(
        "/agentz/spend/reservations/unknown/provider-run",
        headers=bearer("run-token"),
        json={
            "claim_id": "executor-claim-test-001",
            "provider_run_id": "run_123",
            "wallet_before_balance": "12.00",
            "wallet_before_as_of": "2026-12-21T12:00:00Z",
            "wallet_step_rate_usd": "0.016",
        },
    )
    assert executor_bind_without_executor_auth.status_code == 401


def test_missing_spend_owner_and_executor_secrets_fail_closed(client):
    assert client.get("/agentz/spend/mandate", headers=bearer("anything")).status_code == 503
    assert client.get(
        "/agentz/spend/reservations/unknown",
        headers=bearer("anything"),
    ).status_code == 503


def test_run_scope_can_only_reserve_and_never_install_a_mandate(monkeypatch, client):
    monkeypatch.setenv("AGENT_SECRET_RUN", "run-token")
    monkeypatch.setenv("AGENT_SECRET_SPEND_OWNER", "owner-only-token")

    denied_owner_write = client.post(
        "/agentz/spend/mandate",
        headers=bearer("run-token"),
        json={"mandate": {}, "signature_b64": "invalid"},
    )
    assert denied_owner_write.status_code == 401

    summary = client.get("/agentz/spend/summary", headers=bearer("run-token"))
    assert summary.status_code == 200
    assert summary.json()["active"] is False

    denied_agent_reservation = client.post(
        "/agentz/spend/reservations",
        headers=bearer("owner-only-token"),
        json={
            "provider": "agent.tinyfish.ai",
            "purpose": "acquisition_research",
            "amount_minor": 100,
            "currency": "USD",
            "idempotency_key": "test-api-reservation-001",
        },
    )
    assert denied_agent_reservation.status_code == 401
