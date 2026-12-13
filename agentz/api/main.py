"""
agentz.api.main
---------------
FastAPI Gateway for the AgentZ Autonomous Trust Infrastructure.
Exposes core agents for Mobile, GPT, and Third-party integrations.
"""
import asyncio

from fastapi import FastAPI, Header, HTTPException, Depends, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from typing import List, Dict, Any, Optional

from agentz.api.auth import Scope, require_scope
from agentz.api.delegation import authorize_api_request, api_request_sha256, require_api_delegation
from agentz.api.cors import CORS_HEADERS, CORS_METHODS, cors_allow_origins
from agentz.api.mode_contract import resolve_execution_mode
from agentz.api.session_credentials import (
    apply_session_credential,
    session_credential_status,
)

from agentz.core.credentials import get
from supabase import create_client, Client

# Heavy agentz.core.* modules (scout/builder/media/llm/web3) are imported
# inside the endpoints that need them so uvicorn can boot /health with a
# lean pip set on Cloudflare Containers.

app = FastAPI(
    title="AgentZ: Authentic Economy API",
    description="Unified API for AuthiChain, GovChain, StrainChain, and QRON.",
    version="1.0.0"
)

@app.middleware("http")
async def finalize_agentz_action_lifecycle(request: Request, call_next):
    from agentz.core.owner_delegation import DelegationDenied, transition_live_action
    authorization = None
    try:
        response = await call_next(request)
    except asyncio.CancelledError:
        authorization = getattr(request.state, "agentz_action_authorization", None)
        if authorization is not None and not getattr(request.state, "agentz_action_start_indeterminate", False):
            expected = "authorized" if getattr(request.state, "agentz_action_claim_indeterminate", False) else "running"
            task = asyncio.create_task(run_in_threadpool(
                transition_live_action, authorization, expected,
                "reconciliation_required", "ASGI task cancelled; side-effect outcome uncertain",
            ))
            task.add_done_callback(lambda done: done.exception() if not done.cancelled() else None)
            try:
                await asyncio.shield(task)
            except BaseException:
                pass
        raise
    except Exception:
        authorization = getattr(request.state, "agentz_action_authorization", None)
        if authorization is not None:
            if getattr(request.state, "agentz_action_claim_indeterminate", False):
                try:
                    await run_in_threadpool(
                        transition_live_action, authorization, "authorized",
                        "reconciliation_required", "Claim response indeterminate; handler was not dispatched",
                    )
                except DelegationDenied:
                    pass
                return JSONResponse(status_code=503, content={
                    "detail": "Claim outcome indeterminate; action not dispatched; do not retry",
                    "action_id": authorization.action_id,
                })
            if getattr(request.state, "agentz_action_start_indeterminate", False):
                return JSONResponse(
                    status_code=503,
                    content={
                        "detail": "Initial action transition is indeterminate; do not retry",
                        "action_id": authorization.action_id,
                    },
                )
            try:
                await run_in_threadpool(
                    transition_live_action, authorization, "running",
                    "reconciliation_required", "API handler raised; side-effect outcome uncertain",
                )
            except DelegationDenied:
                return JSONResponse(
                    status_code=503,
                    content={"detail": "API action lifecycle receipt indeterminate; do not retry with a new request ID",
                             "action_id": authorization.action_id},
                )
        raise
    authorization = getattr(request.state, "agentz_action_authorization", None)
    if authorization is not None and getattr(request.state, "agentz_action_claim_indeterminate", False):
        try:
            await run_in_threadpool(
                transition_live_action, authorization, "authorized",
                "reconciliation_required", "Claim response indeterminate; handler was not dispatched",
            )
        except DelegationDenied:
            pass
        return JSONResponse(status_code=503, content={
            "detail": "Claim outcome indeterminate; action not dispatched; do not retry",
            "action_id": authorization.action_id,
        })
    if authorization is not None and getattr(request.state, "agentz_action_start_indeterminate", False):
        return JSONResponse(
            status_code=503,
            content={
                "detail": "Initial action transition is indeterminate; do not retry",
                "action_id": authorization.action_id,
            },
        )
    if authorization is not None:
        if response.status_code < 400:
            next_state = "awaiting_external_result"
            reason = "API operation returned; independent verification remains pending"
        else:
            next_state = "reconciliation_required"
            reason = "API operation returned an error; side-effect outcome uncertain"
        try:
            await run_in_threadpool(
                transition_live_action, authorization, "running", next_state, reason,
            )
        except DelegationDenied:
            return JSONResponse(
                status_code=503,
                content={"detail": "API action lifecycle receipt indeterminate; do not retry with a new request ID"},
            )
    return response

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_allow_origins(),
    allow_credentials=True,
    allow_methods=list(CORS_METHODS),
    allow_headers=list(CORS_HEADERS),
)


