#!/usr/bin/env python3
"""Validate and append to AuthiChain's source/artifact/custody provenance register.

This records provenance assertions; it does not authenticate sources, prove a
physical chain of custody, or make a trust decision. Preserve the JSON file's
Git history as the append-only change record.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any

SCHEMA = "authichain.provenance-register.v1"
CLAIM_TYPES = {"direct_observation", "source_assertion", "custody_assertion", "interpretation", "conclusion"}
CLAIM_STATUSES = {"unverified", "supported", "contested", "independently_verified", "rejected"}
ARTIFACT_TYPES = {"physical_original", "loose_original", "photographic_copy", "digital_capture", "transcript", "publication", "correspondence", "metadata_record", "other"}
HEX_256 = re.compile(r"^[0-9a-f]{64}$")


def _is_time(value: Any) -> bool:
    if not isinstance(value, str) or not value:
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def validate_register(data: Any) -> list[str]:
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["register must be a JSON object"]
    if data.get("schema") != SCHEMA:
        errors.append(f"schema must equal {SCHEMA}")
    if not isinstance(data.get("case_id"), str) or not data["case_id"].strip():
        errors.append("case_id must be a non-empty string")

    artifacts = data.get("artifacts")
    sources = data.get("sources")
    claims = data.get("claims")
    events = data.get("custody_events")
    for name, value in (("artifacts", artifacts), ("sources", sources), ("claims", claims), ("custody_events", events)):
        if not isinstance(value, list):
            errors.append(f"{name} must be an array")
    if errors:
        return errors

    def index(rows: list[Any], key: str, label: str) -> set[str]:
        found: set[str] = set()
        for i, row in enumerate(rows):
            if not isinstance(row, dict):
                errors.append(f"{label}[{i}] must be an object")
                continue
            ident = row.get(key)
            if not isinstance(ident, str) or not ident.strip():
                errors.append(f"{label}[{i}].{key} must be a non-empty string")
            elif ident in found:
                errors.append(f"duplicate {key}: {ident}")
            else:
                found.add(ident)
        return found

    artifact_ids = index(artifacts, "artifact_id", "artifacts")
    source_ids = index(sources, "source_id", "sources")
    index(claims, "claim_id", "claims")
    index(events, "event_id", "custody_events")

    for i, artifact in enumerate(artifacts):
        if not isinstance(artifact, dict):
            continue
        if artifact.get("artifact_type") not in ARTIFACT_TYPES:
            errors.append(f"artifacts[{i}].artifact_type is not recognized")
        if artifact.get("original_or_derivative") not in {"original", "derivative", "unknown"}:
            errors.append(f"artifacts[{i}].original_or_derivative must be original, derivative, or unknown")
        digest = artifact.get("sha256")
        if digest is not None and (not isinstance(digest, str) or not HEX_256.fullmatch(digest)):
            errors.append(f"artifacts[{i}].sha256 must be null or 64 lowercase hex characters")
        if digest is not None and artifact.get("capture_status") not in {"captured", "captured_read_only"}:
            errors.append(f"artifacts[{i}] has a digest but is not marked captured")

    for i, source in enumerate(sources):
        if not isinstance(source, dict):
            continue
        for field in ("title", "source_type", "uri", "capture_status"):
            if not isinstance(source.get(field), str) or not source[field].strip():
                errors.append(f"sources[{i}].{field} must be a non-empty string")
        digest = source.get("sha256")
        if digest is not None and (not isinstance(digest, str) or not HEX_256.fullmatch(digest)):
            errors.append(f"sources[{i}].sha256 must be null or 64 lowercase hex characters")
        if digest is not None and source.get("capture_status") not in {"captured", "captured_read_only"}:
            errors.append(f"sources[{i}] has a digest but is not marked captured")

    for i, claim in enumerate(claims):
        if not isinstance(claim, dict):
            continue
        if not isinstance(claim.get("statement"), str) or not claim["statement"].strip():
            errors.append(f"claims[{i}].statement must be a non-empty string")
        if claim.get("claim_type") not in CLAIM_TYPES:
            errors.append(f"claims[{i}].claim_type is not recognized")
        status = claim.get("status")
        if status not in CLAIM_STATUSES:
            errors.append(f"claims[{i}].status is not recognized")
        refs = claim.get("source_ids")
        if not isinstance(refs, list) or not refs:
            errors.append(f"claims[{i}].source_ids must be a non-empty array")
        else:
            for ref in refs:
                if ref not in source_ids:
                    errors.append(f"claims[{i}] references unknown source_id {ref}")
        refs = claim.get("artifact_ids", [])
        if not isinstance(refs, list):
            errors.append(f"claims[{i}].artifact_ids must be an array")
        else:
            for ref in refs:
                if ref not in artifact_ids:
                    errors.append(f"claims[{i}] references unknown artifact_id {ref}")
        if status == "independently_verified":
            reviewer = claim.get("independent_reviewer")
            author = claim.get("asserted_by")
            if not isinstance(reviewer, str) or not reviewer.strip():
                errors.append(f"claims[{i}] independently_verified requires independent_reviewer")
            elif reviewer == author:
                errors.append(f"claims[{i}] reviewer must differ from asserted_by")

    for i, event in enumerate(events):
        if not isinstance(event, dict):
            continue
        if not isinstance(event.get("artifact_ids"), list) or not event["artifact_ids"]:
            errors.append(f"custody_events[{i}].artifact_ids must be a non-empty array")
        else:
            for ref in event["artifact_ids"]:
                if ref not in artifact_ids:
                    errors.append(f"custody_events[{i}] references unknown artifact_id {ref}")
        if not isinstance(event.get("basis_source_ids"), list) or not event["basis_source_ids"]:
            errors.append(f"custody_events[{i}].basis_source_ids must be a non-empty array")
        else:
            for ref in event["basis_source_ids"]:
                if ref not in source_ids:
                    errors.append(f"custody_events[{i}] references unknown source_id {ref}")
        if event.get("event_time") is not None and not _is_time(event.get("event_time")):
            errors.append(f"custody_events[{i}].event_time must be ISO-8601 or null")
        if not _is_time(event.get("recorded_at")):
            errors.append(f"custody_events[{i}].recorded_at must be ISO-8601")
        if not isinstance(event.get("recorded_by"), str) or not event["recorded_by"].strip():
            errors.append(f"custody_events[{i}].recorded_by must be a non-empty string")
        if not isinstance(event.get("event_type"), str) or not event["event_type"].strip():
            errors.append(f"custody_events[{i}].event_type must be a non-empty string")
        # Custodian values may be null; null explicitly represents an unknown party.
        for field in ("from_custodian", "to_custodian"):
            value = event.get(field)
            if value is not None and not isinstance(value, str):
                errors.append(f"custody_events[{i}].{field} must be a string or null")

    return errors


def append_event(register_path: Path, event_path: Path) -> dict[str, Any]:
    data = json.loads(register_path.read_text(encoding="utf-8"))
    event = json.loads(event_path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(event, dict):
        raise ValueError("register and event must both be JSON objects")
    events = data.get("custody_events")
    if not isinstance(events, list):
        raise ValueError("register custody_events must be an array")
    event_id = event.get("event_id")
    if not isinstance(event_id, str) or not event_id:
        raise ValueError("new event requires a non-empty event_id")
    if any(isinstance(existing, dict) and existing.get("event_id") == event_id for existing in events):
        raise ValueError(f"event_id already exists; append-only duplicate rejected: {event_id}")
    candidate = dict(data)
    candidate["custody_events"] = [*events, event]
    errors = validate_register(candidate)
    if errors:
        raise ValueError("register validation failed: " + "; ".join(errors))
    register_path = register_path.resolve(strict=True)
    fd, temp_name = tempfile.mkstemp(prefix=".provenance-register-", dir=str(register_path.parent))
    try:
        with open(fd, "w", encoding="utf-8", newline="\n", closefd=True) as handle:
            json.dump(candidate, handle, ensure_ascii=False, indent=2, sort_keys=True)
            handle.write("\n")
            handle.flush()
        Path(temp_name).replace(register_path)
    except Exception:
        Path(temp_name).unlink(missing_ok=True)
        raise
    return {"status": "appended", "event_id": event_id, "custody_event_count": len(candidate["custody_events"])}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    validate = sub.add_parser("validate")
    validate.add_argument("--register", required=True, type=Path)
    append = sub.add_parser("append-event")
    append.add_argument("--register", required=True, type=Path)
    append.add_argument("--event", required=True, type=Path)
    args = parser.parse_args()
    try:
        if args.command == "validate":
            errors = validate_register(json.loads(args.register.read_text(encoding="utf-8")))
            print(json.dumps({"status": "valid" if not errors else "invalid", "errors": errors}, indent=2))
            return 0 if not errors else 1
        print(json.dumps(append_event(args.register, args.event), indent=2))
        return 0
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        print(json.dumps({"status": "failed", "error": str(exc)}, indent=2), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
