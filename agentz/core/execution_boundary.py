"""Fail-closed handler execution boundary.

The current AgentZ handler runtime is a general-purpose Python process.
Handlers can perform direct network, filesystem, subprocess, database, and
payment effects without passing through ExecutionContext. In-process checks
cannot reliably constrain hostile or simply unreviewed Python code.

Until a separate OS-isolated worker and narrow capability broker are present,
all handler dispatch is denied in every mode. A handler labelled dry-run may
still perform direct effects, so dry-run is not trusted as a sandbox. This
module intentionally has no environment-variable or caller-controlled bypass.
"""
from __future__ import annotations

from agentz.core.modes import Mode


def live_execution_boundary_denial(mode: Mode) -> str | None:
    return (
        "live execution denied: isolated capability broker is not installed; "
        "direct handler side effects are not contained"
    )


def require_isolated_capability_broker(operation: str) -> None:
    """Deny direct capability execution until the isolated broker is installed.

    This guard protects helpers callable outside the registry runner. It has no
    environment-variable, caller-controlled, or mode-based bypass.
    """
    reason = live_execution_boundary_denial(Mode.AUTO)
    if reason is not None:
        raise PermissionError(f"{operation}: {reason}")
