"""
agentz.workflows.runner
-----------------------
CLI runner for AgentZ workflow handlers. Invoked by GitHub Actions via:
    python -m agentz.workflows.runner --handler <name> [--mode dry-run|confirm|auto]

Policy (#2289). This entry point fails closed:

- The default mode is ``dry-run``. ``auto`` happens only when a caller asks for it,
  with ``--mode auto`` or ``AGENTZ_MODE=auto``.
- The handler is looked up in ``agentz/workflows/registry.yaml``. A handler with no
  registry entry may only run in dry-run.
- The risk firewall is applied with the registry entry's real ``risk_class``,
  ``financial_limit_usd`` and ``requires_human_approval``, not placeholder values.
  ``confirm_before_run`` also promotes AUTO to CONFIRM, as in ``agentz.core.runner``.
- CONFIRM needs a person at a terminal. Without a TTY the run is refused rather than
  left to hang or crash on ``input()``.

Exit codes: 0 handler completed, 1 handler or argument error, 2 refused by policy.
"""
from __future__ import annotations

import argparse
import importlib
import json
import os
import re
import sys
from pathlib import Path
from typing import Optional

from agentz.core.modes import ExecutionContext, Mode, parse_mode
from agentz.core.containment import live_dispatch_denial

POLICY_REFUSED = 2
_HANDLER_NAME = re.compile(r"^[a-z0-9_]+$")
_RISK_ORDER = {"low": 0, "medium": 1, "high": 2, "critical": 3}
AUDIT_LOG_PATH = Path("agentz/logs/runs.jsonl")


def resolve_registry_entry(handler: str, registry: Optional[dict] = None):
    """Return the registry Workflow that dispatches to ``handlers.<handler>``.

    Prefers the entry whose id equals the handler name. When several entries share
    the handler, the most restrictive one wins: highest risk class, then human
    approval or confirm_before_run, then the smallest non-zero budget.
    Returns None when no entry uses the handler.
    """
    if registry is None:
        from agentz.core.runner import load_registry

        registry = load_registry()
    matches = [wf for wf in registry.values() if wf.handler == f"handlers.{handler}"]
    if not matches:
        return None
    for wf in matches:
        if wf.id == handler:
            return wf

    def strictness(wf):
        limit = float(wf.financial_limit_usd or 0)
        return (
            _RISK_ORDER.get(str(wf.risk_class), len(_RISK_ORDER)),
            bool(wf.requires_human_approval) or bool(wf.confirm_before_run),
            -limit if limit > 0 else float("-inf"),
        )

    return max(matches, key=strictness)


