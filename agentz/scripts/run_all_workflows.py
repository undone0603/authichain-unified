"""Deprecated bulk workflow runner — permanently disabled.

The former implementation imported every handler by file path and executed it
in AUTO mode, bypassing the common admission boundary. Keep this command as a
clear failure for stale callers; never restore direct handler discovery here.
"""
import sys

POLICY_REFUSED = 2


def run_all_workflows() -> int:
    print(
        "[firewall] BLOCKED: bulk direct handler dispatch is disabled in every mode; "
        "the isolated capability broker is not installed",
        file=sys.stderr,
    )
    return POLICY_REFUSED


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(run_all_workflows())
