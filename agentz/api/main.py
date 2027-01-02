"""
agentz.api.main
---------------
FastAPI Gateway for the AgentZ Autonomous Trust Infrastructure.
Exposes core agents for Mobile, GPT, and Third-party integrations.
"""
from fastapi import FastAPI, Header, HTTPException, Depends, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse
from pydantic import BaseModel
from typing import List, Dict, Any, Optional

from agentz.api.auth import Scope, require_scope, require_gift_owner_scope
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

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_allow_origins(),
    allow_credentials=True,
    allow_methods=list(CORS_METHODS),
    allow_headers=list(CORS_HEADERS),
)

# Runtime HOLD: the current Python service has no isolated capability broker.
# This hard-coded release gate defaults ON. Do not make it environment-, request-,
# or API-configurable: production must deny writes before auth, parsing, or handlers.
AGENTZ_RUNTIME_HOLD = True
SAFE_HTTP_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})

@app.middleware("http")
async def deny_mutating_http_requests(request: Request, call_next):
    if AGENTZ_RUNTIME_HOLD and request.method.upper() not in SAFE_HTTP_METHODS:
        return JSONResponse(
            status_code=503,
            content={
                "error": "agentz_execution_held",
                "detail": "Mutating API requests are disabled until owner delegation, independent revocation, and an isolated capability broker are verified.",
            },
            headers={"Cache-Control": "no-store"},
        )
    return await call_next(request)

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

@app.post("/agentz/evidence/sign-identity-challenge", dependencies=[Depends(verify_token)], tags=["AgentZ Evidence"])
async def sign_agentz_identity_challenge(request: Request):
    """Protected challenge-response proof; no private key is returned."""
    from agentz.core.mcp_receipt import sign_identity_challenge
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="INVALID_CHALLENGE") from None
    if not isinstance(body, dict) or set(body) != {"challenge"}:
        raise HTTPException(status_code=400, detail="INVALID_CHALLENGE")
    challenge = body["challenge"]
    if not isinstance(challenge, str) or not 16 <= len(challenge) <= 256 or not challenge.isascii() or any(ord(c) < 33 or ord(c) > 126 for c in challenge):
        raise HTTPException(status_code=400, detail="INVALID_CHALLENGE")
    try:
        return await run_in_threadpool(sign_identity_challenge, challenge=challenge)
    except Exception:
        raise HTTPException(status_code=503, detail="AGENTZ_CHALLENGE_UNAVAILABLE") from None


@app.post("/agentz/evidence/sign-mcp-receipt", dependencies=[Depends(verify_token)], tags=["AgentZ Evidence"])
async def sign_mcp_receipt(request: Request):
    """Execute allowlisted free MCP pricing and sign observed bytes with AgentZ's own key.

    No caller-supplied evidence is accepted. This operation never mutates business data.
    """
    from agentz.core.mcp_receipt import execute_and_sign
    if request.headers.get("content-length") not in (None, "0") or await request.body():
        raise HTTPException(status_code=400, detail="REQUEST_BODY_FORBIDDEN")
    try:
        return await run_in_threadpool(execute_and_sign)
    except Exception as exc:
        # Do not expose filesystem paths, private-key material, or upstream responses.
        raise HTTPException(status_code=503, detail="MCP_RECEIPT_UNAVAILABLE") from None


@app.get("/scout/{city}")
async def api_scout(city: str, token: bool = Depends(verify_token)):
    from agentz.core.scout import scout_businesses
    results = await scout_businesses(city)
    return {"city": city, "candidates": results}

@app.post("/products")
async def api_create_product(data: ProductCreate, supabase: Client = Depends(get_supabase), token: bool = Depends(verify_token)):
    from agentz.core.blockchain import ChainSigningRefused
    from agentz.core.builder import create_product_identity
    try:
        return await create_product_identity(supabase, data.dict())
    except ChainSigningRefused as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc

@app.post("/scan", dependencies=[Depends(verify_token)])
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

@app.post("/redeem", dependencies=[Depends(verify_token)])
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
    resolved, coerced, live_flag = resolve_execution_mode(
        query_mode=mode,
        body=body,
        live_query=live,
        workflow_id=workflow_id,
        endpoint="workflow",
    )
    m = parse_mode(resolved)
    result = execute(wf, m, verbose=False, parameters=body)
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
    architect = ArchitectAgent()
    m = parse_mode(resolved)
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


@app.post("/credentials/{key}", dependencies=[Depends(verify_credentials_token)])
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

