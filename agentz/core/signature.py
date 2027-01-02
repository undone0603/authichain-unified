"""
agentz.core.signature
---------------------
Signature check for /scan, done by the JavaScript reference verifier
(protocol/verifier.mjs) rather than a second Python implementation that
could drift from it.

`signature_valid` is True only when all of these hold:
  - the verifier accepts the record's Ed25519 signature and validity window
    (verdict `verified` or `valid-unanchored`);
  - the signing key is the issuer and is in AGENTZ_TRUSTED_ISSUERS, which is
    reserved for independent product issuers; AgentZ's own identity key is
    categorically rejected as a product issuer even if accidentally allowlisted;
  - credentialSubject.id equals the product's metadata.subject_id, so a record
    signed for one product cannot verify another.

It is None ("not checked") whenever the check could not be completed: no
record, no trusted issuers configured, product has no subject_id, or Node or
the verifier is unavailable. assess_scans treats None as unverified.
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, Optional

REPO_ROOT = Path(__file__).resolve().parents[2]
VERIFIER = Path(__file__).with_name("verify_record.mjs").resolve()
PROTOCOL_VERIFIER = (REPO_ROOT / "protocol" / "verifier.mjs").resolve()
TIMEOUT_SECONDS = 5.0
MAX_INPUT_BYTES = 256 * 1024
MAX_OUTPUT_BYTES = 64 * 1024
MIN_NODE_VERSION = (26, 15, 0)


def trusted_issuers() -> set[str]:
    """Allowlist for independent PRODUCT attestation issuers only."""
    raw = os.environ.get("AGENTZ_TRUSTED_ISSUERS", "")
    return {d.split("#")[0].strip() for d in raw.split(",") if d.strip()}


def trusted_agent_identity_issuers() -> set[str]:
    """Separate allowlist for organizational AgentID issuers; never product issuers."""
    raw = os.environ.get("AGENTZ_TRUSTED_AGENT_IDENTITY_ISSUERS", "")
    return {d.split("#")[0].strip() for d in raw.split(",") if d.strip()}


def agent_self_did_key() -> Optional[str]:
    # Import lazily to avoid an identity/signature module cycle.
    try:
        from agentz.core.identity import DID_KEY
        return DID_KEY.split("#")[0]
    except Exception:
        return None


def _result(valid: Optional[bool], reason: str, verdict: Optional[str] = None) -> Dict[str, Any]:
    return {"signature_valid": valid, "reason": reason, "verdict": verdict}


def _verifier_environment(node: str) -> Dict[str, str]:
    # Do not inherit issuer secrets, tokens, proxy settings, NODE_OPTIONS or
    # caller-controlled environment from the API process.
    return {
        "PATH": str(Path(node).resolve().parent),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
    }


@lru_cache(maxsize=8)
def _node_permission_runtime_supported(node: str) -> bool:
    """Require the patched Node LTS runtime that provides the stable permission model."""
    try:
        result = subprocess.run(
            [node, "--version"],
            check=True,
            capture_output=True,
            text=True,
            timeout=2.0,
            env=_verifier_environment(node),
        )
    except (OSError, subprocess.SubprocessError):
        return False
    match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", result.stdout.strip())
    if not match:
        return False
    return tuple(int(part) for part in match.groups()) >= MIN_NODE_VERSION


async def run_verifier(record: Dict[str, Any], anchor: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Run the fixed reference verifier in a permission-restricted Node process."""
    node = os.environ.get("AGENTZ_NODE_BIN") or shutil.which("node")
    if (
        not node
        or not _node_permission_runtime_supported(node)
        or not VERIFIER.is_file()
        or not PROTOCOL_VERIFIER.is_file()
    ):
        return None

    try:
        payload = json.dumps(
            {"record": record, "anchor": anchor},
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
    except (TypeError, ValueError, UnicodeError):
        return None
    if len(payload) > MAX_INPUT_BYTES:
        return None

    proc = None
    try:
        proc = await asyncio.create_subprocess_exec(
            node,
            "--permission",
            f"--allow-fs-read={PROTOCOL_VERIFIER}",
            "--max-old-space-size=64",
            "--max-semi-space-size=4",
            str(VERIFIER),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=str(REPO_ROOT),
            env=_verifier_environment(node),
            close_fds=True,
        )
        out, _ = await asyncio.wait_for(
            proc.communicate(payload),
            timeout=TIMEOUT_SECONDS,
        )
    except asyncio.TimeoutError:
        if proc is not None and proc.returncode is None:
            proc.kill()
            await proc.wait()
        return None
    except (OSError, asyncio.SubprocessError):
        return None
    if proc.returncode != 0 or len(out) > MAX_OUTPUT_BYTES:
        return None
    try:
        result = json.loads(out.decode("utf-8"))
    except (UnicodeError, ValueError):
        return None
    if not isinstance(result, dict) or result.get("verdict") not in {
        "verified", "valid-unanchored", "invalid"
    }:
        return None
    return result


async def check_scan_signature(
    record: Optional[Dict[str, Any]],
    anchor: Optional[Dict[str, Any]],
    expected_subject: Optional[str],
) -> Dict[str, Any]:
    if not record:
        return _result(None, "no_record")
    issuers = trusted_issuers()
    if not issuers:
        return _result(None, "no_trusted_issuers")
    if not expected_subject:
        return _result(None, "product_has_no_subject_id")

    issuer_claim = str(record.get("issuer", "")).split("#")[0]
    if issuer_claim and issuer_claim == agent_self_did_key():
        return _result(False, "agent_self_key_not_product_issuer")

    verdict = await run_verifier(record, anchor)
    if verdict is None:
        return _result(None, "verifier_unavailable")

    name = verdict.get("verdict")
    if name == "invalid" or verdict.get("checks", {}).get("signature") is not True:
        reasons = ",".join(verdict.get("reasons") or []) or "invalid"
        return _result(False, reasons, name)
    # The verifier checks the signature against proof.verificationMethod when
    # present, so trust is decided on that key, and the issuer must be it:
    # otherwise a record could name a trusted issuer but be signed by any key.
    issuer = str(record.get("issuer", "")).split("#")[0]
    signer = str((record.get("proof") or {}).get("verificationMethod") or issuer).split("#")[0]
    if signer != issuer or signer not in issuers:
        return _result(False, "issuer_not_trusted", name)
    if (record.get("credentialSubject") or {}).get("id") != expected_subject:
        return _result(False, "subject_mismatch", name)
    return _result(True, "ok", name)
