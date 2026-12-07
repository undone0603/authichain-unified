"""Independently administered, signed, monotonic revocation state.

The revocation custodian is organizationally separate from the owner and
AgentZ. It signs short-lived Ed25519 snapshots. A root-owned minimum sequence
floor prevents replay of an older, otherwise valid snapshot. AgentZ cannot
write the snapshot or sequence floor. Missing, stale, malformed, or rolled
back state denies execution.
"""
from __future__ import annotations

import base64
import json
import os
import re
import stat
from pathlib import Path
from typing import Any

ROOT = Path("/run/agentz/authority")
SNAPSHOT = Path("/run/agentz/revocation/snapshot.json")
SEQUENCE_FLOOR = Path("/run/agentz/revocation/minimum_sequence")
MAX_BYTES = 65536


def _read_root_readonly(path: Path) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        st = os.fstat(stream.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_mode & 0o222:
            raise PermissionError("revocation evidence must be root-owned and non-writable")
        if not os.fstatvfs(stream.fileno()).f_flag & os.ST_RDONLY:
            raise PermissionError("revocation evidence mount must be read-only")
        raw = stream.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("revocation evidence too large")
    return raw


def _canonical(value: dict[str, Any]) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False, allow_nan=False).encode("utf-8")


def verify_snapshot(snapshot: dict[str, Any], config: dict[str, Any],
                    minimum_sequence: int, now: int) -> str | None:
    required = {"custodian_did", "sequence", "issued_at", "expires_at",
                "revoked_delegation_ids", "signature"}
    if set(snapshot) != required:
        return "revocation snapshot schema invalid"
    payload = {k: v for k, v in snapshot.items() if k != "signature"}
    try:
        if snapshot["custodian_did"] != config["revocation_custodian_did"]:
            return "revocation custodian mismatch"
        seq = snapshot["sequence"]
        if type(seq) is not int or seq < minimum_sequence or seq < 1:
            return "revocation snapshot rollback or invalid sequence"
        if type(snapshot["issued_at"]) is not int or type(snapshot["expires_at"]) is not int:
            return "revocation timestamps invalid"
        if snapshot["issued_at"] > now or snapshot["expires_at"] <= now:
            return "revocation snapshot not current"
        if snapshot["expires_at"] - snapshot["issued_at"] > int(config["revocation_max_ttl_seconds"]):
            return "revocation snapshot lifetime exceeds policy"
        revoked = snapshot["revoked_delegation_ids"]
        if (not isinstance(revoked, list) or len(revoked) != len(set(revoked)) or
                any(not isinstance(x, str) or not re.fullmatch(r"0x[0-9a-f]{64}", x) for x in revoked)):
            return "revocation list invalid"
        key = base64.b64decode(config["revocation_custodian_public_key"], validate=True)
        signature = base64.b64decode(snapshot["signature"], validate=True)
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
        Ed25519PublicKey.from_public_bytes(key).verify(signature, _canonical(payload))
    except Exception:
        return "revocation signature or evidence invalid"
    return None


def verify_revocation_state(config: dict[str, Any], delegation_id: str,
                            now: int) -> str | None:
    try:
        def unique(pairs):
            out = {}
            for key, value in pairs:
                if key in out:
                    raise ValueError("duplicate JSON key")
                out[key] = value
            return out
        snapshot = json.loads(_read_root_readonly(SNAPSHOT), object_pairs_hook=unique)
        floor_raw = _read_root_readonly(SEQUENCE_FLOOR).decode("ascii").strip()
        if not floor_raw.isdecimal():
            return "revocation sequence floor invalid"
        floor = int(floor_raw)
        reason = verify_snapshot(snapshot, config, floor, now)
        if reason:
            return reason
        if delegation_id in snapshot["revoked_delegation_ids"]:
            return "delegation revoked"
    except Exception:
        return "independent revocation state unavailable"
    return None