@app.on_event("startup")
async def enforce_build_source_binding() -> None:
    """Refuse to serve any endpoint from an unbound or mismatched image."""
    from agentz.core.release_identity import verify_source_binding
    verify_source_binding()

# --- Dependency ---
def get_supabase():
    url = get("supabase_url")
    key = get("supabase_service_key")
    # Initialize without deprecated timeout/verify params to silence warnings.
    # The client will use the default httpx client internally.
    return create_client(url, key)

# Fail closed: with no agent_secret / scoped secret configured there is no
# token anyone should hold. AGENT_SECRET still satisfies every scope when it
# is the only token (or when it remains set alongside scoped tokens).
verify_token = require_scope(Scope.RUN)
verify_read_token = require_scope(Scope.READ)
verify_credentials_token = require_scope(Scope.CREDENTIALS)

# --- Models ---
class ProductCreate(BaseModel):
    name: str
    brand: str
    vertical: str
    metadata: Optional[Dict[str, Any]] = {}

class ScanInput(BaseModel):
    product_id: str
    wallet: str
    # Signed provenance record (protocol/SPEC.md) and optional anchor. Without
    # a record the signature is not checked and the scan is not verified.
    record: Optional[Dict[str, Any]] = None
    anchor: Optional[Dict[str, Any]] = None

# --- Endpoints ---

@app.get("/health")
async def health():
    return {"status": "sovereign", "network": "Polygon"}


@app.get("/identity")
async def identity():
    """AgentZ's own Agent ID, DID documents and key-possession status. No secrets."""
    from agentz.core.identity import identity_status
    return identity_status()

@app.get("/scout/{city}")
async def api_scout(city: str, token: bool = Depends(verify_token)):
    from agentz.core.scout import scout_businesses
    results = await scout_businesses(city)
    return {"city": city, "candidates": results}

@app.post("/products")
async def api_create_product(data: ProductCreate, request: Request, supabase: Client = Depends(get_supabase), token: bool = Depends(verify_token)):
    await authorize_api_request(request, "api_create_product")
    from agentz.core.blockchain import ChainSigningRefused
    from agentz.core.builder import create_product_identity
    try:
        return await create_product_identity(supabase, data.dict())
    except ChainSigningRefused as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc

@app.post("/scan", dependencies=[Depends(verify_token), Depends(require_api_delegation("api_scan"))])
async def api_scan(data: ScanInput, supabase: Client = Depends(get_supabase)):
    """Operator-only. Writes the product's score and can issue $QRON.

    `verified` comes from assess_scans, which requires a checked signature and
    a location check that actually ran. The signature is checked by the
    reference verifier (agentz.core.signature); without a record, a trusted
    issuer list or a product subject_id it stays "not_checked".
    """
    from agentz.core.media import generate_story_mode
    from agentz.core.signature import check_scan_signature
    from agentz.core.trust import assess_scans
    from agentz.core.growth import reward_repeat_scans

    product = (
        supabase.table("products").select("metadata").eq("id", data.product_id)
        .single().execute().data
    ) or {}
    signature = await check_scan_signature(
        data.record,
        data.anchor,
        (product.get("metadata") or {}).get("subject_id"),
    )
    # The Atomic Action
    assessment = await assess_scans(
        supabase, data.product_id, signature_valid=signature["signature_valid"]
    )
    narration = await generate_story_mode(supabase, data.product_id)
    reward = None
    if assessment["verified"]:
        reward = await reward_repeat_scans(supabase, data.wallet, data.product_id)

    return {
        "verified": assessment["verified"],
        "authenticity_score": assessment["score"],
        "checks": {**assessment["checks"], "signature_reason": signature["reason"]},
        "storymode_url": narration,
        "reward": reward
    }