def _refuse(message: str) -> int:
    print(f"[firewall] BLOCKED: {message}", file=sys.stderr)
    return POLICY_REFUSED


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m agentz.workflows.runner",
        description="AgentZ Workflow Runner: executes a named handler module.",
    )
    parser.add_argument(
        "--handler",
        required=True,
        help="Handler name (module inside agentz.workflows.handlers).",
    )
    parser.add_argument(
        "--mode",
        default=os.getenv("AGENTZ_MODE") or "dry-run",
        choices=["dry-run", "confirm", "auto"],
        help="Execution mode. Defaults to dry-run; auto must be requested explicitly.",
    )
    parser.add_argument(
        "--params",
        type=str,
        help="JSON string of parameters to pass to the handler.",
    )
    parser.add_argument(
        "--verbose",
        action="store_true",
        default=True,
    )
    args = parser.parse_args(argv)

    if not _HANDLER_NAME.match(args.handler):
        print(f"[runner] ERROR: invalid handler name {args.handler!r}", file=sys.stderr)
        return 1

    mode = parse_mode(args.mode)

    params = {}
    if args.params:
        try:
            params = json.loads(args.params)
        except json.JSONDecodeError as e:
            print(f"ERROR: Invalid JSON in --params: {e}", file=sys.stderr)
            return 1

    # --- Risk Firewall: real registry constraints, fail closed ---
    from agentz.core.risk_firewall import assess_workflow

    wf = resolve_registry_entry(args.handler)
    if wf is None:
        if mode != Mode.DRY_RUN:
            return _refuse(
                f"handler '{args.handler}' has no entry in agentz/workflows/registry.yaml; "
                f"only dry-run is allowed for unregistered handlers (requested {mode.value})"
            )
        workflow_id = args.handler
        print(f"[firewall] handler '{args.handler}' is unregistered; dry-run only")
    else:
        workflow_id = wf.id
        risk_assessment = assess_workflow(
            wf_id=wf.id,
            risk_class=str(wf.risk_class),
            financial_limit_usd=float(wf.financial_limit_usd or 0),
            requires_human_approval=bool(wf.requires_human_approval),
            current_mode=mode.value,
            audit_log_path=AUDIT_LOG_PATH,
            protocol_veto_active=os.getenv("AGENTZ_PROTOCOL_VETO", "").lower() in ("1", "true"),
        )
        if not risk_assessment.approved:
            return _refuse(risk_assessment.reason)
        if mode == Mode.AUTO and (
            risk_assessment.escalated_mode == "confirm" or wf.confirm_before_run
        ):
            print(
                f"[firewall] escalating {wf.id} to CONFIRM "
                f"(risk={wf.risk_class}, confirm_before_run={wf.confirm_before_run})"
            )
            mode = Mode.CONFIRM

    if mode == Mode.CONFIRM and not sys.stdin.isatty():
        return _refuse(
            f"'{workflow_id}' needs CONFIRM, and there is no terminal to confirm on. "
            "Run it interactively, or use --mode dry-run."
        )

    # Match the core runner's deny-only runtime containment gate before
    # consuming delegation or importing a live handler.
    if mode != Mode.DRY_RUN and wf is not None:
        containment_reason = live_dispatch_denial(wf, mode.value, params)
        if containment_reason is not None:
            return _refuse(f"runtime containment gate: {containment_reason}")

    # Consume the owner grant before importing a live handler. Record the
    # running transition only after the handler is importable and callable.
    action_id = None
    if mode != Mode.DRY_RUN:
        from agentz.core.owner_delegation import (
            ClaimIndeterminate, DelegationDenied, authorize_live_action, transition_live_action,
        )
        try:
            action_id = authorize_live_action(workflow_id, params)
        except ClaimIndeterminate as exc:
            try:
                transition_live_action(
                    exc.authorization, "authorized", "reconciliation_required",
                    "CLI claim response indeterminate; handler was not dispatched",
                )
                reconciliation = "marked reconciliation_required"
            except DelegationDenied:
                reconciliation = "reconciliation receipt also indeterminate"
            return _refuse(
                f"claim outcome indeterminate for action {exc.authorization.action_id}; "
                f"{reconciliation}; do not retry"
            )
        except DelegationDenied as exc:
            return _refuse(f"owner delegation gate: {exc}")

    ctx = ExecutionContext(mode=mode, workflow_id=workflow_id, verbose=args.verbose, parameters=params)

    module_path = f"agentz.workflows.handlers.{args.handler}"
    try:
        handler_module = importlib.import_module(module_path)
    except ModuleNotFoundError:
        if action_id is not None:
            from agentz.core.owner_delegation import DelegationDenied, transition_live_action
            try: transition_live_action(action_id, "authorized", "denied", "CLI handler module unavailable")
            except DelegationDenied: pass
        print(
            f"[runner] ERROR: handler module '{module_path}' not found.\n"
            f"  Available handlers live in agentz/workflows/handlers/*.py",
            file=sys.stderr,
        )
        return 1

    handler_fn = getattr(handler_module, "run", None)
    if handler_fn is None:
        if action_id is not None:
            from agentz.core.owner_delegation import DelegationDenied, transition_live_action
            try: transition_live_action(action_id, "authorized", "denied", "CLI handler callable missing")
            except DelegationDenied: pass
        print(
            f"[runner] ERROR: '{module_path}' must define a run(ctx) function.",
            file=sys.stderr,
        )
        return 1

    if mode != Mode.DRY_RUN:
        from agentz.core.owner_delegation import DelegationDenied, transition_live_action
        try:
            if action_id is None:
                return _refuse("owner delegation did not produce an action identifier")
            transition_live_action(action_id, "authorized", "running", f"CLI handler {args.handler} dispatch began")
        except DelegationDenied as exc:
            action_ref = getattr(action_id, "action_id", "unknown")
            print(
                f"[runner] Initial lifecycle transition indeterminate for action {action_ref}; "
                f"do not retry: {exc}",
                file=sys.stderr,
            )
            return 1

    print(f"[runner] Starting handler '{args.handler}' in mode='{mode.value}'")
    try:
        result = handler_fn(ctx)
        if action_id is not None:
            from agentz.core.owner_delegation import DelegationDenied, transition_live_action
            transition_live_action(action_id, "running", "awaiting_external_result", "CLI handler returned; independent verification pending")
        print(f"[runner] Handler '{args.handler}' completed.")
        if result:
            print(f"[runner] Result: {result}")
        return 0
    except KeyboardInterrupt:
        if action_id is not None:
            from agentz.core.owner_delegation import DelegationDenied, transition_live_action
            try: transition_live_action(action_id, "running", "reconciliation_required", "CLI worker interrupted during handler execution")
            except DelegationDenied: pass
        raise
    except Exception as exc:  # noqa: BLE001
        # A lost/denied lifecycle receipt is not a handler exception. The
        # transition may already have committed, so never issue a second
        # transition or re-run the handler to "repair" an indeterminate result.
        if action_id is not None and type(exc).__name__ == "DelegationDenied":
            print(
                f"[runner] Lifecycle outcome indeterminate for action; do not retry: {exc}",
                file=sys.stderr,
            )
            return 1
        if action_id is not None:
            from agentz.core.owner_delegation import DelegationDenied, transition_live_action
            try: transition_live_action(action_id, "running", "permanent_failure", f"CLI handler raised {type(exc).__name__}")
            except DelegationDenied: pass
        print(f"[runner] Handler '{args.handler}' failed: {exc}", file=sys.stderr)
        import traceback
        traceback.print_exc()
        return 1


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
