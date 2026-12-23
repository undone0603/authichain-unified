"""
agentz.core.runner
------------------
Loads registry.yaml, resolves dependencies, dispatches to handlers,
records run state to Supabase audit table.
"""
from __future__ import annotations

import importlib
import json
import sys
import time
import traceback
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import yaml

from agentz.core.credentials import check_all
from agentz.core.containment import live_dispatch_denial
from agentz.core.modes import ExecutionContext, Mode

REGISTRY_PATH = Path(__file__).resolve().parents[1] / "workflows" / "registry.yaml"
DEFAULT_AUDIT_LOG = Path(__file__).resolve().parents[1] / "logs" / "runs.jsonl"

PRIORITY_RANK = {"critical": 0, "high": 1, "medium": 2, "low": 3}


@dataclass
class Workflow:
    id: str
    title: str
    priority: str
    blocks_revenue: bool
    handler: str
    type: str
    estimated_minutes: int
    requires: list[str] = field(default_factory=list)
    prerequisites: list[str] = field(default_factory=list)
    description: str = ""
    confirm_before_run: bool = False
    max_runs_per_day: Optional[int] = None
    notifications: dict[str, Any] = field(default_factory=dict)
    context_fetcher: Optional[str] = None
    max_retries: int = 0
    # ── Launch Governor: Capital & Reputation Firewall ──
    risk_class: str = "unknown"                          # unknown | low | medium | high | critical
    financial_limit_usd: float = 0.0                 # 0 = no budget cap
    reputational_impact: str = "low"                 # low | medium | high
    requires_human_approval: bool = False            # forces CONFIRM even in AUTO
    rollback_strategy: str = ""                      # documented rollback plan
    # Explicit SI action class. Unclassified handlers cannot execute live.
    si_action_class: str = "unclassified"             # read_only | mutation | external | payment


@dataclass
class RunResult:
    workflow_id: str
    status: str          # "ok" | "skipped" | "failed" | "blocked"
    started_at: str
    finished_at: str
    duration_s: float
    notes: str = ""
    error: Optional[str] = None
    token_usage: dict[str, int] = field(default_factory=dict)
    cost_usd: float = 0.0
    si_receipt_id: str | None = None
    si_receipt_digest: str | None = None
    si_action_digest: str | None = None
    si_plan_digest: str | None = None
    si_step_id: str | None = None


def load_registry(path: Path = REGISTRY_PATH) -> dict[str, Workflow]:
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    out: dict[str, Workflow] = {}
    for entry in raw.get("workflows", []):
        wf = Workflow(**entry)
        out[wf.id] = wf
    return out


def resolve_order(
    registry: dict[str, Workflow], requested: list[str]
) -> list[Workflow]:
    """Topological sort honoring prerequisites; preserves priority for ties."""
    selected: dict[str, Workflow] = {}

    def add(wf_id: str, trail: tuple[str, ...] = ()) -> None:
        if wf_id in selected:
            return
        if wf_id in trail:
            cycle = " -> ".join(trail + (wf_id,))
            raise RuntimeError(f"Prerequisite cycle: {cycle}")
        wf = registry.get(wf_id)
        if not wf:
            raise KeyError(f"Unknown workflow: {wf_id}")
        for prereq in wf.prerequisites:
            add(prereq, trail + (wf_id,))
        selected[wf_id] = wf

    for wf_id in requested:
        add(wf_id)

    # Stable sort: dependency-respecting insertion order, then priority for unrelated peers
    items = list(selected.values())
    items.sort(key=lambda w: PRIORITY_RANK.get(w.priority, 99))
    # Re-apply topological correctness on top of priority sort
    seen, ordered = set(), []
    def emit(wf: Workflow) -> None:
        if wf.id in seen:
            return
        for prereq in wf.prerequisites:
            emit(selected[prereq])
        seen.add(wf.id)
        ordered.append(wf)
    for wf in items:
        emit(wf)
    return ordered


