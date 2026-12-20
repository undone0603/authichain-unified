"""Fail-closed binding between a running AgentZ process and its built source."""
from __future__ import annotations
import hmac, json, os, re
from pathlib import Path
from typing import Mapping
_SHA_RE = re.compile(r"^[0-9a-f]{40}$")
def verify_source_binding(environ: Mapping[str, str] | None = None, identity_path: str | Path | None = None) -> str:
    env = os.environ if environ is None else environ
    runtime_sha = env.get("AGENTZ_SOURCE_SHA", "")
    if not _SHA_RE.fullmatch(runtime_sha):
        raise RuntimeError("AGENTZ_SOURCE_SHA missing or malformed")
    path = Path(identity_path or env.get("AGENTZ_BUILD_IDENTITY_FILE", "/app/agentz-build.json"))
    if path.is_symlink() or not path.is_file():
        raise RuntimeError("immutable AgentZ build identity file missing or unsafe")
    try:
        identity = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise RuntimeError("AgentZ build identity unreadable or malformed") from exc
    build_sha = identity.get("source_sha") if isinstance(identity, dict) else None
    if not isinstance(build_sha, str) or not _SHA_RE.fullmatch(build_sha):
        raise RuntimeError("embedded AgentZ build source SHA missing or malformed")
    if not hmac.compare_digest(runtime_sha, build_sha):
        raise RuntimeError("AgentZ runtime source SHA does not match embedded build SHA")
    return build_sha
