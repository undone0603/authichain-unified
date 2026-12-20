"""Authenticated AuthiChain paid-review job ingress."""
from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field
router=APIRouter(prefix="/agentz/paid-review",tags=["AgentZ Paid Review"])
class PaidReviewJob(BaseModel):
    model_config=ConfigDict(extra="forbid")
    order_id:str=Field(min_length=12,max_length=80)
    job_id:str=Field(min_length=12,max_length=100)
    service_id:str
    offer_version:str
    amount:int
    currency:str
    payment_status:str
    scope_accepted:bool
    issued_at:int
    expires_at:int
    mcp_endpoint:str
    a2a_agent_card_url:str|None=None
@router.post("/execute")
async def execute_paid_review_job(data:PaidReviewJob,x_authichain_signature:str|None=Header(default=None)):
    from agentz.core.paid_review_executor import execute_paid_review,DuplicatePaidReview,PaidReviewError
    try: return await execute_paid_review(data.model_dump(exclude_unset=True),x_authichain_signature or "")
    except DuplicatePaidReview as exc: raise HTTPException(status_code=409,detail=str(exc)) from exc
    except PaidReviewError as exc: raise HTTPException(status_code=400,detail=str(exc)) from exc
    except RuntimeError as exc: raise HTTPException(status_code=503,detail=str(exc)) from exc
