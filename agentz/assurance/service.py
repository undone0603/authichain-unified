"""Build reproducible AgentZ technical evaluation records from real local evidence."""
from __future__ import annotations

import hashlib
import os
import re
import stat
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping, Sequence

from agentz.assurance.crypto import AgentZSigner, canonical_json
from agentz.core.identity import DID_WEB


_SHA = re.compile(r"^[0-9a-f]{40}$|^[0-9a-f]{64}$")
_ALLOWED_OUTCOMES = {"pass", "fail", "skipped", "inconclusive", "not_tested"}
_MAX_EVIDENCE_FILES = 64
_MAX_EVIDENCE_FILE_BYTES = 32 * 1024 * 1024
_MAX_TOTAL_EVIDENCE_BYTES = 128 * 1024 * 1024
_SECRET_PATTERNS = (
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    re.compile(r"(?i)Bearer\s+[A-Za-z0-9._~+/=-]{8,}"),
    re.compile(r"(?i)(?:api[_-]?key|secret|password|token|authorization|cookie)\s*[:=]\s*\S{8,}"),
    re.compile(r"://[^/@:]+:[^/@]+@"),
)
_RUNTIME_FIELDS = {
    "os", "architecture", "python", "node", "container_image", "runner",
    "platform", "runtime_version", "kernel", "host_image", "package_manager",
}


def _safe_text(value: str, field: str) -> str:
    if not isinstance(value, str):
        raise ValueError(f"{field} must be text")
    if any(pattern.search(value) for pattern in _SECRET_PATTERNS):
        raise ValueError(f"{field} appears to contain secret material; redact it before recording")
    return value


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _evidence_root(root: str | Path | None = None) -> Path:
    configured = root if root is not None else os.environ.get("AGENTZ_ASSURANCE_EVIDENCE_ROOT")
    if not configured:
        raise ValueError("AGENTZ_ASSURANCE_EVIDENCE_ROOT is not configured")
    path = Path(configured).expanduser()
    if not path.is_absolute() or path.is_symlink() or not path.is_dir():
        raise ValueError("assurance evidence root must be an existing absolute directory")
    resolved = path.resolve(strict=True)
    repo_root = Path(__file__).resolve().parents[2]
    try:
        resolved.relative_to(repo_root)
    except ValueError:
        pass
    else:
        raise ValueError("assurance evidence root must be outside the repository")
    if os.name != "nt" and stat.S_IMODE(resolved.stat().st_mode) & 0o077:
        raise ValueError("assurance evidence root permissions must be private (0700)")
    return resolved


def hash_evidence_files(
    paths: Sequence[str],
    *,
    root: str | Path | None = None,
) -> list[dict[str, Any]]:
    """Hash files under a private evidence root; never accepts URLs or traversal."""
    if not paths or len(paths) > _MAX_EVIDENCE_FILES:
        raise ValueError("provide between 1 and 64 evidence files")
    base = _evidence_root(root)
    if len(set(paths)) != len(paths):
        raise ValueError("evidence file paths must be unique")
    manifest: list[dict[str, Any]] = []
    total = 0
    for relative in paths:
        if not isinstance(relative, str) or not relative.strip():
            raise ValueError("evidence file path must be a non-empty relative path")
        supplied = Path(relative)
        if supplied.is_absolute() or ".." in supplied.parts or relative.startswith(("http://", "https://")):
            raise ValueError("evidence files must be relative paths inside the configured evidence root")
        candidate = base / supplied
        current = base
        for part in supplied.parts:
            current = current / part
            if current.is_symlink():
                raise ValueError("symlinked evidence paths are not accepted")
        try:
            resolved = candidate.resolve(strict=True)
            resolved.relative_to(base)
        except (OSError, ValueError) as exc:
            raise ValueError("evidence file is missing or outside the evidence root") from exc
        if not resolved.is_file():
            raise ValueError("evidence reference must resolve to a regular file")
        size = resolved.stat().st_size
        if size > _MAX_EVIDENCE_FILE_BYTES:
            raise ValueError("one evidence file exceeds the 32 MiB limit")
        digest = hashlib.sha256()
        counted = 0
        with resolved.open("rb") as stream:
            while chunk := stream.read(1024 * 1024):
                counted += len(chunk)
                if counted > _MAX_EVIDENCE_FILE_BYTES:
                    raise ValueError("evidence file changed or exceeds size limit while hashing")
                digest.update(chunk)
        if counted != size:
            raise ValueError("evidence file changed while hashing")
        total += counted
        if total > _MAX_TOTAL_EVIDENCE_BYTES:
            raise ValueError("total evidence exceeds the 128 MiB limit")
        manifest.append({
            "path": supplied.as_posix(),
            "sha256": "sha256:" + digest.hexdigest(),
            "bytes": counted,
        })
    return manifest