@app.get("/marketplace")
async def api_marketplace(supabase: Client = Depends(get_supabase)):
    from agentz.core.aggregator import generate_marketplace_manifest
    return await generate_marketplace_manifest(supabase)

@app.post("/redeem", dependencies=[Depends(verify_token), Depends(require_api_delegation("api_redeem"))])
async def api_redeem(wallet: str, amount: float, business_id: str, supabase: Client = Depends(get_supabase)):
    """Operator-only. Records a redemption without checking a $QRON balance
    or burning anything on-chain; the response says `simulated: true`. Needs a
    real balance check and burn before it is opened to users."""
    from agentz.core.redemption import burn_qron_for_discount
    return await burn_qron_for_discount(supabase, wallet, amount, business_id)

# --- Public Network Stats (No Auth Required) ---

@app.get("/network/pulses")
async def api_network_pulses(limit: int = 50, supabase: Client = Depends(get_supabase)):
    from agentz.core.network import get_live_scan_pulses
    return await get_live_scan_pulses(supabase, limit=limit)

@app.get("/network/summary")
async def api_network_summary(supabase: Client = Depends(get_supabase)):
    from agentz.core.network import get_network_summary
    return await get_network_summary(supabase)

# --- GPT Schema Export ---
@app.get("/results")
async def get_operational_results():
    """Lists the report and agreement files AgentZ has written.

    Counts are derived from what is on disk. This used to also return a
    hard-coded deal count and ARR figure, which no data backed.
    """
    import glob
    from pathlib import Path

    reports = glob.glob("agentz/logs/reports/*.md")
    agreements = glob.glob("agentz/logs/agreements/*.md")

    return {
        "reports": [Path(p).name for p in reports],
        "agreements": [Path(p).name for p in agreements],
        "report_count": len(reports),
        "agreement_count": len(agreements),
    }

# --- AgentZ Fleet Endpoints (for OpenClaw bridge and CLI) ---

@app.get("/agents", dependencies=[Depends(verify_read_token)])
async def api_list_agents():
    """List all registered agents."""
    from agentz.agents.pipeline import ALL_AGENTS
    return {
        "agents": [
            {"name": cls.name, "system_prompt": cls.system_prompt}
            for cls in ALL_AGENTS
        ]
    }


@app.get("/workflows", dependencies=[Depends(verify_read_token)])
async def api_list_workflows():
    """List all registered workflows from the registry."""
    from agentz.core.runner import load_registry
    registry = load_registry()
    return {
        "workflows": [
            {
                "id": wf.id,
                "title": wf.title,
                "priority": wf.priority,
                "handler": wf.handler,
                "type": wf.type,
                "estimated_minutes": wf.estimated_minutes,
            }
            for wf in registry.values()
        ]
    }


async def _read_json_object(request: Request) -> dict:
    try:
        body = await request.json()
    except Exception:
        return {}
    return body if isinstance(body, dict) else {}


@app.post("/workflows/{workflow_id}/run", dependencies=[Depends(verify_token)])
async def api_run_workflow(
    workflow_id: str,
    request: Request,
    mode: Optional[str] = Query(None),
    live: bool = Query(False),
):
    """Run a single workflow by ID.

    `mode` is accepted as a query param *or* JSON body (claw chat used to
    send only the body, which FastAPI ignored). Architect / *email*
    workflows stay dry-run unless `live=true`.
    """
    from agentz.core.runner import load_registry, execute
    from agentz.core.modes import parse_mode

    registry = load_registry()
    wf = registry.get(workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail=f"Workflow '{workflow_id}' not found")

    body = await _read_json_object(request)
    header_request_id = request.headers.get("x-agentz-request-id")
    if header_request_id and "request_id" in body and body["request_id"] != header_request_id:
        raise HTTPException(status_code=400, detail="request_id does not match X-AgentZ-Request-ID")
    if "request_id" not in body and header_request_id:
        body["request_id"] = header_request_id
    resolved, coerced, live_flag = resolve_execution_mode(
        query_mode=mode,
        body=body,
        live_query=live,
        workflow_id=workflow_id,
        endpoint="workflow",
    )
    m = parse_mode(resolved)
    result = execute(
        wf, m, verbose=False, parameters=body,
        authorization_request_sha256=api_request_sha256(request, await request.body()),
    )
    return {
        "workflow_id": result.workflow_id,
        "status": result.status,
        "notes": result.notes,
        "error": result.error,
        "duration_s": result.duration_s,
        "mode": resolved,
        "coerced_to_dry_run": coerced,
        "live": live_flag,
    }