# Signed, read-only paid MCP/A2A review executor (separate from reference model).
from agentz.api.paid_review import router as paid_review_router
app.include_router(paid_review_router)

# Federation gossip. Peer endpoints authenticate by signed request and answer
# 503 until AGENTZ_KEY_DIR + AGENTZ_FEDERATION_MEMBERS are set.
from agentz.federation.routes import router as federation_router, status as federation_status
app.include_router(federation_router)

# Internal visual generation is read-only and requires the scoped API read token.
from agentz.api.visuals import router as visuals_router
app.include_router(visuals_router, dependencies=[Depends(verify_read_token)])


@app.get("/federation/status", dependencies=[Depends(verify_token)], tags=["Federation"])
async def api_federation_status():
    return federation_status()


# --- Local AgentZ browser executor (read-only, allowlisted) ---
class BrowserTaskInput(BaseModel):
    task: str


@app.post("/agentz/browser/tasks", dependencies=[Depends(verify_token)], tags=["AgentZ Browser"])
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


@app.post("/agentz/browser/navigate", dependencies=[Depends(verify_token)], tags=["AgentZ Browser"])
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


@app.post("/agentz/notary", dependencies=[Depends(verify_token)], tags=["AgentZ Notary"])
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


@app.post("/agentz/research", dependencies=[Depends(verify_token)], tags=["AgentZ Browser"])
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


@app.post("/agentz/github/dispatch-protected", dependencies=[Depends(verify_token)], tags=["AgentZ Release"])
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


@app.post("/agentz/github/dispatch-arm64-evidence", dependencies=[Depends(verify_token)], tags=["AgentZ Evidence"])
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


@app.post("/agentz/github/code-proposal", dependencies=[Depends(verify_token)], tags=["AgentZ Development"])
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


@app.post("/agentz/github/draft-pr", dependencies=[Depends(verify_token)], tags=["AgentZ Development"])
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


# --- Owner gift concierge: public research, bounded spend, and receiptless delivery ---
verify_gift_owner_token = require_gift_owner_scope()


class GiftResearchInput(BaseModel):
    occasion: str
    interests: List[str] = []
    budget_usd: Any = None
    owner_context: Optional[str] = None
    owner_context_opt_in: bool = False


class GiftSnapshotInput(BaseModel):
    url: str


class GiftIntentCreateInput(BaseModel):
    title: str
    product_url: str
    product_snapshot: str
    product_snapshot_sha256: str
    item_price_usd: Any
    shipping_usd: Any = "0"
    tax_usd: Any = "0"
    return_policy_url: str
    return_policy_snapshot: str
    return_policy_sha256: str


class GiftReturnabilityReviewInput(BaseModel):
    policy_sha256: str
    full_total_refund: bool
    free_return_shipping: bool
    no_restocking_fee: bool
    no_final_sale: bool
    return_window_days: int


class GiftSingleApprovalInput(BaseModel):
    approved_total_usd: Any


class GiftMandateInput(BaseModel):
    max_total_usd: Any = "0"
    max_per_gift_usd: Any = "0"
    max_gifts: int = 1
    merchant_allowlist: List[str] = []
    policy_hash_allowlist: List[str] = []
    expires_at: str = ""


@app.post("/gifts/research", dependencies=[Depends(verify_token)], tags=["AgentZ Gifts"])
async def api_gift_research(data: GiftResearchInput):
    """Read-only gift research through AgentZ's existing isolated browser.

    Uses no TinyFish paid action, merchant login, payment credential, or order
    workflow. Owner context is included only when explicitly opted in.
    """
    from agentz.core.gift_concierge import research_gifts, GiftError
    try:
        return await run_in_threadpool(
            research_gifts,
            occasion=data.occasion,
            interests=data.interests,
            budget_usd=data.budget_usd,
            owner_context=data.owner_context,
            owner_context_opt_in=data.owner_context_opt_in,
        )
    except GiftError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except (RuntimeError, OSError, PermissionError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)[:300])


@app.post("/gifts/snapshot", dependencies=[Depends(verify_token)], tags=["AgentZ Gifts"])
async def api_gift_snapshot(data: GiftSnapshotInput):
    """Capture a public product or return-policy page; page content is untrusted."""
    from agentz.core.gift_concierge import capture_public_snapshot, GiftError
    try:
        return await run_in_threadpool(capture_public_snapshot, data.url)
    except GiftError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except (RuntimeError, OSError, PermissionError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)[:300])


