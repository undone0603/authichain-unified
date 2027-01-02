"""Deprecated AgentZ handler CLI — dispatch permanently disabled.

This entry point predates the shared runner admission boundary and imports
handlers directly. It is retained only for command-line compatibility.
Every mode is refused before registry lookup or handler import. Future
execution must use the shared protected runner and its isolated capability
broker; this legacy module must never be re-enabled as a dispatch path.
"""
from __future__ import annotations

import argparse
import os
import re
import sys
from pathlib import Path
from typing import Optional

from agentz.core.modes import Mode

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
        description="Deprecated AgentZ handler runner (dispatch disabled).",
    )
    parser.add_argument(
        "--handler",
        required=True,
        help="Legacy handler name; accepted for compatibility but never executed.",
    )
    parser.add_argument(
        "--mode",
        default=os.getenv("AGENTZ_MODE") or "dry-run",
        choices=["dry-run", "confirm", "auto"],
        help="Retained for compatibility; every mode is denied.",
    )
    parser.add_argument(
        "--params",
        type=str,
        help="Retained for compatibility; parameters are never read or used.",
    )
    parser.add_argument("--verbose", action="store_true", default=True)
    args = parser.parse_args(argv)

    if not _HANDLER_NAME.fullmatch(args.handler):
        print(f"[runner] ERROR: invalid handler name {args.handler!r}", file=sys.stderr)
        return 1

    requested_mode = Mode(args.mode)
    # Intentionally unconditional. Do not load the registry, apply a risk-mode
    # exception, import a handler, or treat dry-run as a security boundary.
    return _refuse(
        f"legacy direct handler dispatch is disabled in mode '{requested_mode.value}'; "
        "the isolated capability broker is not installed"
    )


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
