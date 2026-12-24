#!/usr/bin/env python3
"""Compare a shadow appraisal with a baseline without changing live decisions.

This is a deterministic, offline comparison utility. It never invokes a verifier,
writes to a production service, or promotes a shadow result to acceptance.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

SCHEMA = "authichain.shadow-pilot-input.v1"
OUTPUT_SCHEMA = "authichain.shadow-pilot-report.v1"
DECISIONS = {"HOLD", "PASS", "FAIL", "REVIEW", "NOT_RUN"}


def load_input(path: Path, label: str) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"{label} input cannot be read: {type(exc).__name__}") from exc
    if not isinstance(data, dict):
        raise ValueError(f"{label} input must be a JSON object")
    required = ("schema", "run_id", "case_id", "decision", "evidence_manifest_sha256", "provenance_register_sha256")
    for field in required:
        if field not in data:
            raise ValueError(f"{label} input missing {field}")
    if data["schema"] != SCHEMA:
        raise ValueError(f"{label} input has unsupported schema")
    if not isinstance(data["run_id"], str) or not data["run_id"].strip():
        raise ValueError(f"{label}.run_id must be a non-empty string")
    if not isinstance(data["case_id"], str) or not data["case_id"].strip():
        raise ValueError(f"{label}.case_id must be a non-empty string")
    if data["decision"] not in DECISIONS:
        raise ValueError(f"{label}.decision must be one of {sorted(DECISIONS)}")
    for field in ("evidence_manifest_sha256", "provenance_register_sha256"):
        value = data[field]
        if value is not None and (not isinstance(value, str) or len(value) != 64 or any(c not in "0123456789abcdef" for c in value)):
            raise ValueError(f"{label}.{field} must be null or a lowercase SHA-256 digest")
    if not isinstance(data.get("findings", []), list):
        raise ValueError(f"{label}.findings must be an array")
    return data


def compare(baseline: dict[str, Any], shadow: dict[str, Any]) -> dict[str, Any]:
    if baseline["case_id"] != shadow["case_id"]:
        raise ValueError("baseline and shadow case_id values differ")
    if baseline["run_id"] == shadow["run_id"]:
        raise ValueError("baseline and shadow run_id values must differ")
    fields = ("decision", "evidence_manifest_sha256", "provenance_register_sha256", "findings")
    differences = {
        field: {"baseline": baseline.get(field), "shadow": shadow.get(field)}
        for field in fields if baseline.get(field) != shadow.get(field)
    }
    return {
        "schema": OUTPUT_SCHEMA,
        "status": "SHADOW_ONLY",
        "case_id": baseline["case_id"],
        "baseline_run_id": baseline["run_id"],
        "shadow_run_id": shadow["run_id"],
        "baseline_decision": baseline["decision"],
        "shadow_decision": shadow["decision"],
        "decision_agreement": baseline["decision"] == shadow["decision"],
        "differences": differences,
        "difference_count": len(differences),
        "live_decision_changed": False,
        "promotion": "PROHIBITED_BY_SHADOW_RUNNER",
        "independent_review": "REQUIRED",
        "limitations": [
            "This comparison does not establish source truth, physical authenticity, custody, or reviewer independence.",
            "A matching decision is not independent acceptance.",
            "A differing decision is a review signal, not authority to change the live decision.",
            "The baseline remains authoritative until the existing independent approval process changes it."
        ]
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", required=True, type=Path)
    parser.add_argument("--shadow", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    try:
        baseline = load_input(args.baseline, "baseline")
        shadow = load_input(args.shadow, "shadow")
        report = compare(baseline, shadow)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True) + "\\n", encoding="utf-8")
        print(json.dumps({"status": report["status"], "report_path": str(args.output), "difference_count": report["difference_count"], "live_decision_changed": False}, indent=2))
        return 0
    except (OSError, ValueError) as exc:
        print(json.dumps({"status": "failed", "error": str(exc)}, indent=2), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