@app.post("/architect/cycle", dependencies=[Depends(verify_token)])
async def api_architect_cycle(
    request: Request,
    mode: Optional[str] = Query(None),
    live: bool = Query(False),
    goal: str = Query(""),
):
    """
    Run a Unified Architect cycle. Returns the full cycle report.

    Fail-closed to dry-run unless `live=true` (query or JSON). JSON `mode`
    is honored the same way as `/workflows/{id}/run`.
    """
    from agentz.core.architect import ArchitectAgent
    from agentz.core.modes import parse_mode

    body = await _read_json_object(request)
    resolved, coerced, live_flag = resolve_execution_mode(
        query_mode=mode,
        body=body,
        live_query=live,
        workflow_id="architect_cycle",
        endpoint="architect",
    )
    m = parse_mode(resolved)
    if live_flag:
        await authorize_api_request(request, "api_architect_cycle")
    architect = ArchitectAgent()
    effective_goal = (
        goal
        or (body.get("goal") if isinstance(body.get("goal"), str) else "")
        or "Assess fleet health, fix failing workflows, and run priority jobs."
    )
    # run_cycle is synchronous and can block for the whole plan budget
    # (AGENTZ_PLAN_TIMEOUT); keep it off the event loop so /health and other
    # requests are still served meanwhile.
    report = await run_in_threadpool(
        architect.run_cycle, goal=effective_goal, mode=m, verbose=False
    )
    return {
        "report": report.to_dict(),
        "mode": resolved,
        "coerced_to_dry_run": coerced,
        "live": live_flag,
    }


@app.post("/credentials/{key}", dependencies=[Depends(verify_credentials_token), Depends(require_api_delegation("api_set_session_credential"))])
async def api_set_session_credential(key: str, request: Request):
    """Push an allowlisted session cookie into the live AgentZ process.

    Allowed keys: linkedin_session, linkedin_jsessionid, reddit_session,
    twitter_session. Body is `{"value": "..."}`. The value is never echoed.
    """
    body = await _read_json_object(request)
    value = body.get("value")
    if not isinstance(value, str):
        raise HTTPException(status_code=400, detail="body.value must be a string")
    try:
        return apply_session_credential(key, value)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/credentials/{key}/status", dependencies=[Depends(verify_credentials_token)])
async def api_session_credential_status(key: str):
    """Presence/length of an allowlisted session cookie. Never returns the value."""
    try:
        return session_credential_status(key)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# --- Launch Governor Endpoints ---

@app.get("/launch/state", dependencies=[Depends(verify_read_token)])
async def api_launch_state():
    """Get the current launch stage and gate assessment."""
    from agentz.core.launch_state import LaunchStateMachine
    sm = LaunchStateMachine()
    assessment = sm.assess_stage()
    return {
        "current_stage": sm.current_stage.value,
        "entered_at": sm._state.get("entered_at", ""),
        "assessment": {
            "total_gates": assessment.total_gates,
            "passed": assessment.passed,
            "failed": assessment.failed,
            "ready_to_advance": assessment.ready_to_advance,
            "blocking_gates": assessment.blocking_gates,
            "gates": [
                {"id": g.id, "description": g.description, "passed": g.passed}
                for g in assessment.gates
            ],
        },
    }


@app.get("/launch/score", dependencies=[Depends(verify_read_token)])
async def api_launch_score():
    """Get the current Launch Score with breakdown."""
    from agentz.core.launch_state import LaunchStateMachine
    from agentz.core.launch_score import calculate_launch_score
    sm = LaunchStateMachine()
    stage = sm.current_stage.value
    score = calculate_launch_score({"stage": stage}, stage)
    return score.to_dict()


