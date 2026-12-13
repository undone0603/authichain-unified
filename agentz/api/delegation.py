from __future__ import annotations

from fastapi import HTTPException, Request
from starlette.concurrency import run_in_threadpool

from agentz.core.request_commitment import request_commitment_sha256

from agentz.core.owner_delegation import (
    DelegationDenied,
    authorize_live_action,
    transition_live_action,
)


def api_request_sha256(request: Request, body: bytes) -> str:
    """Bind method, exact route/query and exact raw request-body bytes."""
    return request_commitment_sha256(
        request.method, request.url.path, request.url.query, body
    )

def _authorize_api_request(request: Request, operation: str, request_digest: str) -> None:
    try:
        authorization = authorize_live_action(
            f"api:{operation}",
            {"request_id": request.headers.get("x-agentz-request-id", "")},
            request_sha256=request_digest,
        )
    except DelegationDenied as exc:
        raise HTTPException(403, "Owner delegation denied for this API operation") from exc

    # Preserve the capability immediately after the claim commits. The first
    # transition can commit even when its response is lost; later middleware
    # must report that ambiguity without replaying or guessing the state.
    request.state.agentz_action_authorization = authorization
    try:
        transition_live_action(
            authorization, "authorized", "running",
            f"API operation {operation} began",
        )
    except DelegationDenied as exc:
        request.state.agentz_action_start_indeterminate = True
        raise HTTPException(
            503,
            "Owner action start transition is indeterminate; do not retry this request",
        ) from exc


async def authorize_api_request(request: Request, operation: str) -> None:
    body = await request.body()
    digest = api_request_sha256(request, body)
    await run_in_threadpool(_authorize_api_request, request, operation, digest)


def require_api_delegation(operation: str):
    async def _dependency(request: Request) -> None:
        await authorize_api_request(request, operation)
    _dependency.__name__ = f"require_owner_delegation_{operation}"
    return _dependency
