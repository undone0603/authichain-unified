"""Additional deny-only admission gate at the shared workflow runner.

A read-only operator policy is necessary, never sufficient, for live dispatch.
This is not a sandbox, signed delegation, budget broker or permission grant.
"""
from __future__ import annotations

import json
import os
import stat
import time
from pathlib import Path

POLICY_PATH = Path("/run/agentz/containment.json")
MAX_POLICY_BYTES = 65536


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate policy key")
        result[key] = value
    return result


def _read_operator_policy() -> dict:
    # No path or policy from task parameters. Reject symlinks, mutable mounts,
    # non-regular files and root execution. No fallback to an agent-writable file.
    if os.geteuid() == 0:
        raise PermissionError("runner must be unprivileged")
    fd = os.open(POLICY_PATH, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0:
            raise PermissionError("policy must be a root-owned regular file")
        if info.st_mode & 0o222:
            raise PermissionError("policy must not have write bits")
        if not os.fstatvfs(stream.fileno()).f_flag & os.ST_RDONLY:
            raise PermissionError("policy mount must be read-only")
        raw = stream.read(MAX_POLICY_BYTES + 1)
    if len(raw) > MAX_POLICY_BYTES:
        raise ValueError("policy too large")
    return json.loads(raw, object_pairs_hook=_unique_object)


def evaluate_policy(policy: object, workflow_id: str, handler: str,
                    *, now: int) -> str | None:
    """Return a denial reason, or None (no additional veto)."""
    if not isinstance(policy, dict) or set(policy) != {
        "version", "halt", "expires_at", "allowed"
    }:
        return "invalid containment policy"
    if type(policy["version"]) is not int or policy["version"] != 1:
        return "invalid containment policy version"
    if type(policy["halt"]) is not bool or policy["halt"]:
        return "containment halt"
    expires = policy["expires_at"]
    if type(expires) is not int or expires <= now:
        return "containment policy expired or invalid"
    allowed = policy["allowed"]
    if not isinstance(allowed, list) or len(allowed) > 256:
        return "invalid containment allowlist"
    entries = set()
    for row in allowed:
        if (not isinstance(row, dict) or set(row) != {"workflow_id", "handler"}
                or not all(isinstance(v, str) and 0 < len(v) <= 200
                           for v in row.values())):
            return "invalid containment allowlist entry"
        pair = (row["workflow_id"], row["handler"])
        if pair in entries:
            return "duplicate containment allowlist entry"
        entries.add(pair)
    if (workflow_id, handler) not in entries:
        return "workflow not admitted by containment policy"
    return None


def live_dispatch_denial(wf, mode, parameters) -> str | None:
    """Conservative first slice: only reviewed, parameterless low-risk handlers.

    Existing dry-run behavior is unchanged; dry-run is NOT a security boundary.
    The caller must still enforce existing release, credentials and risk gates.
    """
    if mode == "dry-run":
        return None
    if mode not in {"auto", "confirm"}:
        return "unknown execution mode"
    params = parameters if isinstance(parameters, dict) else {}
    authority_dependent = (
        bool(getattr(wf, "authority_required", False))
        or params.get("authority_required") is True
        or any(key in params for key in (
            "authority_claim", "authority_claim_id", "authority_status", "delegation_id",
        ))
    )
    if authority_dependent:
        # The shared AgentZ runner is intentionally not allowed to trust a
        # caller-supplied ACTIVE label. Until it fetches and verifies a matching
        # signed claim from the production authority verifier, deny live work.
        return "authority-dependent execution blocked: runner has no verified ACTIVE claim integration"
    if (wf.risk_class != "low" or wf.requires_human_approval
            or wf.confirm_before_run or wf.reputational_impact != "low"
            or wf.context_fetcher or wf.notifications or parameters
            or type(wf.financial_limit_usd) not in (int, float)
            or wf.financial_limit_usd != 0):
        return "workflow exceeds initial containment admission scope"
    try:
        return evaluate_policy(_read_operator_policy(), wf.id, wf.handler,
                               now=int(time.time()))
    except (OSError, ValueError, TypeError, RecursionError):
        return "operator containment policy unavailable or invalid"
