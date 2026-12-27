"""Additional deny-only admission gate at the shared workflow runner.

A read-only operator policy is necessary, never sufficient, for live dispatch.
This is not a sandbox, signed delegation, budget broker or permission grant.
"""
from __future__ import annotations

import json
import os
import re
import stat
import time
from pathlib import Path

POLICY_PATH = Path("/run/agentz/containment.json")
MAX_POLICY_BYTES = 65536

# The only live parameterized workflow admitted by this implementation.
# Digest is SHA-256 of RFC-independent canonical JSON schema bytes:
# {"additionalProperties":false,"properties":{"message":{"maxLength":4000,
# "minLength":1,"type":"string"}},"required":["message"],"type":"object"}
OPENAI_MFA_MESSAGE_SCHEMA_SHA256 = (
    "fa47348760667b814f74d5a802d1d9ee157acdf74bf9e552ea11b0d9d2b04d8a"
)
PARAMETERIZED_WORKFLOW_SCHEMAS = {
    (
        "openai_mfa_message_investigation",
        "handlers.openai_mfa_message_investigation",
    ): OPENAI_MFA_MESSAGE_SCHEMA_SHA256,
}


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


def evaluate_policy(
    policy: object,
    workflow_id: str,
    handler: str,
    *,
    now: int,
    parameter_schema_sha256: str | None = None,
) -> str | None:
    """Return a denial reason, or None (no additional veto).

    A parameterized invocation must match both the exact workflow/handler pair
    and the exact parameter-schema digest in the root-owned operator policy.
    """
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
    entries: dict[tuple[str, str], str | None] = {}
    for row in allowed:
        if not isinstance(row, dict):
            return "invalid containment allowlist entry"
        keys = set(row)
        base_keys = {"workflow_id", "handler"}
        if keys not in (base_keys, base_keys | {"parameter_schema_sha256"}):
            return "invalid containment allowlist entry"
        if not all(
            isinstance(row[name], str) and 0 < len(row[name]) <= 200
            for name in base_keys
        ):
            return "invalid containment allowlist entry"
        schema_digest = None
        if "parameter_schema_sha256" in row:
            schema_digest = row["parameter_schema_sha256"]
            if (
                not isinstance(schema_digest, str)
                or re.fullmatch(r"[0-9a-f]{64}", schema_digest) is None
            ):
                return "invalid containment parameter schema digest"
        pair = (row["workflow_id"], row["handler"])
        if pair in entries:
            return "duplicate containment allowlist entry"
        entries[pair] = schema_digest
    pair = (workflow_id, handler)
    if pair not in entries:
        return "workflow not admitted by containment policy"
    if parameter_schema_sha256 is not None:
        if entries[pair] != parameter_schema_sha256:
            return "workflow parameters not admitted by containment policy"
    return None


def _validated_parameter_schema(wf, parameters) -> str | None:
    """Return the fixed schema digest only for the exact approved message shape."""
    pair = (wf.id, wf.handler)
    expected = PARAMETERIZED_WORKFLOW_SCHEMAS.get(pair)
    if expected is None:
        return None
    if type(parameters) is not dict or set(parameters) != {"message"}:
        return None
    message = parameters.get("message")
    if not isinstance(message, str) or not 1 <= len(message) <= 4000:
        return None
    return expected


def live_dispatch_denial(wf, mode, parameters) -> str | None:
    """Deny live dispatch unless a low-risk workflow is explicitly admitted.

    Parameterless low-risk handlers retain the original admission behavior.
    One exact parameterized workflow may be admitted only by a root-owned
    policy entry that binds the exact handler and parameter-schema digest.
    Dry-run behavior is unchanged; dry-run is NOT a security boundary.
    The caller must still enforce existing release, credentials and risk gates.
    """
    if mode == "dry-run":
        return None
    if mode not in {"auto", "confirm"}:
        return "unknown execution mode"
    if (
        wf.risk_class != "low"
        or wf.requires_human_approval
        or wf.confirm_before_run
        or wf.reputational_impact != "low"
        or wf.context_fetcher
        or wf.notifications
        or type(wf.financial_limit_usd) not in (int, float)
        or wf.financial_limit_usd != 0
    ):
        return "workflow exceeds initial containment admission scope"

    parameter_schema_sha256 = None
    if parameters is not None and parameters != {}:
        parameter_schema_sha256 = _validated_parameter_schema(wf, parameters)
        if parameter_schema_sha256 is None:
            return "workflow parameters exceed admitted schema"

    try:
        return evaluate_policy(
            _read_operator_policy(),
            wf.id,
            wf.handler,
            now=int(time.time()),
            parameter_schema_sha256=parameter_schema_sha256,
        )
    except (OSError, ValueError, TypeError, RecursionError):
        return "operator containment policy unavailable or invalid"
