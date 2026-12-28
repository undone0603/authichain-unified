"""Pure-stdlib validator, secret scanner, and SHA-256 manifest builder for training/authentic-economy/.

SHA-256 proves byte integrity relative to a reference only — NOT ownership or legal clearance.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any

TRAINING_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = TRAINING_ROOT.parents[1]
MANIFEST_PATH = TRAINING_ROOT / "DATASET-MANIFEST.json"
DATASET_PATH = TRAINING_ROOT / "12-datasets" / "dataset.jsonl"
CHECKSUMS_PATH = Path(__file__).resolve().parent / "CHECKSUMS.sha256"

REQUIRED_DIRS = [
    "00-foundations",
    "01-authichain",
    "02-qron",
    "03-govchain",
    "04-strainchain",
    "05-agentz",
    "06-mcp-a2a",
    "07-security",
    "08-autonomous-commerce",
    "09-infrastructure",
    "10-case-studies",
    "11-laboratories",
    "12-datasets",
    "13-commercial-products",
    "14-instructor-materials",
    "15-provenance",
    "REPRODUCIBLE-LABS",
]

REQUIRED_ROOT_DELIVERABLES = [
    "FIRST-RELEASE-README.md",
    "MASTER-SOURCE-INVENTORY.md",
    "REPOSITORY-ARCHITECTURE-GUIDE.md",
    "AUTHENTIC-ECONOMY-FOUNDATIONS.md",
    "AUTHICHAIN-DEVELOPER-COURSE.md",
    "QRON-IMPLEMENTATION-GUIDE.md",
    "GOVCHAIN-CASE-STUDY.md",
    "STRAINCHAIN-CASE-STUDY.md",
    "AGENTZ-OPERATOR-COURSE.md",
    "MCP-A2A-PRACTITIONER-GUIDE.md",
    "TRUST-AND-SECURITY-ENGINEERING.md",
    "GIFT-CONCIERGE-CASE-STUDY.md",
    "ENGINEERING-ACHIEVEMENTS-CASEBOOK.md",
    "DATASET-MANIFEST.json",
    "DATASET-RIGHTS-REGISTER.md",
    "DATASET-PROVENANCE.md",
    "COMMERCIAL-PRODUCT-CATALOG.md",
    "LICENSING-BOUNDARIES.md",
    "FREE-TO-PAID-LEARNING-PATH.md",
    "EXECUTION-AND-VERIFICATION-REPORT.md",
]

REQUIRED_RECORD_FIELDS = [
    "record_id",
    "dataset_id",
    "topic",
    "project",
    "subsystem",
    "content_type",
    "source_reference",
    "source_commit",
    "source_version",
    "historical_context",
    "problem",
    "implementation",
    "outcome",
    "verification_status",
    "reproduction_instructions",
    "learning_objectives",
    "rights_classification",
    "commercial_license_status",
    "transformation_history",
    "exclusions",
    "version",
]

SECRET_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("pem_private_key", re.compile(r"BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY")),
    ("stripe_live_key", re.compile(r"\bsk_" + r"live_[A-Za-z0-9]{10,}")),
    ("github_pat", re.compile(r"\bghp_" + r"[A-Za-z0-9]{20,}")),
    ("jwt_token", re.compile(r"\beyJhbGci" + r"[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}")),
    ("jwk_private_d", re.compile(r'"d"\s*:\s*"[A-Za-z0-9_\-]{20,}"')),
]

HASH_EXCLUDES = {
    "DATASET-MANIFEST.json",
    "EXECUTION-AND-VERIFICATION-REPORT.md",
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def collect_hash_targets() -> list[Path]:
    targets = [DATASET_PATH]
    for name in sorted(REQUIRED_ROOT_DELIVERABLES):
        if name in HASH_EXCLUDES:
            continue
        p = TRAINING_ROOT / name
        if p.is_file():
            targets.append(p)
    return targets


def write_checksums_and_manifest() -> dict[str, str]:
    checksums: dict[str, str] = {}
    lines: list[str] = []
    for path in collect_hash_targets():
        rel_repo = path.relative_to(REPO_ROOT).as_posix()
        rel_train = path.relative_to(TRAINING_ROOT).as_posix()
        digest = sha256_file(path)
        checksums[rel_train] = digest
        lines.append(f"{digest}  {rel_repo}")

    CHECKSUMS_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")

    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    manifest["checksums_sha256"] = checksums
    manifest["record_count"] = sum(
        1 for line in DATASET_PATH.read_text(encoding="utf-8").splitlines() if line.strip()
    )
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return checksums


def validate_all(check_report_exists: bool = True) -> dict[str, Any]:
    errors: list[str] = []

    for d in REQUIRED_DIRS:
        if not (TRAINING_ROOT / d).is_dir():
            errors.append(f"missing_directory:{d}")

    for f in REQUIRED_ROOT_DELIVERABLES:
        if f == "EXECUTION-AND-VERIFICATION-REPORT.md" and not check_report_exists:
            continue
        if not (TRAINING_ROOT / f).is_file():
            errors.append(f"missing_root_deliverable:{f}")

    records: list[dict[str, Any]] = []
    for lineno, line in enumerate(DATASET_PATH.read_text(encoding="utf-8").splitlines(), start=1):
        if not line.strip():
            continue
        try:
            rec = json.loads(line)
        except json.JSONDecodeError as exc:
            errors.append(f"dataset_json_error:line_{lineno}:{exc}")
            continue
        records.append(rec)
        for field in REQUIRED_RECORD_FIELDS:
            val = rec.get(field)
            if not isinstance(val, str) or not val.strip():
                errors.append(f"dataset_missing_field:{rec.get('record_id', lineno)}:{field}")
        for ref in str(rec.get("source_reference", "")).split(";"):
            ref_clean = ref.strip()
            if ref_clean and not (REPO_ROOT / ref_clean).exists():
                errors.append(f"missing_cited_path:{rec.get('record_id', lineno)}:{ref_clean}")

    if not records:
        errors.append("dataset_empty")

    self_path = Path(__file__).resolve()
    scanned_files = 0
    for path in sorted(TRAINING_ROOT.rglob("*")):
        if not path.is_file() or path.resolve() == self_path:
            continue
        if path.suffix.lower() not in {".md", ".json", ".jsonl", ".py", ".sha256", ".txt"}:
            continue
        scanned_files += 1
        text = path.read_text(encoding="utf-8", errors="ignore")
        for label, pattern in SECRET_PATTERNS:
            if pattern.search(text):
                errors.append(f"secret_pattern_hit:{label}:{path.relative_to(TRAINING_ROOT).as_posix()}")

    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    checksums = manifest.get("checksums_sha256", {})
    if not checksums:
        errors.append("manifest_checksums_empty")
    for rel_train, expected in checksums.items():
        target = TRAINING_ROOT / rel_train
        if not target.is_file():
            errors.append(f"manifest_target_missing:{rel_train}")
        elif sha256_file(target) != expected:
            errors.append(f"manifest_hash_mismatch:{rel_train}")

    return {
        "ok": len(errors) == 0,
        "records": len(records),
        "scanned_files": scanned_files,
        "checksummed_files": len(checksums),
        "errors": errors,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--write-checksums", action="store_true")
    parser.add_argument("--allow-missing-report", action="store_true")
    args = parser.parse_args()

    if args.write_checksums:
        write_checksums_and_manifest()

    report = validate_all(check_report_exists=not args.allow_missing_report)
    sys.stdout.write(json.dumps(report, indent=2) + "\n")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
