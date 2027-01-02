"""Offline tests for the separately authorized, reservation-bound TinyFish executor."""
from __future__ import annotations

import asyncio
import base64
import json
from datetime import datetime, timezone
from decimal import Decimal

import httpx
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from agentz.core.spend_mandate import canonical_payload, executor_attestation_payload
from agentz.integrations.tinyfish_spend_executor import (
    TinyFishSpendError,
    TinyFishSpendExecutor,
    _wallet_preflight,
    actual_cost_minor,
    max_steps_for_reservation,
)


def wallet(balance="12.00"):
    return {
        "available_balance": balance,
        "currency": "USD",
        "as_of": datetime.now(timezone.utc).isoformat(),
        "auto_reload": {"state": "unconfigured"},
        "pending_top_up": None,
        "rates": {
            "meters": [{
                "label": "TinyFish Agent",
                "unit_amount": "0.016",
                "currency": "USD",
                "per": "step",
            }]
        },
    }


def test_wallet_preflight_requires_exact_alias_and_fully_funded_reservation():
    state = wallet("12.00")
    balance, rate = _wallet_preflight(
        state,
        reservation_minor=80,
        expected_funding_account_ref="tinyfish:account-$12",
        runtime_funding_account_ref="tinyfish:account-$12",
    )
    assert balance == Decimal("12.00")
    assert rate == Decimal("0.016")
    with pytest.raises(TinyFishSpendError, match="reference"):
        _wallet_preflight(
            state,
            reservation_minor=80,
            expected_funding_account_ref="tinyfish:account-$12",
            runtime_funding_account_ref="tinyfish:other",
        )
    with pytest.raises(TinyFishSpendError, match="cover"):
        _wallet_preflight(
            state,
            reservation_minor=1201,
            expected_funding_account_ref="tinyfish:account-$12",
            runtime_funding_account_ref="tinyfish:account-$12",
        )


@pytest.mark.parametrize("balance", ["-0.104", "-1.00"])
def test_wallet_preflight_rejects_negative_balances(balance):
    with pytest.raises(TinyFishSpendError, match="negative"):
        _wallet_preflight(
            wallet(balance),
            reservation_minor=10,
            expected_funding_account_ref="tinyfish:account-$12",
            runtime_funding_account_ref="tinyfish:account-$12",
        )


def test_wallet_preflight_rejects_reload_topup_and_changed_pricing():
    reload_wallet = wallet()
    reload_wallet["auto_reload"] = {"state": "enabled"}
    with pytest.raises(TinyFishSpendError, match="auto-reload"):
        _wallet_preflight(
            reload_wallet,
            reservation_minor=10,
            expected_funding_account_ref="tinyfish:account-$12",
            runtime_funding_account_ref="tinyfish:account-$12",
        )

    topup_wallet = wallet()
    topup_wallet["pending_top_up"] = {"amount_usd": "10.00"}
    with pytest.raises(TinyFishSpendError, match="top-up"):
        _wallet_preflight(
            topup_wallet,
            reservation_minor=10,
            expected_funding_account_ref="tinyfish:account-$12",
            runtime_funding_account_ref="tinyfish:account-$12",
        )

    repriced = wallet()
    repriced["rates"]["meters"][0]["unit_amount"] = "0.02"
    with pytest.raises(TinyFishSpendError, match="rate changed"):
        _wallet_preflight(
            repriced,
            reservation_minor=10,
            expected_funding_account_ref="tinyfish:account-$12",
            runtime_funding_account_ref="tinyfish:account-$12",
        )


def test_step_count_is_bounded_by_reserved_cents_and_actual_cost_rounds_up():
    assert max_steps_for_reservation(80, 50) == 50
    assert max_steps_for_reservation(16, 50) == 10
    assert actual_cost_minor(1) == 2
    assert actual_cost_minor(10) == 16
    assert actual_cost_minor(50) == 80
    with pytest.raises(TinyFishSpendError):
        max_steps_for_reservation(1, 50)
    with pytest.raises(TinyFishSpendError):
        max_steps_for_reservation(80, 51)