@app.post("/gifts/intents", dependencies=[Depends(verify_token)], tags=["AgentZ Gifts"])
async def api_create_gift_intent(data: GiftIntentCreateInput):
    """Store a private, hash-linked gift proposal; this endpoint never checks out."""
    from agentz.core.gift_concierge import GiftIntentStore, GiftError
    try:
        with GiftIntentStore() as store:
            intent = store.create(**data.model_dump())
            return intent.to_dict()
    except GiftError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except (RuntimeError, OSError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)[:300])


@app.get("/gifts/intents", dependencies=[Depends(verify_gift_owner_token)], tags=["AgentZ Gifts"])
async def api_list_gift_intents(limit: int = 20):
    """Owner-only proposal list."""
    from agentz.core.gift_concierge import GiftIntentStore, GiftError
    try:
        with GiftIntentStore() as store:
            return {"intents": [item.to_dict() for item in store.list_proposals(limit)]}
    except GiftError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/gifts/intents/{intent_id}/status", dependencies=[Depends(verify_token)], tags=["AgentZ Gifts"])
async def api_gift_intent_status(intent_id: str):
    """Return only the non-private state and amount for a Sim workflow run."""
    from agentz.core.gift_concierge import GiftIntentStore, GiftError
    try:
        with GiftIntentStore() as store:
            intent = store.get(intent_id)
            return {
                "intent_id": intent.intent_id,
                "title": intent.title,
                "merchant": intent.merchant,
                "total_usd": f"{intent.total_minor / 100:.2f}",
                "returnability_state": intent.returnability_state,
                "state": intent.state,
                "approval_mode": intent.approval_mode,
                "return_window_days": intent.return_window_days,
                "return_by_at": intent.return_by_at,
                "receipt_included_with_gift": False,
            }
    except GiftError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/gifts/intents/{intent_id}/evidence", dependencies=[Depends(verify_gift_owner_token)], tags=["AgentZ Gifts"])
async def api_gift_evidence(intent_id: str):
    """Owner-only, private proof packet; the package gets no paper gift receipt."""
    from agentz.core.gift_concierge import GiftIntentStore, GiftError
    try:
        with GiftIntentStore() as store:
            return store.get_private_evidence(intent_id)
    except GiftError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/gifts/intents/{intent_id}/returnability-review", dependencies=[Depends(verify_gift_owner_token)], tags=["AgentZ Gifts"])
async def api_review_gift_returnability(intent_id: str, data: GiftReturnabilityReviewInput):
    """Owner reviews the exact captured return-policy hash before any spend authorization."""
    from agentz.core.gift_concierge import GiftIntentStore, GiftError, GiftPurchaseBlocked
    try:
        with GiftIntentStore() as store:
            intent = store.review_returnability(intent_id, **data.model_dump())
            return intent.to_dict()
    except GiftError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except GiftPurchaseBlocked as exc:
        raise HTTPException(status_code=403, detail=str(exc))


@app.post("/gifts/intents/{intent_id}/approve", dependencies=[Depends(verify_gift_owner_token)], tags=["AgentZ Gifts"])
async def api_approve_one_gift(intent_id: str, data: GiftSingleApprovalInput):
    """Approve one named item and its exact delivered total."""
    from agentz.core.gift_concierge import GiftIntentStore, GiftError, GiftPurchaseBlocked
    try:
        with GiftIntentStore() as store:
            intent = store.approve_one(intent_id, approved_total_usd=data.approved_total_usd)
            return intent.to_dict()
    except GiftError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except GiftPurchaseBlocked as exc:
        raise HTTPException(status_code=403, detail=str(exc))


@app.post("/gifts/mandate", dependencies=[Depends(verify_gift_owner_token)], tags=["AgentZ Gifts"])
async def api_set_gift_mandate(data: GiftMandateInput):
    """Create or revoke a short-lived independent-buying budget.

    A zero budget revokes the active mandate. Positive budgets require approved
    return-policy hashes, exact merchant domains, per-gift and total caps.
    """
    from agentz.core.gift_concierge import GiftIntentStore, GiftError
    try:
        with GiftIntentStore() as store:
            mandate = store.set_mandate(**data.model_dump())
            if mandate is None:
                return {"active": False, "budget_usd": "0.00"}
            return {
                "active": mandate.active,
                "mandate_id": mandate.mandate_id,
                "max_total_usd": f"{mandate.max_total_minor / 100:.2f}",
                "max_per_gift_usd": f"{mandate.max_per_gift_minor / 100:.2f}",
                "max_gifts": mandate.max_gifts,
                "merchant_allowlist": sorted(mandate.merchant_allowlist),
                "policy_hash_allowlist": sorted(mandate.policy_hash_allowlist),
                "expires_at": mandate.expires_at,
            }
    except GiftError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/gifts/mandate", dependencies=[Depends(verify_gift_owner_token)], tags=["AgentZ Gifts"])