@app.post("/launch/governor/cycle", dependencies=[Depends(verify_token)])
async def api_governor_cycle(
    request: Request,
    mode: Optional[str] = Query(None),
    live: bool = Query(False),
    budget: Optional[float] = Query(None),
):
    """
    Run one Launch Governor cycle (observe→measure→plan→execute→verify).

    Same dry-run-by-default contract as `/architect/cycle`: query/body `mode`
    is resolved through `resolve_execution_mode`. Confirm/auto require
    `live=true`. Default daily budget remains 50 USD.
    """
    from agentz.core.governor import DEFAULT_DAILY_BUDGET_USD, LaunchGovernor
    from agentz.core.modes import parse_mode

    body = await _read_json_object(request)
    resolved, coerced, live_flag = resolve_execution_mode(
        query_mode=mode,
        body=body,
        live_query=live,
        workflow_id="governor_cycle",
        endpoint="governor",
    )
    body_budget = body.get("budget")
    daily_budget = (
        budget
        if budget is not None
        else body_budget if isinstance(body_budget, (int, float)) else DEFAULT_DAILY_BUDGET_USD
    )
    if live_flag:
        await authorize_api_request(request, "api_governor_cycle")
    governor = LaunchGovernor(mode=parse_mode(resolved), daily_budget=float(daily_budget))
    cycle = governor.run_cycle(verbose=False)
    return {
        "cycle": cycle.to_dict(),
        "mode": resolved,
        "coerced_to_dry_run": coerced,
        "live": live_flag,
    }


@app.get("/launch/specialists", dependencies=[Depends(verify_read_token)])
async def api_launch_specialists():
    """Get status of all six specialist agents."""
    from agentz.core.specialists import ALL_SPECIALISTS
    statuses = {}
    for name, cls in ALL_SPECIALISTS.items():
        specialist = cls()
        result = specialist.assess({"stage": "BETA_READY"})
        statuses[name] = {
            "healthy": result.healthy,
            "findings": result.findings,
            "metrics": result.metrics,
            "recommended_actions": result.recommended_actions,
            "veto": result.veto,
        }
    return {"specialists": statuses}


# --- Deployment Control Plane ---
@app.get("/control-plane/state", dependencies=[Depends(verify_read_token)], tags=["Control Plane"])
async def api_control_plane_state():
    """Return normalized GitHub/GitLab/Vercel/Cloudflare deployment state."""
    from agentz.control_plane import collect_state
    return collect_state()


# --- GPT Schema Export ---
@app.get("/openapi.json", include_in_schema=False)
async def get_openapi_json():
    return app.openapi()

# --- SSE (Server-Sent Events) for real-time monitoring ---
from agentz.api.sse import router as sse_router
app.include_router(sse_router)

# Opt-in localhost-only microphone + still-image observation console.
from agentz.api.voice_vision import router as voice_vision_router
app.include_router(voice_vision_router)


# --- Local AgentZ browser executor (read-only, allowlisted) ---
class BrowserTaskInput(BaseModel):
    task: str


@app.post("/agentz/browser/tasks", dependencies=[Depends(verify_token), Depends(require_api_delegation("api_agentz_browser_task"))], tags=["AgentZ Browser"])
async def api_agentz_browser_task(data: BrowserTaskInput):
    """Inspect fixed GitHub pages using the configured local browser executor.

    Never accepts arbitrary URLs, browser commands, or deployment actions.
    """
    from agentz.core.browser_executor import execute_browser_task
    try:
        return await run_in_threadpool(execute_browser_task, data.task)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except (RuntimeError, OSError) as exc:
        raise HTTPException(status_code=503, detail=str(exc))


class PublicNavigateInput(BaseModel):
    url: str


@app.post("/agentz/browser/navigate", dependencies=[Depends(verify_token), Depends(require_api_delegation("api_agentz_public_navigate"))], tags=["AgentZ Browser"])
async def api_agentz_public_navigate(data: PublicNavigateInput):
    """Read public HTTPS pages using a network-isolated local browser."""
    from agentz.core.public_navigation import navigate_public
    try:
        return await run_in_threadpool(navigate_public, data.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except (RuntimeError, OSError) as exc:
        raise HTTPException(status_code=503, detail=str(exc))


class NotaryInput(BaseModel):
    sha256: str


@app.post("/agentz/notary", dependencies=[Depends(verify_token), Depends(require_api_delegation("api_agentz_notary"))], tags=["AgentZ Notary"])
async def api_agentz_notary(data: NotaryInput):
    """Operator stamp: sign a SHA-256 with AgentZ's key and anchor it via OpenTimestamps.

    The public paid stamp is sold by the edge worker over Lightning (POST /api/notary,
    docs/strategy/LIGHTNING_L402.md), which calls this endpoint with the operator token.
    """
    from agentz.core.notary import notarize
    try:
        return await run_in_threadpool(notarize, data.sha256)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except (RuntimeError, OSError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)[:300])