def test_executor_key_file_must_be_private(tmp_path):
    key = Ed25519PrivateKey.generate()
    path = tmp_path / "executor.pem"
    path.write_bytes(key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ))
    path.chmod(0o644)
    executor = TinyFishSpendExecutor(
        executor_token="exec",
        tinyfish_api_key="tf-key",
        funding_account_ref="tinyfish:account-$12",
        executor_private_key_path=str(path),
    )
    with pytest.raises(TinyFishSpendError, match="permissions"):
        from agentz.integrations.tinyfish_spend_executor import _load_executor_private_key
        _load_executor_private_key(str(path))


def _reservation():
    return {
        "reservation_id": "res_0001",
        "mandate_id": "mandate_test_0001",
        "idempotency_key": "idempotency_test_0001",
        "funding_account_ref": "tinyfish:account-$12",
        "provider": "agent.tinyfish.ai",
        "purpose": "acquisition_research",
        "amount_minor": 30,
        "currency": "USD",
        "state": "reserved",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "execution_claim_id": None,
        "provider_run_id": None,
    }


def _executor(tmp_path, handler, *, balance="12.00"):
    private = Ed25519PrivateKey.generate()
    public = private.public_key()
    key_path = tmp_path / "executor.pem"
    key_path.write_bytes(private.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ))
    key_path.chmod(0o600)
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    executor = TinyFishSpendExecutor(
        agentz_url="http://127.0.0.1:8000",
        executor_token="executor-api-token",
        tinyfish_api_key="tinyfish-spend-api-key",
        funding_account_ref="tinyfish:account-$12",
        executor_private_key_path=str(key_path),
        client=client,
    )
    return executor, client, private, public


def test_executor_runs_once_binds_run_and_settles_actual_wallet_cost(tmp_path):
    reservation = _reservation()
    state = {"wallet_calls": 0, "run_calls": 0, "claim_calls": 0, "bound": False, "settled": None}
    private = Ed25519PrivateKey.generate()
    public = private.public_key()
    key_path = tmp_path / "executor.pem"
    key_path.write_bytes(private.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ))
    key_path.chmod(0o600)

    async def handler(request: httpx.Request):
        path = request.url.path
        if path == "/agentz/spend/reservations/res_0001" and request.method == "GET":
            return httpx.Response(200, json={
                "reservation": dict(reservation),
                "mandate_active": True,
            })
        if path == "/v1/wallet" and request.method == "GET":
            state["wallet_calls"] += 1
            return httpx.Response(200, json=wallet("12.00" if state["wallet_calls"] == 1 else "11.84"))
        if path == "/agentz/spend/reservations/res_0001/claim" and request.method == "POST":
            state["claim_calls"] += 1
            payload = json.loads(request.content)
            reservation["execution_claim_id"] = payload["claim_id"]
            reservation["execution_claimed_at"] = datetime.now(timezone.utc).isoformat()
            return httpx.Response(200, json=dict(reservation))
        if path == "/v1/automation/run-async" and request.method == "POST":
            state["run_calls"] += 1
            assert request.headers["X-API-Key"] == "tinyfish-spend-api-key"
            payload = json.loads(request.content)
            assert payload["agent_config"] == {
                "mode": "strict",
                "max_steps": 10,
                "max_duration_seconds": 180,
            }
            return httpx.Response(200, json={"run_id": "run_abc123"})
        if path == "/agentz/spend/reservations/res_0001/provider-run" and request.method == "POST":
            payload = json.loads(request.content)
            assert payload["claim_id"] == reservation["execution_claim_id"]
            assert payload["provider_run_id"] == "run_abc123"
            assert payload["wallet_before_balance"] == "12.00"
            reservation.update({
                "provider_run_id": payload["provider_run_id"],
                "wallet_before_balance": payload["wallet_before_balance"],
                "wallet_before_as_of": payload["wallet_before_as_of"],
                "wallet_step_rate_usd": payload["wallet_step_rate_usd"],
            })
            state["bound"] = True
            return httpx.Response(200, json=dict(reservation))
        if path == "/v1/runs/run_abc123" and request.method == "GET":
            assert state["bound"]
            return httpx.Response(200, json={"status": "completed", "num_of_steps": 10})
        if path == "/agentz/spend/reservations/res_0001/settle" and request.method == "POST":
            payload = json.loads(request.content)
            assert payload["provider_transaction_ref"] == "run_abc123"
            assert payload["settled_amount_minor"] == 16
            expected = executor_attestation_payload(
                reservation,
                outcome="settled",
                verified_at=payload["verified_at"],
                provider_transaction_ref=payload["provider_transaction_ref"],
                receipt_sha256=payload["receipt_sha256"],
                settled_amount_minor=payload["settled_amount_minor"],
            )
            public.verify(
                base64.b64decode(payload["executor_signature_b64"]),
                canonical_payload(expected),
            )
            state["settled"] = payload
            return httpx.Response(200, json={"state": "settled"})
        raise AssertionError(f"Unexpected mock request: {request.method} {request.url}")

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    executor = TinyFishSpendExecutor(
        agentz_url="http://127.0.0.1:8000",
        executor_token="executor-api-token",
        tinyfish_api_key="tinyfish-spend-api-key",
        funding_account_ref="tinyfish:account-$12",
        executor_private_key_path=str(key_path),
        client=client,
    )
    try:
        result = asyncio.run(executor.execute(
            "res_0001",
            url="https://example.com/prospect",
            goal="Collect public contact and qualification details",
            requested_max_steps=10,
        ))
    finally:
        asyncio.run(client.aclose())

    assert result["state"] == "settled"
    assert result["settled_amount_minor"] == 16
    assert state["claim_calls"] == 1
    assert state["run_calls"] == 1
    assert state["bound"] is True
    assert state["settled"] is not None


