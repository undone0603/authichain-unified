"""Retired bulk dispatcher.

The previous implementation imported every workflow handler and invoked it
directly in AUTO mode, bypassing the registry, containment, owner delegation,
and durable action ledger. Bulk live dispatch is intentionally disabled.
Use agentz.workflows.runner for one individually authorized workflow.
"""
from __future__ import annotations

import sys

POLICY_REFUSED = 2


def run_all_workflows() -> int:
    print(
        "[firewall] BLOCKED: legacy bulk AUTO dispatch is retired; "
        "use agentz.workflows.runner with an individually scoped workflow, "
        "runtime containment, owner delegation, and durable lifecycle record.",
        file=sys.stderr,
    )
    return POLICY_REFUSED


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(run_all_workflows())
