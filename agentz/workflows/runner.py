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
import json
import os
import re
import sys
from pathlib import Path
from typing import Optional

from agentz.core.modes import Mode, parse_mode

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

    # The legacy CLI must not import or invoke handlers itself. Resolve the
    # canonical registry entry, then hand the entire dispatch to core.runner,
    # which enforces the shared SI execution boundary before any handler code.
    wf = resolve_registry_entry(args.handler)
    if wf is None:
        return _refuse(
            f"handler '{args.handler}' has no canonical registry entry; "
            "unregistered direct dispatch is disabled"
        )

    from agentz.core.runner import execute as execute_workflow

    result = execute_workflow(
        wf,
        mode,
        verbose=args.verbose,
        audit_log_path=AUDIT_LOG_PATH,
        parameters=params,
    )
    if result.status == "blocked":
        return _refuse(result.notes)
    if result.status == "failed":
        print(
            f"[runner] Handler '{args.handler}' failed: {result.error or result.notes}",
            file=sys.stderr,
        )
        return 1

    print(f"[runner] Workflow '{wf.id}' finished with status='{result.status}'")
    if result.notes:
        print(f"[runner] Result: {result.notes}")
    return 0

if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
