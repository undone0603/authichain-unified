from __future__ import annotations
from fastapi import HTTPException, Request
from starlette.concurrency import run_in_threadpool
from agentz.core.owner_delegation import DelegationDenied, authorize_live_action, transition_live_action

def authorize_api_request(request: Request, operation: str) -> None:
    try:
        workflow_id = f"api:{operation}"
        action_id = authorize_live_action(workflow_id, {"request_id": request.headers.get("x-agentz-request-id", "")})
        transition_live_action(action_id, "authorized", "running", f"API operation {operation} began")
    except DelegationDenied as exc:
        raise HTTPException(403, "Owner delegation denied for this API operation") from exc

def require_api_delegation(operation: str):
    async def _dependency(request: Request) -> None:
        await run_in_threadpool(authorize_api_request, request, operation)
    _dependency.__name__ = f"require_owner_delegation_{operation}"
    return _dependency