def test_negative_wallet_stops_before_execution_claim(tmp_path):
    reservation = _reservation()
    state = {"claim_calls": 0, "run_calls": 0}

    async def handler(request: httpx.Request):
        if request.url.path.endswith("/reservations/res_0001") and request.method == "GET":
            return httpx.Response(200, json={"reservation": reservation, "mandate_active": True})
        if request.url.path == "/v1/wallet":
            return httpx.Response(200, json=wallet("-0.104"))
        if request.url.path.endswith("/claim"):
            state["claim_calls"] += 1
            return httpx.Response(500)
        if request.url.path == "/v1/automation/run-async":
            state["run_calls"] += 1
            return httpx.Response(200, json={"run_id": "must-not-run"})
        raise AssertionError(f"Unexpected request {request.url}")

    executor, client, _, _ = _executor(tmp_path, handler)
    try:
        with pytest.raises(TinyFishSpendError, match="negative"):
            asyncio.run(executor.execute(
                "res_0001",
                url="https://example.com",
                goal="Inspect public acquisition opportunity",
            ))
    finally:
        asyncio.run(client.aclose())
    assert state == {"claim_calls": 0, "run_calls": 0}


def test_ambiguous_start_failure_is_not_retried(tmp_path):
    reservation = _reservation()
    state = {"run_calls": 0, "claim_calls": 0}

    async def handler(request: httpx.Request):
        if request.url.path.endswith("/reservations/res_0001") and request.method == "GET":
            return httpx.Response(200, json={"reservation": dict(reservation), "mandate_active": True})
        if request.url.path == "/v1/wallet" and request.method == "GET":
            return httpx.Response(200, json=wallet("12.00"))
        if request.url.path.endswith("/claim") and request.method == "POST":
            state["claim_calls"] += 1
            reservation["execution_claim_id"] = json.loads(request.content)["claim_id"]
            return httpx.Response(200, json=dict(reservation))
        if request.url.path == "/v1/automation/run-async" and request.method == "POST":
            state["run_calls"] += 1
            raise httpx.ReadTimeout("response lost after send")
        raise AssertionError(f"Unexpected request {request.url}")

    executor, client, _, _ = _executor(tmp_path, handler)
    try:
        with pytest.raises(TinyFishSpendError, match="ambiguous"):
            asyncio.run(executor.execute(
                "res_0001",
                url="https://example.com",
                goal="Inspect public acquisition opportunity",
            ))
        with pytest.raises(TinyFishSpendError, match="manual reconciliation"):
            asyncio.run(executor.execute(
                "res_0001",
                url="https://example.com",
                goal="Inspect public acquisition opportunity",
            ))
    finally:
        asyncio.run(client.aclose())
    assert state == {"claim_calls": 1, "run_calls": 1}