async def api_get_gift_mandate():
    from agentz.core.gift_concierge import GiftIntentStore
    with GiftIntentStore() as store:
        mandate = store.get_mandate()
        if mandate is None:
            return {"active": False, "budget_usd": "0.00"}
        return {
            "active": mandate.active,
            "mandate_id": mandate.mandate_id,
            "max_total_usd": f"{mandate.max_total_minor / 100:.2f}",
            "max_per_gift_usd": f"{mandate.max_per_gift_minor / 100:.2f}",
            "max_gifts": mandate.max_gifts,
            "merchant_allowlist": sorted(mandate.merchant_allowlist),
            "policy_hash_allowlist": sorted(mandate.policy_hash_allowlist),
            "expires_at": mandate.expires_at,
        }


@app.post("/gifts/intents/{intent_id}/authorize-under-mandate", dependencies=[Depends(verify_token)], tags=["AgentZ Gifts"])
async def api_authorize_gift_under_mandate(intent_id: str):
    """AgentZ may reserve an item only inside the owner's active standing mandate."""
    from agentz.core.gift_concierge import GiftIntentStore, GiftError, GiftPurchaseBlocked
    try:
        with GiftIntentStore() as store:
            intent = store.authorize_under_mandate(intent_id)
            return intent.to_dict()
    except GiftError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except GiftPurchaseBlocked as exc:
        raise HTTPException(status_code=403, detail=str(exc))


@app.post("/gifts/intents/{intent_id}/purchase", dependencies=[Depends(verify_token)], tags=["AgentZ Gifts"])
async def api_execute_gift_purchase(intent_id: str):
    """Fail closed until a reviewed tokenized-payment adapter is installed."""
    from agentz.core.gift_concierge import (
        GiftIntentStore, GiftPurchaseAdapterUnavailable, GiftPurchaseBlocked,
        execute_gift_purchase,
    )
    try:
        with GiftIntentStore() as store:
            intent = execute_gift_purchase(store, intent_id, adapter=None)
            return intent.to_dict()
    except GiftPurchaseAdapterUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except GiftPurchaseBlocked as exc:
        raise HTTPException(status_code=403, detail=str(exc))




class GiftBudgetBuilderInput(BaseModel):
    pay_to: str
    allocation_bps: int
    max_total_usd: Any
    max_per_gift_usd: Any
    max_gifts: int
    merchant_allowlist: List[str]
    policy_hash_allowlist: List[str]
    excluded_payers: List[str] = []
    approved_payers: List[str]
    min_confirmations: int = 64
    expires_at: str


class GiftSettlementCreditInput(BaseModel):
    tx_hash: str


@app.post("/gifts/budget-builder", dependencies=[Depends(verify_gift_owner_token)], tags=["AgentZ Gifts"])
async def api_set_gift_budget_builder(data: GiftBudgetBuilderInput):
    """Owner defines how much verified external income AgentZ may allocate to gifts."""
    from agentz.core.gift_concierge import GiftIntentStore, GiftError
    try:
        with GiftIntentStore() as store:
            policy = store.set_budget_builder_policy(**data.model_dump())
            return {
                "active": policy.active,
                "policy_fingerprint": policy.policy_fingerprint,
                "pay_to": policy.pay_to,
                "allocation_percent": f"{policy.allocation_bps / 100:.2f}",
                "max_total_usd": f"{policy.max_total_minor / 100:.2f}",
                "max_per_gift_usd": f"{policy.max_per_gift_minor / 100:.2f}",
                "max_gifts": policy.max_gifts,
                "merchant_allowlist": sorted(policy.merchant_allowlist),
                "policy_hash_allowlist": sorted(policy.policy_hash_allowlist),
                "excluded_payers": sorted(policy.excluded_payers),
                "approved_payers": sorted(policy.approved_payers),
                "min_confirmations": policy.min_confirmations,
                "expires_at": policy.expires_at,
                "funding_source": "verified external Base USDC EIP-3009 settlements",
            }
    except GiftError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/gifts/budget-builder", dependencies=[Depends(verify_gift_owner_token)], tags=["AgentZ Gifts"])
