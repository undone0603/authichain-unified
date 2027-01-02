"""Metered TinyFish automation executor guarded by an AgentZ spend reservation.

This is deliberately separate from agentz.integrations.tinyfish_mcp, which
remains read-only search/fetch. The executor starts no run without:
- a matching, active, reserved AgentZ authorization;
- a pinned owner-approved funding-account reference;
- a live non-negative TinyFish wallet balance and no auto-reload; and
- a one-shot execution claim.

An ambiguous provider outcome is held for manual reconciliation. Never retry
an execution claim or start a second provider run for the same reservation.
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import json
import math
import os
import sys
import uuid
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_CEILING
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx

from agentz.core.spend_mandate import (
    SpendDenied,
    canonical_payload,
    executor_attestation_payload,
)

PROVIDER = "agent.tinyfish.ai"
WALLET_URL = "https://agent.tinyfish.ai/v1/wallet"
RUN_URL = "https://agent.tinyfish.ai/v1/automation/run-async"
RUNS_URL = "https://agent.tinyfish.ai/v1/runs"
STEP_RATE_USD = Decimal("0.016")
MAX_STEPS_ABSOLUTE = 50
MAX_DURATION_SECONDS = 300
TERMINAL_STATES = frozenset({"completed", "failed", "cancelled", "canceled"})
SAFE_AUTO_RELOAD_STATES = frozenset({"unconfigured", "disabled", "off", "false", "none"})


class TinyFishSpendError(RuntimeError):
    """A provider call was refused or could not be safely reconciled."""


def _decimal(value: Any, name: str) -> Decimal:
    try:
        result = Decimal(str(value))
    except (InvalidOperation, ValueError, TypeError):
        raise TinyFishSpendError(f"{name} is missing or is not a valid decimal") from None
    if not result.is_finite():
        raise TinyFishSpendError(f"{name} is not finite")
    return result


def _money_minor(value: Decimal) -> int:
    return int((value * 100).to_integral_value(rounding=ROUND_CEILING))


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def validate_public_https_url(url: str) -> str:
    if not isinstance(url, str) or not url or len(url) > 2048:
        raise TinyFishSpendError("url must be an HTTPS URL no longer than 2048 characters")
    if any(ord(char) < 32 or ord(char) == 127 for char in url):
        raise TinyFishSpendError("url contains control characters")
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise TinyFishSpendError("TinyFish spend automation requires an absolute public HTTPS URL")
    try:
        from agentz.integrations.tinyfish_mcp import public_url
        public_url(url)
    except ValueError as exc:
        raise TinyFishSpendError(str(exc)) from None
    if parsed.username or parsed.password:
        raise TinyFishSpendError("URL credentials are not permitted")
    host = parsed.hostname.lower().rstrip(".")
    if host == "localhost" or host.endswith((".localhost", ".local", ".internal")):
        raise TinyFishSpendError("local/private hostnames are not permitted")
    return url


def _wallet_configuration(wallet: dict[str, Any]) -> Decimal:
    if wallet.get("currency") != "USD":
        raise TinyFishSpendError("TinyFish wallet currency must be USD")
    pending = wallet.get("pending_top_up")
    if pending not in (None, False, "", {}):
        raise TinyFishSpendError("pending wallet top-up state is not empty; spending is blocked")
    auto_reload = wallet.get("auto_reload")
    if isinstance(auto_reload, dict):
        auto_state = auto_reload.get("state")
    else:
        auto_state = auto_reload
    if str(auto_state).strip().lower() not in SAFE_AUTO_RELOAD_STATES:
        raise TinyFishSpendError("TinyFish auto-reload must be unconfigured or disabled")
    meters = ((wallet.get("rates") or {}).get("meters") or [])
    rate_rows = [
        m for m in meters
        if isinstance(m, dict)
        and m.get("label") == "TinyFish Agent"
        and m.get("currency") == "USD"
        and m.get("per") == "step"
    ]
    if len(rate_rows) != 1:
        raise TinyFishSpendError("TinyFish Agent per-step USD rate is not uniquely published")
    rate = _decimal(rate_rows[0].get("unit_amount"), "TinyFish Agent step rate")
    if rate != STEP_RATE_USD:
        raise TinyFishSpendError("TinyFish Agent step rate changed; adapter review is required")
    return rate


def _wallet_preflight(
    wallet: dict[str, Any],
    *,
    reservation_minor: int,
    expected_funding_account_ref: str,
    runtime_funding_account_ref: str,
) -> tuple[Decimal, Decimal]:
    if expected_funding_account_ref != runtime_funding_account_ref:
        raise TinyFishSpendError("runtime funding-account reference does not match the signed reservation")
    rate = _wallet_configuration(wallet)
    balance = _decimal(wallet.get("available_balance"), "available_balance")
    if balance < 0:
        raise TinyFishSpendError("TinyFish wallet balance is negative; spending is blocked")
    if balance < (Decimal(reservation_minor) / 100):
        raise TinyFishSpendError("TinyFish wallet does not cover the complete reservation")
    return balance, rate


def max_steps_for_reservation(reservation_minor: int, requested_steps: int) -> int:
    if isinstance(requested_steps, bool) or not isinstance(requested_steps, int):
        raise TinyFishSpendError("max_steps must be an integer")
    if not 1 <= requested_steps <= MAX_STEPS_ABSOLUTE:
        raise TinyFishSpendError(f"max_steps must be 1-{MAX_STEPS_ABSOLUTE}")
    reserved_usd = Decimal(reservation_minor) / 100
    affordable = int(reserved_usd / STEP_RATE_USD)
    steps = min(requested_steps, affordable)
    if steps < 1:
        raise TinyFishSpendError("reservation cannot cover one TinyFish Agent step")
    return steps


def actual_cost_minor(steps: int, rate: Decimal = STEP_RATE_USD) -> int:
    if isinstance(steps, bool) or not isinstance(steps, int) or steps <= 0:
        raise TinyFishSpendError("provider did not report a positive number of billable steps")
    return _money_minor(Decimal(steps) * rate)


def _load_executor_private_key(path: str):
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    target = Path(path)
    if not target.is_absolute() or not target.is_file():
        raise TinyFishSpendError("executor private-key path must be an existing absolute file")
    try:
        mode = target.stat().st_mode & 0o777
    except OSError:
        raise TinyFishSpendError("executor private-key file cannot be inspected") from None
    if mode & 0o077:
        raise TinyFishSpendError("executor private-key file permissions must be 0600 or stricter")
    try:
        key = serialization.load_pem_private_key(target.read_bytes(), password=None)
    except Exception:
        raise TinyFishSpendError("executor private key is not a readable PEM key") from None
    if not isinstance(key, Ed25519PrivateKey):
        raise TinyFishSpendError("executor private key must be Ed25519")
    return key


class TinyFishSpendExecutor:
    def __init__(
        self,
        *,
        agentz_url: str | None = None,
        executor_token: str | None = None,
        tinyfish_api_key: str | None = None,
        funding_account_ref: str | None = None,
        executor_private_key_path: str | None = None,
        client: httpx.AsyncClient | None = None,
    ):
        self.agentz_url = (agentz_url or os.environ.get(
            "AGENTZ_API_URL", "http://127.0.0.1:8000"
        )).rstrip("/")
        self.executor_token = executor_token or os.environ.get(
            "AGENTZ_SPEND_EXECUTOR_API_TOKEN", ""
        )
        self.tinyfish_api_key = tinyfish_api_key or os.environ.get("AGENTZ_TINYFISH_SPEND_API_KEY", "")
        self.funding_account_ref = funding_account_ref or os.environ.get(
            "AGENTZ_TINYFISH_FUNDING_ACCOUNT_REF", ""
        )
        self.executor_private_key_path = executor_private_key_path or os.environ.get(
            "AGENTZ_SPEND_EXECUTOR_PRIVATE_KEY_PATH", ""
        )
        self._provided_client = client

    def _headers(self) -> dict[str, str]:
        if not self.executor_token:
            raise TinyFishSpendError("AGENTZ_SPEND_EXECUTOR_API_TOKEN is not configured")
        return {"Authorization": f"Bearer {self.executor_token}"}

    def _tinyfish_headers(self) -> dict[str, str]:
        if not self.tinyfish_api_key:
            raise TinyFishSpendError("AGENTZ_TINYFISH_SPEND_API_KEY is not configured for the executor")
        return {"X-API-Key": self.tinyfish_api_key, "Accept": "application/json"}

    async def _get_json(self, client: httpx.AsyncClient, url: str, headers: dict[str, str]) -> dict[str, Any]:
        response = await client.get(url, headers=headers)
        response.raise_for_status()
        payload = response.json()
        if not isinstance(payload, dict):
            raise TinyFishSpendError("provider returned a non-object JSON response")
        return payload

    async def execute(
        self,
        reservation_id: str,
        *,
        url: str,
        goal: str,
        requested_max_steps: int = 10,
        max_duration_seconds: int = 180,
        poll_interval_seconds: float = 2.0,
        max_poll_seconds: int = 360,
    ) -> dict[str, Any]:
        """Execute one already-reserved run. This method never creates a reservation."""
        url = validate_public_https_url(url)
        if not isinstance(goal, str) or not 10 <= len(goal.strip()) <= 2000:
            raise TinyFishSpendError("goal must contain 10-2000 characters")
        if isinstance(max_duration_seconds, bool) or not isinstance(max_duration_seconds, int):
            raise TinyFishSpendError("max_duration_seconds must be an integer")
        if not 1 <= max_duration_seconds <= MAX_DURATION_SECONDS:
            raise TinyFishSpendError(f"max_duration_seconds must be 1-{MAX_DURATION_SECONDS}")
        if not 0.5 <= poll_interval_seconds <= 10:
            raise TinyFishSpendError("poll_interval_seconds must be 0.5-10")
        if not 10 <= max_poll_seconds <= 900:
            raise TinyFishSpendError("max_poll_seconds must be 10-900")
        if not self.funding_account_ref:
            raise TinyFishSpendError("AGENTZ_TINYFISH_FUNDING_ACCOUNT_REF is not configured")
        if not self.executor_private_key_path:
            raise TinyFishSpendError("AGENTZ_SPEND_EXECUTOR_PRIVATE_KEY_PATH is not configured")

        headers = self._headers()
        tf_headers = self._tinyfish_headers()
        own_client = self._provided_client is None
        client = self._provided_client or httpx.AsyncClient(
            timeout=httpx.Timeout(30.0, connect=10.0, read=60.0, write=30.0),
            follow_redirects=False,
        )
        try:
            reservation_url = f"{self.agentz_url}/agentz/spend/reservations/{reservation_id}"
            detail = await self._get_json(client, reservation_url, headers)
            reservation = detail.get("reservation")
            if not isinstance(reservation, dict):
                raise TinyFishSpendError("AgentZ returned no reservation record")
            if not detail.get("mandate_active"):
                raise TinyFishSpendError("signed AgentZ spend mandate is not active")
            if reservation.get("state") != "reserved":
                raise TinyFishSpendError("reservation is not in the reserved state")
            if reservation.get("provider") != PROVIDER:
                raise TinyFishSpendError("reservation provider must be the exact agent.tinyfish.ai host")
            if reservation.get("currency") != "USD":
                raise TinyFishSpendError("reservation currency must be USD")
            if reservation.get("funding_account_ref") != self.funding_account_ref:
                raise TinyFishSpendError("reservation is for a different TinyFish funding-account reference")
            reserved_minor = reservation.get("amount_minor")
            if isinstance(reserved_minor, bool) or not isinstance(reserved_minor, int) or reserved_minor <= 0:
                raise TinyFishSpendError("reservation amount is invalid")
            max_steps = max_steps_for_reservation(reserved_minor, requested_max_steps)

            provider_run_id = reservation.get("provider_run_id")
            if provider_run_id:
                # A previous process already started this run and persisted its
                # ID and wallet baseline. Resume polling only; never issue a
                # second provider invocation or reset the spend baseline.
                if (
                    not reservation.get("wallet_before_balance")
                    or not reservation.get("wallet_before_as_of")
                    or not reservation.get("wallet_step_rate_usd")
                ):
                    raise TinyFishSpendError("bound provider run lacks pre-call wallet evidence; manual reconciliation required")
                before_balance = _decimal(reservation["wallet_before_balance"], "wallet_before_balance")
                before_wallet_as_of = reservation["wallet_before_as_of"]
                rate = _decimal(reservation["wallet_step_rate_usd"], "wallet_step_rate_usd")
                if rate != STEP_RATE_USD:
                    raise TinyFishSpendError("stored TinyFish step rate differs from the reviewed adapter rate")
                current_wallet = await self._get_json(client, WALLET_URL, tf_headers)
                if _wallet_configuration(current_wallet) != rate:
                    raise TinyFishSpendError("TinyFish wallet configuration changed while run was pending")
                run_id = str(provider_run_id)
            else:
                before_wallet = await self._get_json(client, WALLET_URL, tf_headers)
                before_balance, rate = _wallet_preflight(
                    before_wallet,
                    reservation_minor=reserved_minor,
                    expected_funding_account_ref=reservation["funding_account_ref"],
                    runtime_funding_account_ref=self.funding_account_ref,
                )
                before_wallet_as_of = before_wallet.get("as_of")
                if not isinstance(before_wallet_as_of, str) or not before_wallet_as_of:
                    raise TinyFishSpendError("TinyFish wallet response lacks a pre-run timestamp")
                if reservation.get("execution_claim_id") is not None:
                    raise TinyFishSpendError(
                        "execution was claimed but no provider run ID was recorded; manual reconciliation required"
                    )
                claim_id = uuid.uuid4().hex
                claim = await client.post(
                    f"{self.agentz_url}/agentz/spend/reservations/{reservation_id}/claim",
                    headers=headers,
                    json={"claim_id": claim_id},
                )
                claim.raise_for_status()
                claimed = claim.json()
                if not isinstance(claimed, dict) or claimed.get("execution_claim_id") != claim_id:
                    raise TinyFishSpendError("AgentZ did not confirm the one-shot execution claim")

                # Any timeout or ambiguous response from this POST is held;
                # there is intentionally no retry path.
                run_response = await client.post(
                    RUN_URL,
                    headers=tf_headers,
                    json={
                        "url": url,
                        "goal": goal.strip(),
                        "agent_config": {
                            "mode": "strict",
                            "max_steps": max_steps,
                            "max_duration_seconds": max_duration_seconds,
                        },
                    },
                )
                run_response.raise_for_status()
                run_body = run_response.json()
                if not isinstance(run_body, dict) or not isinstance(run_body.get("run_id"), str):
                    raise TinyFishSpendError(
                        "TinyFish accepted no identifiable run ID; reservation is held for reconciliation"
                    )
                run_id = run_body["run_id"]
                bound = await client.post(
                    f"{self.agentz_url}/agentz/spend/reservations/{reservation_id}/provider-run",
                    headers=headers,
                    json={
                        "claim_id": claim_id,
                        "provider_run_id": run_id,
                        "wallet_before_balance": str(before_balance),
                        "wallet_before_as_of": before_wallet_as_of,
                        "wallet_step_rate_usd": str(rate),
                    },
                )
                bound.raise_for_status()

            # Refresh the exact reservation after binding, so the independent
            # executor attestation signs the durable provider_run_id.
            detail = await self._get_json(client, reservation_url, headers)
            reservation = detail.get("reservation")
            if not isinstance(reservation, dict) or reservation.get("provider_run_id") != run_id:
                raise TinyFishSpendError("provider run ID was not durably bound; manual reconciliation required")

            deadline = asyncio.get_running_loop().time() + max_poll_seconds
            while True:
                run = await self._get_json(client, f"{RUNS_URL}/{run_id}", tf_headers)
                status = str(run.get("status", "")).strip().lower()
                if status in TERMINAL_STATES:
                    break
                if asyncio.get_running_loop().time() >= deadline:
                    raise TinyFishSpendError("TinyFish run did not reach a terminal state; reservation remains held")
                await asyncio.sleep(poll_interval_seconds)

            steps = run.get("num_of_steps")
            if steps is None:
                steps = run.get("steps")
            if isinstance(steps, bool) or not isinstance(steps, int) or steps < 0:
                raise TinyFishSpendError("TinyFish run did not return a trustworthy step count; reservation remains held")
            after_wallet = await self._get_json(client, WALLET_URL, tf_headers)
            if _wallet_configuration(after_wallet) != rate:
                raise TinyFishSpendError("TinyFish Agent step rate changed during the run; manual reconciliation required")
            after_balance = _decimal(after_wallet.get("available_balance"), "available_balance")
            wallet_delta = before_balance - after_balance
            expected_cost = Decimal(steps) * rate
            actual_minor = _money_minor(expected_cost) if steps else 0
            if steps == 0 and status in {"failed", "cancelled", "canceled"} and wallet_delta == 0:
                reason = "TinyFish terminal failure with zero billable steps and unchanged wallet"
                verified_at = _utc_now()
                executor_key = _load_executor_private_key(self.executor_private_key_path)
                payload = executor_attestation_payload(
                    reservation,
                    outcome="not_charged",
                    verified_at=verified_at,
                    reason=reason,
                )
                signature = base64.b64encode(executor_key.sign(canonical_payload(payload))).decode("ascii")
                response = await client.post(
                    f"{self.agentz_url}/agentz/spend/reservations/{reservation_id}/release",
                    headers=headers,
                    json={
                        "reason": reason,
                        "verified_at": verified_at,
                        "executor_signature_b64": signature,
                    },
                )
                response.raise_for_status()
                return {"state": "released", "provider_run_id": run_id, "status": status, "steps": 0}

            if steps <= 0:
                raise TinyFishSpendError("zero-step non-failure result is ambiguous; reservation remains held")
            if actual_minor > reserved_minor:
                raise TinyFishSpendError("actual TinyFish step cost exceeded the reserved amount; reservation remains held")
            if after_balance < 0:
                raise TinyFishSpendError("TinyFish wallet became negative; reservation remains held")
            if abs(wallet_delta - expected_cost) > Decimal("0.002"):
                raise TinyFishSpendError("wallet delta does not reconcile to reported TinyFish steps; manual review required")

            receipt = {
                "provider": PROVIDER,
                "provider_run_id": run_id,
                "status": status,
                "num_of_steps": steps,
                "step_rate_usd": str(rate),
                "expected_cost_usd": str(expected_cost),
                "before_wallet_as_of": before_wallet_as_of,
                "after_wallet_as_of": after_wallet.get("as_of"),
                "before_balance": str(before_balance),
                "after_balance": str(after_balance),
                "wallet_delta": str(wallet_delta),
            }
            receipt_sha256 = hashlib.sha256(
                json.dumps(receipt, sort_keys=True, separators=(",", ":")).encode("utf-8")
            ).hexdigest()
            verified_at = _utc_now()
            executor_key = _load_executor_private_key(self.executor_private_key_path)
            attestation = executor_attestation_payload(
                reservation,
                outcome="settled",
                verified_at=verified_at,
                provider_transaction_ref=run_id,
                receipt_sha256=receipt_sha256,
                settled_amount_minor=actual_minor,
            )
            signature = base64.b64encode(
                executor_key.sign(canonical_payload(attestation))
            ).decode("ascii")
            settled = await client.post(
                f"{self.agentz_url}/agentz/spend/reservations/{reservation_id}/settle",
                headers=headers,
                json={
                    "provider_transaction_ref": run_id,
                    "receipt_sha256": receipt_sha256,
                    "settled_amount_minor": actual_minor,
                    "verified_at": verified_at,
                    "executor_signature_b64": signature,
                },
            )
            settled.raise_for_status()
            return {
                "state": "settled",
                "provider_run_id": run_id,
                "provider_status": status,
                "steps": steps,
                "settled_amount_minor": actual_minor,
                "receipt_sha256": receipt_sha256,
            }
        except httpx.HTTPStatusError:
            # Provider/API response bodies can echo data and are not forwarded.
            raise TinyFishSpendError("TinyFish or AgentZ returned an HTTP error; reservation may require reconciliation") from None
        except (httpx.TimeoutException, httpx.TransportError):
            raise TinyFishSpendError("TinyFish or AgentZ request outcome is ambiguous; no retry was attempted") from None
        finally:
            if own_client:
                await client.aclose()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reservation-id", required=True)
    parser.add_argument("--url", required=True)
    parser.add_argument("--goal", required=True)
    parser.add_argument("--max-steps", type=int, default=10)
    parser.add_argument("--max-duration-seconds", type=int, default=180)
    args = parser.parse_args(argv)
    try:
        result = asyncio.run(TinyFishSpendExecutor().execute(
            args.reservation_id,
            url=args.url,
            goal=args.goal,
            requested_max_steps=args.max_steps,
            max_duration_seconds=args.max_duration_seconds,
        ))
        print(json.dumps(result, sort_keys=True))
        return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc), "error_type": type(exc).__name__}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