class ResearchInput(BaseModel):
    question: str
    n: int = 3


@app.post("/agentz/research", dependencies=[Depends(verify_token), Depends(require_api_delegation("api_agentz_research"))], tags=["AgentZ Browser"])
async def api_agentz_research(data: ResearchInput):
    """Read-only research: TinyFish search, then the top 1-5 results read through
    the network-isolated browser. Returns cited sources; page text is untrusted."""
    from agentz.core.web_research import research
    try:
        return await run_in_threadpool(research, data.question, data.n)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except (RuntimeError, OSError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)[:300])


class ProtectedDispatchInput(BaseModel):
    expected_sha: str


@app.post("/agentz/github/dispatch-protected", dependencies=[Depends(verify_token), Depends(require_api_delegation("api_agentz_dispatch_protected"))], tags=["AgentZ Release"])
async def api_agentz_dispatch_protected(data: ProtectedDispatchInput):
    """Dispatch existing SHA-pinned workflow only after scoped authorization.

    Remote callers cannot assert authorization or release gate status.\n    Dispatch is disabled until server-side verified attestations are wired.
    """
    from agentz.core.protected_dispatch import dispatch_protected_release
    try:
        return await run_in_threadpool(
            dispatch_protected_release, data.expected_sha,
            authorized=False, release_gate_passed=False
        )
    except (ValueError, PermissionError) as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except (RuntimeError, OSError) as exc:
        raise HTTPException(status_code=503, detail=str(exc))


class Arm64EvidenceDispatchInput(BaseModel):
    expected_sha: str


@app.post("/agentz/github/dispatch-arm64-evidence", dependencies=[Depends(verify_token), Depends(require_api_delegation("api_agentz_dispatch_arm64_evidence"))], tags=["AgentZ Evidence"])
async def api_agentz_dispatch_arm64_evidence(
    data: Arm64EvidenceDispatchInput,
    x_agentz_evidence_operator_token: str = Header(None),
):
    """Evidence-only workflow; authenticating the caller is not a CI gate."""
    from agentz.core.evidence_build_dispatch import GateBlocked, dispatch_arm64_evidence
    try:
        return await run_in_threadpool(
            dispatch_arm64_evidence, data.expected_sha,
            operator_token=x_agentz_evidence_operator_token,
        )
    except GateBlocked as exc:
        raise HTTPException(status_code=403, detail=str(exc))


class CodeProposalInput(BaseModel):
    branch_ref: str
    path: str
    content: str
    expected_blob_sha: Optional[str] = None


@app.post("/agentz/github/code-proposal", dependencies=[Depends(verify_token), Depends(require_api_delegation("api_agentz_code_proposal"))], tags=["AgentZ Development"])
async def api_agentz_code_proposal(data: CodeProposalInput):
    """Propose a change on a feat/agentz-* branch (created from main if missing); never touch main."""
    from agentz.core.code_proposals import propose_code_change
    try:
        return await run_in_threadpool(
            propose_code_change, data.branch_ref, data.path, data.content,
            expected_blob_sha=data.expected_blob_sha
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except (RuntimeError, OSError) as exc:
        raise HTTPException(status_code=503, detail=str(exc))



class DraftPrInput(BaseModel):
    branch_ref: str
    title: str
    body: str = ""


@app.post("/agentz/github/draft-pr", dependencies=[Depends(verify_token), Depends(require_api_delegation("api_agentz_draft_pr"))], tags=["AgentZ Development"])
async def api_agentz_draft_pr(data: DraftPrInput):
    """Open a draft PR from a feat/agentz-* branch into main; never merges."""
    from agentz.core.code_proposals import open_draft_pr
    try:
        return await run_in_threadpool(open_draft_pr, data.branch_ref, data.title, data.body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except (RuntimeError, OSError) as exc:
        raise HTTPException(status_code=503, detail=str(exc))

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