def _execute_core(
    wf: Workflow,
    mode: Mode,
    verbose: bool = True,
    audit_log_path: Path = DEFAULT_AUDIT_LOG,
    parameters: dict[str, Any] | None = None,
    _si_broker_token: object | None = None,
) -> RunResult:
    started = time.time()
    started_iso = datetime.now(timezone.utc).isoformat()
    from agentz.core.si_kernel import _BROKER_EXECUTION_TOKEN
    if mode != Mode.DRY_RUN and _si_broker_token is not _BROKER_EXECUTION_TOKEN:
        result = RunResult(
            workflow_id=wf.id,
            status="blocked",
            started_at=started_iso,
            finished_at=datetime.now(timezone.utc).isoformat(),
            duration_s=time.time() - started,
            notes="SI broker HOLD: internal runner core cannot be called directly for live dispatch",
        )
        write_audit_log([result], audit_log_path)
        return result
    if _si_broker_token is not None:
        from agentz.core.si_kernel import _BROKER_EXECUTION_TOKEN
        if _si_broker_token is _BROKER_EXECUTION_TOKEN:
            # The signed owner envelope is the explicit confirmation; no TTY
            # prompt may run inside an already-authorized broker dispatch.
            mode = Mode.AUTO

    def containment_block() -> RunResult | None:
        reason = live_dispatch_denial(wf, mode.value, parameters)
        if reason is None:
            return None
        return RunResult(
            workflow_id=wf.id,
            status="blocked",
            started_at=started_iso,
            finished_at=datetime.now(timezone.utc).isoformat(),
            duration_s=time.time() - started,
            notes=reason,
        )

    blocked = containment_block()
    if blocked is not None:
        return blocked

    # 1. Rate limit check
    if wf.max_runs_per_day is not None and audit_log_path.exists():
        recent_count = _count_recent_runs(wf.id, audit_log_path)
        if recent_count >= wf.max_runs_per_day and mode != Mode.DRY_RUN:
            msg = f"rate limit reached: {recent_count}/{wf.max_runs_per_day} runs today"
            return RunResult(
                workflow_id=wf.id,
                status="blocked",
                started_at=started_iso,
                finished_at=datetime.now(timezone.utc).isoformat(),
                duration_s=time.time() - started,
                notes=msg,
            )

    # 2. Credential preflight - block live execution, warn-only for dry-run
    present, missing = check_all(wf.requires)
    if missing and mode != Mode.DRY_RUN:
        msg = f"missing credentials: {missing}"
        return RunResult(
            workflow_id=wf.id,
            status="blocked",
            started_at=started_iso,
            finished_at=datetime.now(timezone.utc).isoformat(),
            duration_s=time.time() - started,
            notes=msg,
        )
    if missing and mode == Mode.DRY_RUN and verbose:
        print(f"   (dry-run note: missing creds {missing} - would block in live mode)")

    # Promote confirm if workflow self-flags it OR risk firewall requires it
    from agentz.core.risk_firewall import should_force_confirm as _should_force
    force_confirm = _should_force(
        getattr(wf, "risk_class", "unknown"),
        getattr(wf, "requires_human_approval", False),
        mode.value,
    )
    if force_confirm or (wf.confirm_before_run and mode == Mode.AUTO):
        effective_mode = Mode.CONFIRM
    else:
        effective_mode = mode

    # Full firewall on every direct execute() call, not only via the Governor (#2289):
    # per-workflow budget and ProtocolGuardian veto block before any side effect.
    if mode != Mode.DRY_RUN:
        import os as _os
        from agentz.core.risk_firewall import assess_workflow as _assess
        assessment = _assess(
            wf_id=wf.id,
            risk_class=str(getattr(wf, "risk_class", "low")),
            financial_limit_usd=float(getattr(wf, "financial_limit_usd", 0) or 0),
            requires_human_approval=bool(getattr(wf, "requires_human_approval", False)),
            current_mode=mode.value,
            audit_log_path=audit_log_path,
            protocol_veto_active=_os.getenv("AGENTZ_PROTOCOL_VETO", "").lower() in ("1", "true"),
        )
        if not assessment.approved:
            return RunResult(
                workflow_id=wf.id,
                status="blocked",
                started_at=started_iso,
                finished_at=datetime.now(timezone.utc).isoformat(),
                duration_s=time.time() - started,
                notes=f"risk firewall: {assessment.reason}",
            )
        if assessment.escalated_mode == "confirm":
            effective_mode = Mode.CONFIRM

    # API and scheduled callers have no interactive approver. Never let a
    # confirmation-required workflow reach a handler or context fetcher there.
    if effective_mode == Mode.CONFIRM and not sys.stdin.isatty():
        return RunResult(
            workflow_id=wf.id,
            status="blocked",
            started_at=started_iso,
            finished_at=datetime.now(timezone.utc).isoformat(),
            duration_s=time.time() - started,
            notes=f"risk firewall requires interactive confirmation for {wf.id}; no TTY available",
        )

    print(f"\n[{wf.priority.upper()}] {wf.id} : {wf.title}")
    print(f"   mode={effective_mode.value}  type={wf.type}  est={wf.estimated_minutes}min")
    if wf.description:
        print(f"   {wf.description.strip().splitlines()[0]}")

    ctx = ExecutionContext(
        mode=effective_mode,
        workflow_id=wf.id,
        verbose=verbose,
        parameters=parameters or {},
        _si_broker_token=_si_broker_token,
    )

    # 3. Context Fetcher
    if wf.context_fetcher and mode != Mode.DRY_RUN:
        import shlex
        import subprocess

        def _run_context_fetcher():
            cmd = shlex.split(wf.context_fetcher)
            return subprocess.check_output(cmd, text=True)

        try:
            output = ctx.step(
                f"Context: Running fetcher - {wf.context_fetcher}",
                action=_run_context_fetcher,
            )
            if output is not None:
                setattr(ctx, "fetched_context", output)
        except Exception as e:
            if _si_broker_token is _BROKER_EXECUTION_TOKEN:
                return RunResult(
                    workflow_id=wf.id,
                    status="failed",
                    started_at=started_iso,
                    finished_at=datetime.now(timezone.utc).isoformat(),
                    duration_s=time.time() - started,
                    error=f"brokered context fetcher failed: {type(e).__name__}",
                    notes="SI brokered dispatch stopped before handler invocation",
                )
            print(f"   [!] Context fetcher failed: {e}")

    blocked = containment_block()
    if blocked is not None:
        return blocked

    try:
        module = importlib.import_module(f"agentz.workflows.{wf.handler}")
    except ImportError as e:
        return RunResult(
            workflow_id=wf.id,
            status="failed",
            started_at=started_iso,
            finished_at=datetime.now(timezone.utc).isoformat(),
            duration_s=time.time() - started,
            error=f"handler import failed: {e}",
        )

    if not hasattr(module, "run"):
        return RunResult(
            workflow_id=wf.id,
            status="failed",
            started_at=started_iso,
            finished_at=datetime.now(timezone.utc).isoformat(),
            duration_s=time.time() - started,
            error=f"handler {wf.handler} has no run(ctx) function",
        )

    attempts = 0
    # A single-use SI authorization must never fan out into hidden handler
    # retries. A retry needs a fresh owner/delegation decision and nonce.
    max_attempts = 1 if _si_broker_token is _BROKER_EXECUTION_TOKEN else wf.max_retries + 1
    
    while attempts < max_attempts:
        blocked = containment_block()
        if blocked is not None:
            return blocked
        attempts += 1
        try:
            outcome = module.run(ctx)
            if isinstance(outcome, dict) and outcome.get("status") in {
                "ok", "skipped", "failed", "blocked",
            }:
                notes = str(outcome.get("notes") or outcome.get("reason") or "")
                status = str(outcome["status"])
            else:
                notes = outcome or ""
                status = "ok" if effective_mode != Mode.DRY_RUN else "skipped"
            token_usage, cost_usd = ctx.get_usage()
            res = RunResult(
                workflow_id=wf.id,
                status=status,
                started_at=started_iso,
                finished_at=datetime.now(timezone.utc).isoformat(),
                duration_s=time.time() - started,
                notes=notes,
                token_usage=token_usage,
                cost_usd=cost_usd,
            )
            if res.status == "ok" and _si_broker_token is not _BROKER_EXECUTION_TOKEN:
                _trigger_notifications(wf, "Completed", f"Workflow {wf.id} finished successfully.\nNotes: {notes}")
            return res
        except KeyboardInterrupt:
            raise
        except Exception as e:
            if attempts < max_attempts:
                ctx.step(f"Attempt {attempts} failed: {e}. Retrying in 5 seconds...")
                time.sleep(5)
                continue
                
            res = RunResult(
                workflow_id=wf.id,
                status="failed",
                started_at=started_iso,
                finished_at=datetime.now(timezone.utc).isoformat(),
                duration_s=time.time() - started,
                error=f"{type(e).__name__}: {e}\n{traceback.format_exc()}",
            )
            if _si_broker_token is not _BROKER_EXECUTION_TOKEN:
                _trigger_notifications(wf, "Failed", f"Workflow {wf.id} failed.\nError: {e}")
            return res