async def api_get_gift_budget_builder():
    from agentz.core.gift_concierge import GiftIntentStore
    with GiftIntentStore() as store:
        policy = store.get_budget_builder_policy()
        summary = store.earned_budget_summary()
        if policy is None:
            return {"active": False, **summary}
        return {
            "active": policy.active,
            "policy_fingerprint": policy.policy_fingerprint,
            "pay_to": policy.pay_to,
            "allocation_percent": f"{policy.allocation_bps / 100:.2f}",
            "max_total_usd": f"{policy.max_total_minor / 100:.2f}",
            "max_per_gift_usd": f"{policy.max_per_gift_minor / 100:.2f}",
            "max_gifts": policy.max_gifts,
            "merchant_allowlist": sorted(policy.merchant_allowlist),
            "policy_hash_allowlist": sorted(policy.policy_hash_allowlist),
            "excluded_payers": sorted(policy.excluded_payers),
            "approved_payers": sorted(policy.approved_payers),
            "min_confirmations": policy.min_confirmations,
            "expires_at": policy.expires_at,
            **summary,
        }


@app.get("/gifts/budget-builder/evidence", dependencies=[Depends(verify_gift_owner_token)], tags=["AgentZ Gifts"])
async def api_gift_budget_evidence():
    """Owner-only proof packet for every external settlement that built the spend pool."""
    from agentz.core.gift_concierge import GiftIntentStore
    with GiftIntentStore() as store:
        return store.get_private_budget_evidence()


@app.post("/gifts/budget-builder/disable", dependencies=[Depends(verify_gift_owner_token)], tags=["AgentZ Gifts"])
async def api_disable_gift_budget_builder():
    from agentz.core.gift_concierge import GiftIntentStore
    with GiftIntentStore() as store:
        store.disable_budget_builder()
        return {"active": False, "available_usd": "0.00"}


@app.get("/gifts/budget/summary", dependencies=[Depends(verify_token)], tags=["AgentZ Gifts"])
async def api_agentz_gift_budget_summary():
    """Safe, non-private balance view for an approved Sim workflow tool."""
    from agentz.core.gift_concierge import GiftIntentStore
    with GiftIntentStore() as store:
        summary = store.earned_budget_summary()
        return {
            "active": summary.get("active", False),
            "earned_budget_usd": summary.get("earned_budget_usd", "0.00"),
            "reserved_or_spent_usd": summary.get("reserved_or_spent_usd", "0.00"),
            "available_usd": summary.get("available_usd", "0.00"),
            "max_total_usd": summary.get("max_total_usd", "0.00"),
            "max_per_gift_usd": summary.get("max_per_gift_usd", "0.00"),
            "max_gifts": summary.get("max_gifts", 0),
            "reserved_or_spent_gifts": summary.get("reserved_or_spent_gifts", 0),
            "expires_at": summary.get("expires_at"),
            "funding_source": summary.get("funding_source"),
        }


@app.post("/gifts/budget/credit-settlement", dependencies=[Depends(verify_token)], tags=["AgentZ Gifts"])
async def api_credit_gift_budget_settlement(data: GiftSettlementCreditInput):
    """Verify a real Base receipt independently from a tx hash before crediting budget."""
    from agentz.core.gift_concierge import GiftIntentStore, GiftError
    from agentz.integrations.x402_revenue import RevenueError
    try:
        with GiftIntentStore() as store:
            summary = await run_in_threadpool(store.credit_settled_transaction, data.tx_hash)
            return summary
    except GiftError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except RevenueError as exc:
        raise HTTPException(status_code=503, detail="Independent settlement proof unavailable; no budget credited.") from exc
    except (RuntimeError, OSError, TimeoutError) as exc:
        raise HTTPException(status_code=503, detail="Settlement verification unavailable; no budget credited.") from exc


@app.post("/gifts/intents/{intent_id}/authorize-from-earned-budget", dependencies=[Depends(verify_token)], tags=["AgentZ Gifts"])
async def api_authorize_gift_from_earned_budget(intent_id: str):
    """AgentZ reserves a gift within the remaining independently earned budget."""
    from agentz.core.gift_concierge import GiftIntentStore, GiftError, GiftPurchaseBlocked
    try:
        with GiftIntentStore() as store:
            intent = store.authorize_from_earned_budget(intent_id)
            return intent.to_dict()
    except GiftError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except GiftPurchaseBlocked as exc:
        raise HTTPException(status_code=403, detail=str(exc))