def build_evaluation_record(
    *,
    signer: AgentZSigner,
    case: Mapping[str, Any],
    scope: Sequence[str],
    method_id: str,
    method_version: str,
    criteria: Sequence[str],
    test_cases: Sequence[Mapping[str, Any]],
    evidence_paths: Sequence[str],
    source_revision: str,
    runtime: Mapping[str, Any],
    dependencies: Sequence[str],
    limitations: Sequence[str] = (),
    evidence_root: str | Path | None = None,
) -> dict[str, Any]:
    """Create an AgentZ-signed evaluation, never a conformity certificate."""
    case_id = case.get("case_id")
    subject_ref = case.get("subject_ref")
    if not isinstance(case_id, str) or not isinstance(subject_ref, str):
        raise ValueError("case metadata is malformed")
    if not scope or len(scope) > 32 or not all(isinstance(x, str) and x.strip() for x in scope):
        raise ValueError("scope must contain 1 to 32 non-empty entries")
    for value in scope:
        _safe_text(value, "scope")
    _safe_text(method_id, "method_id")
    _safe_text(method_version, "method_version")
    if not method_id.strip() or not method_version.strip():
        raise ValueError("method_id and method_version are required")
    if not criteria or len(criteria) > 64 or not all(isinstance(x, str) and x.strip() for x in criteria):
        raise ValueError("criteria must contain 1 to 64 non-empty entries")
    for value in criteria:
        _safe_text(value, "criteria")
    if not test_cases or len(test_cases) > 200:
        raise ValueError("provide 1 to 200 test cases")
    if not _SHA.fullmatch(source_revision):
        raise ValueError("source_revision must be a full 40- or 64-character Git SHA")
    if not isinstance(runtime, Mapping) or not runtime:
        raise ValueError("runtime metadata is required")
    for key, value in runtime.items():
        if key not in _RUNTIME_FIELDS:
            raise ValueError(f"runtime field is not allowlisted: {key}")
        if isinstance(value, str):
            _safe_text(value, "runtime")
            if len(value) > 256:
                raise ValueError("runtime values must not exceed 256 characters")
        elif not isinstance(value, (int, float, bool)):
            raise ValueError("runtime values must be short scalar values")
    if len(dependencies) > 128 or not all(isinstance(x, str) and x.strip() for x in dependencies):
        raise ValueError("dependencies must contain at most 128 non-empty strings")
    for value in dependencies:
        _safe_text(value, "dependency")

    manifest = hash_evidence_files(evidence_paths, root=evidence_root)
    evidence_by_path = {item["path"]: item for item in manifest}
    normalized_tests: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for item in test_cases:
        test_id = item.get("test_id")
        outcome = item.get("outcome")
        expected = item.get("expected")
        observed = item.get("observed")
        refs = item.get("evidence_refs", [])
        if not isinstance(test_id, str) or not test_id.strip() or test_id in seen_ids:
            raise ValueError("test_case test_id values must be unique non-empty strings")
        seen_ids.add(test_id)
        if outcome not in _ALLOWED_OUTCOMES:
            raise ValueError(f"unsupported test outcome for {test_id}")
        if not isinstance(expected, str) or not isinstance(observed, str):
            raise ValueError(f"test case {test_id} requires expected and observed strings")
        _safe_text(expected, f"{test_id}.expected")
        _safe_text(observed, f"{test_id}.observed")
        if not isinstance(refs, list) or any(ref not in evidence_by_path for ref in refs):
            raise ValueError(f"test case {test_id} references unknown evidence")
        normalized_tests.append({
            "test_id": test_id,
            "outcome": outcome,
            "expected": expected,
            "observed": observed,
            "evidence_refs": refs,
        })

    outcomes = [test["outcome"] for test in normalized_tests]
    if "fail" in outcomes:
        test_result = "fail"
    elif all(outcome == "pass" for outcome in outcomes):
        test_result = "pass"
    else:
        test_result = "hold"

    for value in limitations:
        _safe_text(value, "limitation")
    issued_at = _utc_now()
    fallback_limits = [
        "This is an AgentZ technical evaluation record, not a conformity certificate.",
        "A signature proves record integrity and AgentZ key control, not the truth of the underlying claims.",
        "Physical product authenticity requires separate subject-to-item binding and evidence.",
        "Accreditation and external recognition are not asserted.",
    ]
    record_id = f"urn:authichain:agentz-evaluation:{uuid.uuid4()}"
    unsigned = {
        "schema": "https://authichain.com/assurance/schemas/agentz-evaluation-v1.json",
        "type": "AgentZEvaluationRecord",
        "record_id": record_id,
        "case_id": case_id,
        "authority_id": "urn:authichain:agentz:assurance",
        "issuer": signer.did_key,
        "agent": DID_WEB,
        "issued_at": issued_at,
        "valid_until": signer.valid_until,
        "subject": {"reference": subject_ref},
        "assessment": {
            "scope": list(scope),
            "method": {"id": method_id, "version": method_version},
            "criteria": list(criteria),
            "test_cases": normalized_tests,
            "test_result": test_result,
            "claim_level": "evidence_assessed",
            "independence_class": case.get("independence_class", "independence_not_established"),
            "limitations": list(limitations) if limitations else fallback_limits,
        },
        "provenance": {
            "source_revision": source_revision,
            "runtime": dict(runtime),
            "dependencies": list(dependencies),
            "evidence": manifest,
        },
        "claims": {
            "evidence_assessed": True,
            "independently_reproduced": False,
            "conformity_certified": False,
            "accredited_assessment": False,
            "externally_recognized": False,
            "physical_authenticity_established": False,
        },
        "statement": (
            "AgentZ signed this technical evaluation under its published AgentZ identity. "
            "The signature authenticates this record and its listed evidence digests; it "
            "does not by itself establish impartiality, competence, conformity certification, "
            "accreditation, external recognition, or physical product authenticity."
        ),
    }
    signature = signer.sign(unsigned)
    record_hash = hashlib.sha256(canonical_json(unsigned)).hexdigest()
    return {
        **unsigned,
        "record_sha256": "sha256:" + record_hash,
        "signature": signature,
    }