def execute(
    wf: Workflow,
    mode: Mode,
    verbose: bool = True,
    audit_log_path: Path = DEFAULT_AUDIT_LOG,
    parameters: dict[str, Any] | None = None,
    task_envelope: dict[str, Any] | None = None,
    si_reasoning_plan: Any = None,
    si_step_id: str | None = None,
    completed_step_receipts: list[dict[str, Any]] | None = None,
) -> RunResult:
    """Dispatch dry-runs locally; every live workflow is wrapped by SI broker."""
    if mode == Mode.DRY_RUN:
        return _execute_core(
            wf, mode, verbose=verbose, audit_log_path=audit_log_path,
            parameters=parameters,
        )

    started = time.time()
    started_iso = datetime.now(timezone.utc).isoformat()
    handler_parameters = dict(parameters or {})
    for reserved in (
        "si_task_envelope", "si_reasoning_plan", "si_evidence_inventory",
        "si_step_id", "completed_step_receipts", "mode", "live", "goal",
    ):
        handler_parameters.pop(reserved, None)

    def held(reason: str) -> RunResult:
        result = RunResult(
            workflow_id=wf.id,
            status="blocked",
            started_at=started_iso,
            finished_at=datetime.now(timezone.utc).isoformat(),
            duration_s=time.time() - started,
            notes=f"SI broker HOLD: {reason}",
        )
        write_audit_log([result], audit_log_path)
        return result

    if not isinstance(task_envelope, dict):
        return held("owner-signed task envelope is required; no legacy dispatch occurred")
    if si_reasoning_plan is None or not isinstance(si_step_id, str):
        return held("validated SI reasoning plan and exact step_id are required")
    if getattr(si_reasoning_plan, "gate_status", None) != "READY_FOR_AUTHICHAIN_APPRAISAL":
        return held("SI reasoning plan is not evidence-ready for independent appraisal")
    plan_steps = [
        step for step in getattr(si_reasoning_plan, "steps", ())
        if step.get("step_id") == si_step_id
    ]
    if len(plan_steps) != 1:
        return held("SI reasoning plan step is missing or ambiguous")
    plan_step = plan_steps[0]

    action_class = getattr(wf, "si_action_class", "unclassified")
    action_contracts = {
        "read_only": ("agentz.workflow.read", "read", False),
        "mutation": ("agentz.workflow.write", "write", False),
        "external": ("agentz.workflow.execute", "execute", False),
        "payment": ("agentz.workflow.payment", "write", True),
    }
    if action_class not in action_contracts:
        return held("workflow has no reviewed si_action_class; live dispatch remains disabled")
    operation, broker_mode, payment_action = action_contracts[action_class]
    if (
        plan_step.get("operation") != operation
        or plan_step.get("target") != wf.id
        or plan_step.get("mode") != broker_mode
        or plan_step.get("risk_level") != getattr(wf, "risk_class", "unknown")
    ):
        return held("SI plan step does not match the reviewed workflow action contract")
    estimated_cost = 0.0
    if payment_action:
        raw_cost = handler_parameters.get("estimated_cost_usd")
        if isinstance(raw_cost, bool) or not isinstance(raw_cost, (int, float)) or raw_cost <= 0:
            return held("payment-class workflow requires an explicit positive estimated_cost_usd")
        estimated_cost = float(raw_cost)
        configured_limit = float(getattr(wf, "financial_limit_usd", 0.0) or 0.0)
        if configured_limit > 0 and estimated_cost > configured_limit:
            return held("estimated payment exceeds the workflow financial limit")

    from agentz.core.si_kernel import (
        _BROKER_EXECUTION_TOKEN,
        AuthorizationDenied,
    )
    from agentz.core.si_runtime import (
        SIProductionRuntimeUnavailable,
        get_production_runtime,
    )
    from agentz.core.si_reasoner import ReasoningPlanError
    try:
        runtime = get_production_runtime()
        request_payload = {
            "workflow_id": wf.id,
            "handler": wf.handler,
            "requested_mode": mode.value,
            "si_action_class": action_class,
            "parameters": handler_parameters,
            "plan_digest": si_reasoning_plan.plan_digest,
            "step_id": si_step_id,
            "evidence_refs": list(plan_step.get("evidence_refs", [])),
        }
        approval = task_envelope.get("human_approval", {})

        def dispatch(canonical_payload=None):
            # The signed owner envelope is the human approval. Avoid a
            # second terminal prompt inside a non-interactive API/container.
            params = (
                canonical_payload.get("parameters", handler_parameters)
                if isinstance(canonical_payload, dict)
                else handler_parameters
            )
            return asdict(_execute_core(
                wf, Mode.AUTO, verbose=verbose, audit_log_path=audit_log_path,
                parameters=params,
                _si_broker_token=_BROKER_EXECUTION_TOKEN,
            ))

        result_data, decision, receipt = runtime.execute_reasoning_step(
            si_reasoning_plan,
            si_step_id,
            task_envelope,
            dispatch,
            request_payload=request_payload,
            approval_reference=approval.get("approval_reference"),
            estimated_cost_usd=estimated_cost,
            completed_step_receipts=completed_step_receipts or [],
            appraisal_evidence=(
                [task_envelope["si_appraisal"]]
                if isinstance(task_envelope.get("si_appraisal"), dict) else []
            ),
            evidence=[{
                "kind": "workflow_registry_entry",
                "workflow_id": wf.id,
                "handler": wf.handler,
                "risk_class": getattr(wf, "risk_class", "unknown"),
            }],
        )
        receipt_ref = next(
            (item for item in receipt.evidence if item.get("kind") == "authichain_hash_chained_receipt"),
            {},
        )
        result_data.update({
            "si_receipt_id": receipt_ref.get("receipt_id"),
            "si_receipt_digest": receipt.receipt_digest,
            "si_action_digest": receipt.action_digest,
            "si_plan_digest": si_reasoning_plan.plan_digest,
            "si_step_id": si_step_id,
        })
        return RunResult(**result_data)
    except AuthorizationDenied as exc:
        return held("; ".join(exc.decision.reasons))
    except ReasoningPlanError as exc:
        return held(str(exc))
    except SIProductionRuntimeUnavailable as exc:
        return held(str(exc))
    except Exception as exc:
        return RunResult(
            workflow_id=wf.id,
            status="failed",
            started_at=started_iso,
            finished_at=datetime.now(timezone.utc).isoformat(),
            duration_s=time.time() - started,
            error=f"{type(exc).__name__}: {exc}",
            notes="SI broker failure; reconcile the authoritative receipt before inferring whether the handler completed",
        )


def _trigger_notifications(wf: Workflow, status: str, message: str):
    if not wf.notifications:
        return
    try:
        from agentz.core.notifications import Notifier
        from agentz.core.credentials import get
        
        # Interpolate variables like {{gmail_user}}
        config = {}
        for k, v in wf.notifications.items():
            if isinstance(v, str) and v.startswith("{{") and v.endswith("}}"):
                env_key = v[2:-2].strip()
                config[k] = get(env_key, required=False) or v
            else:
                config[k] = v
                
        notifier = Notifier(config)
        notifier.notify(message, title=f"AgentZ: {wf.id} {status}")
    except Exception as e:
        print(f"   [!] Notification failed: {e}")


def _count_recent_runs(wf_id: str, path: Path) -> int:
    count = 0
    today = datetime.now(timezone.utc).date()
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            try:
                data = json.loads(line)
                if data["workflow_id"] == wf_id and data["status"] == "ok":
                    dt = datetime.fromisoformat(data["started_at"])
                    if dt.date() == today:
                        count += 1
            except (json.JSONDecodeError, KeyError, ValueError):
                continue
    return count


def write_audit_log(results: list[RunResult], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as f:
        for r in results:
            f.write(json.dumps(r.__dict__) + "\n")
