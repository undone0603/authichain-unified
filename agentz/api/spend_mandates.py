"""REST interface for owner-signed, bounded AgentZ spend mandates."""
from __future__ import annotations

from typing import Any, Dict

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from agentz.api.auth import (
    Scope,
    require_scope,
    require_spend_executor_scope,
    require_spend_owner_scope,
)

router = APIRouter(prefix="/agentz/spend", tags=["AgentZ Spend Authority"])
verify_run = require_scope(Scope.RUN)
verify_owner = require_spend_owner_scope()
verify_executor = require_spend_executor_scope()


class SignedSpendMandateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mandate: Dict[str, Any]
    signature_b64: str = Field(min_length=1, max_length=256)


class SpendReservationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: str = Field(min_length=3, max_length=253)
    purpose: str = Field(min_length=1, max_length=80)
    amount_minor: int = Field(gt=0)
    currency: str = Field(min_length=3, max_length=4)
    idempotency_key: str = Field(min_length=16, max_length=128)


class SpendClaimInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    claim_id: str = Field(min_length=16, max_length=128)


class SpendProviderRunInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    claim_id: str = Field(min_length=16, max_length=128)
    provider_run_id: str = Field(min_length=1, max_length=200)
    wallet_before_balance: str = Field(pattern=r"^-?\d+(?:\.\d{1,9})?$")
    wallet_before_as_of: str = Field(min_length=20, max_length=40)
    wallet_step_rate_usd: str = Field(pattern=r"^\d+(?:\.\d{1,9})?$")


class SpendSettlementInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider_transaction_ref: str = Field(min_length=1, max_length=200)
    receipt_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    settled_amount_minor: int = Field(gt=0)
    verified_at: str = Field(min_length=20, max_length=40)
    executor_signature_b64: str = Field(min_length=1, max_length=256)


class SpendReleaseInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(min_length=1, max_length=300)
    verified_at: str = Field(min_length=20, max_length=40)
    executor_signature_b64: str = Field(min_length=1, max_length=256)


def _store():
    from agentz.core.spend_mandate import SpendMandateStore
    return SpendMandateStore()


@router.post("/mandate", dependencies=[Depends(verify_owner)])
async def issue_spend_mandate(data: SignedSpendMandateInput):
    """Install an owner-Ed25519-signed policy; this does not move or top up funds."""
    from agentz.core.spend_mandate import SpendMandateError, SpendDenied
    try:
        with _store() as store:
            return store.activate(data.mandate, data.signature_b64)
    except SpendMandateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except SpendDenied as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except (RuntimeError, OSError) as exc:
        raise HTTPException(status_code=503, detail="Spend authority storage unavailable") from exc


@router.get("/mandate", dependencies=[Depends(verify_owner)])
async def read_spend_mandate():
    with _store() as store:
        mandate = store.get_active()
        return mandate if mandate is not None else {"active": False}


@router.delete("/mandate", dependencies=[Depends(verify_owner)])
async def revoke_spend_mandate():
    with _store() as store:
        store.revoke()
        return {"active": False, "revoked": True}


@router.get("/summary", dependencies=[Depends(verify_run)])
async def spend_authority_summary():
    with _store() as store:
        return store.summary()


@router.post("/reservations", dependencies=[Depends(verify_run)])
async def reserve_spend(data: SpendReservationInput):
    """Reserve within the active signed mandate; no provider call happens here."""
    from agentz.core.spend_mandate import SpendMandateError, SpendDenied
    try:
        with _store() as store:
            reservation = store.reserve(**data.model_dump())
            return {
                "authorized": True,
                "approval_required": False,
                "payment_executed": False,
                "reservation": reservation,
                "next_step": "pass this reservation to a provider adapter that independently enforces the exact provider, amount, currency and idempotency key",
            }
    except SpendMandateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except SpendDenied as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc


@router.get("/reservations/{reservation_id}", dependencies=[Depends(verify_executor)])
async def get_spend_reservation(reservation_id: str):
    """Executor-only lookup; payment adapters must bind checkout to this exact reservation."""
    with _store() as store:
        result = store.get_reservation(reservation_id)
        if result is None:
            raise HTTPException(status_code=404, detail="reservation not found")
        return result


@router.post("/reservations/{reservation_id}/claim", dependencies=[Depends(verify_executor)])
async def claim_spend_execution(reservation_id: str, data: SpendClaimInput):
    """Atomically claim one external provider invocation; repeats are denied."""
    from agentz.core.spend_mandate import SpendMandateError, SpendDenied
    try:
        with _store() as store:
            return store.claim_execution(reservation_id, claim_id=data.claim_id)
    except SpendMandateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except SpendDenied as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc


@router.post("/reservations/{reservation_id}/provider-run", dependencies=[Depends(verify_executor)])
async def bind_spend_provider_run(reservation_id: str, data: SpendProviderRunInput):
    """Persist the provider run ID before polling; prevents duplicate runs after restart."""
    from agentz.core.spend_mandate import SpendMandateError, SpendDenied
    try:
        with _store() as store:
            return store.bind_provider_run(
                reservation_id,
                claim_id=data.claim_id,
                provider_run_id=data.provider_run_id,
                wallet_before_balance=data.wallet_before_balance,
                wallet_before_as_of=data.wallet_before_as_of,
                wallet_step_rate_usd=data.wallet_step_rate_usd,
            )
    except SpendMandateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except SpendDenied as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc


@router.post("/reservations/{reservation_id}/settle", dependencies=[Depends(verify_executor)])
async def settle_spend(reservation_id: str, data: SpendSettlementInput):
    """Record a receipt only after the adapter verifies actual provider settlement."""
    from agentz.core.spend_mandate import SpendMandateError, SpendDenied
    try:
        with _store() as store:
            return store.settle(
                reservation_id,
                provider_transaction_ref=data.provider_transaction_ref,
                receipt_sha256=data.receipt_sha256,
                settled_amount_minor=data.settled_amount_minor,
                verified_at=data.verified_at,
                executor_signature_b64=data.executor_signature_b64,
            )
    except SpendMandateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except SpendDenied as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc


@router.post("/reservations/{reservation_id}/release", dependencies=[Depends(verify_executor)])
async def release_spend(reservation_id: str, data: SpendReleaseInput):
    """Release only when the adapter can prove no charge was made."""
    from agentz.core.spend_mandate import SpendMandateError, SpendDenied
    try:
        with _store() as store:
            return store.release(
                reservation_id,
                reason=data.reason,
                verified_at=data.verified_at,
                executor_signature_b64=data.executor_signature_b64,
            )
    except SpendMandateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except SpendDenied as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
