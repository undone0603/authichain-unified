"""Read-only NASA/JPL Horizons collection with a verifiable evidence bundle.

This module retrieves public ephemerides only. It does not connect to, command,
or read telemetry from either Voyager spacecraft.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

API_URL = "https://ssd.jpl.nasa.gov/api/horizons.api"
TARGETS = {"voyager1": "-31", "voyager2": "-32"}
TOOL_ID = "agentz-voyager-public-data"
TOOL_VERSION = "1.0.0"
USER_AGENT = f"{TOOL_ID}/{TOOL_VERSION} (read-only public research)"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _date_range(start_date: str, days: int) -> tuple[str, str]:
    start = date.fromisoformat(start_date)
    if not 1 <= days <= 30:
        raise ValueError("days must be between 1 and 30")
    return start.isoformat(), (start + timedelta(days=days)).isoformat()


def _request_url(target_id: str, start: str, stop: str) -> str:
    params = {
        "format": "text",
        "COMMAND": target_id,
        "OBJ_DATA": "YES",
        "MAKE_EPHEM": "YES",
        "EPHEM_TYPE": "OBSERVER",
        "CENTER": "500@399",
        "START_TIME": start,
        "STOP_TIME": stop,
        "STEP_SIZE": "1 d",
        "QUANTITIES": "20,21",
    }
    return API_URL + "?" + urllib.parse.urlencode(params)


def _fetch(url: str, timeout: float) -> tuple[bytes, int, str]:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "text/plain"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read(2_000_001), int(response.status), str(response.geturl())


def _write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def _safe_artifact_name(name: str) -> bool:
    return bool(name) and "/" not in name and "\\" not in name and name not in {".", ".."}


def collect(output_root: Path, start_date: str, days: int = 1, timeout: float = 30.0) -> dict[str, Any]:
    """Fetch both public Horizons ephemerides and write a hash-bound evidence bundle."""
    start, stop = _date_range(start_date, days)
    if not 1 <= timeout <= 120:
        raise ValueError("timeout must be between 1 and 120 seconds")

    generated = datetime.now(timezone.utc)
    run_id = generated.strftime("%Y%m%dT%H%M%SZ")
    bundle = output_root / f"voyager-{run_id}"
    bundle.mkdir(parents=True, exist_ok=False)
    records: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []

    for name, target_id in TARGETS.items():
        url = _request_url(target_id, start, stop)
        try:
            raw, status, final_url = _fetch(url, timeout)
            if len(raw) > 2_000_000:
                raise ValueError("response exceeded 2,000,000-byte safety limit")
            text = raw.decode("utf-8", errors="replace")
            filename = f"{name}.horizons.txt"
            _write(bundle / filename, raw)
            records.append({
                "target": name,
                "horizons_command": target_id,
                "request_url": url,
                "response_url": final_url,
                "retrieved_utc": _utc_now(),
                "http_status": status,
                "artifact": filename,
                "bytes": len(raw),
                "sha256": sha256_bytes(raw),
                "ephemeris_start_marker_present": "$$SOE" in text,
                "ephemeris_end_marker_present": "$$EOE" in text,
            })
        except Exception as exc:  # preserve partial results and report the failure
            errors.append({"target": name, "error_type": type(exc).__name__, "error": str(exc)})

    manifest: dict[str, Any] = {
        "schema": "authichain.space-evidence.v1",
        "tool": {"id": TOOL_ID, "version": TOOL_VERSION},
        "collector_source_sha256": sha256_bytes(Path(__file__).read_bytes()),
        "run_id": run_id,
        "generated_utc": _utc_now(),
        "collection": {
            "source": "NASA/JPL Horizons API",
            "api_url": API_URL,
            "mode": "read-only public ephemeris retrieval",
            "spacecraft_contact_attempted": False,
            "spacecraft_commands_sent": False,
            "onboard_telemetry_accessed": False,
            "start_date_utc": start,
            "stop_date_utc_exclusive": stop,
            "step": "1 day",
            "observer_center": "500@399 (Earth geocenter)",
        },
        "results": records,
        "errors": errors,
        "historical_reference": {
            "record_id": "VOYAGER-OBS-001",
            "relay_job_id": "d680051d-3bd0-41e2-a169-6591e28fc081",
            "historical_execution_utc": "2026-11-29T04:06:57Z",
            "historical_exit_code": 0,
            "historical_response_bytes": {"voyager1": 8294, "voyager2": 8480},
            "historical_raw_response_hashes_available_in_relay_export": False,
        },
        "supporting_files": ["README.md", "voyager_public_data.py", "review-receipt.template.json"],
        "limitations": [
            "Horizons ephemerides are public trajectory calculations, not spacecraft telemetry.",
            "Successful API retrieval does not establish contact with or control of a spacecraft.",
            "A successful HTTP response is not NASA endorsement or independent mission acceptance.",
        ],
    }
    manifest["collection_complete"] = (
        len(records) == len(TARGETS)
        and not errors
        and all(r["http_status"] == 200 and r["ephemeris_start_marker_present"] and r["ephemeris_end_marker_present"] for r in records)
    )
    manifest_bytes = (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode("utf-8")
    _write(bundle / "manifest.json", manifest_bytes)
    source_copy = Path(__file__).read_bytes()
    _write(bundle / "voyager_public_data.py", source_copy)
    readme = (
        "# Voyager Public Data Evidence Bundle\\n\\n"
        f"Run: {run_id}\\n"
        f"Query interval: {start} through {stop} (stop exclusive), daily steps.\\n"
        "Source: NASA/JPL Horizons public API. This is public ephemeris data, not spacecraft telemetry.\\n\\n"
        "## Contents\\n"
        "- manifest.json: query, provenance, retrieval and limitation metadata.\\n"
        "- voyager1.horizons.txt / voyager2.horizons.txt: exact raw API response bytes when retrieval succeeded.\\n"
        "- SHA256SUMS: hashes for all bundle artifacts except this checksum file itself.\\n"
        "- README.md: this guide.\\n"
        "- voyager_public_data.py: exact collector/verification source used for this run.\\n"
        "- review-receipt.template.json: blank template for an independent reviewer; copy it elsewhere before filling it in.\\n\\n"
        "## Verify\\n"
        "Run `python voyager_public_data.py verify .` from this directory using Python 3.11+.\\n"
        "Verification checks byte integrity against the supplied manifest and SHA256SUMS.\\n"
        "It does not prove scientific correctness, NASA acceptance, spacecraft contact, or telemetry access.\\n\\n"
        "Historical reference: VOYAGER-OBS-001 relay job "
        "d680051d-3bd0-41e2-a169-6591e28fc081 completed successfully on 2026-11-28 local time. "
        "The relay export redacts its original response hashes; this bundle is a fresh, separately hashed retrieval.\\n"
    ).encode("utf-8")
    _write(bundle / "README.md", readme)
    review_template = {
        "schema": "authichain.space-evidence-review.v1",
        "status": "uncompleted_template",
        "bundle_run_id": run_id,
        "manifest_sha256": sha256_bytes(manifest_bytes),
        "reviewer": None,
        "reviewer_organization": None,
        "reviewed_utc": None,
        "checks": {
            "sha256sums_valid": None,
            "raw_artifacts_match_manifest": None,
            "collector_source_hash_matches_manifest": None,
            "request_parameters_reviewed": None,
            "source_interpretation_reviewed": None,
        },
        "findings": [],
        "signature_or_receipt_reference": None,
        "note": "Template only. Copy it outside this immutable bundle before completion; it is not independent acceptance.",
    }
    _write(bundle / "review-receipt.template.json", (json.dumps(review_template, indent=2, sort_keys=True) + "\\n").encode("utf-8"))

    checksum_names = sorted([r["artifact"] for r in records] + ["manifest.json", "README.md", "voyager_public_data.py", "review-receipt.template.json"])
    checksum_lines = [f"{sha256_bytes((bundle / name).read_bytes())}  {name}" for name in checksum_names]
    _write(bundle / "SHA256SUMS", ("\n".join(checksum_lines) + "\n").encode("ascii"))

    manifest["bundle_path"] = str(bundle)
    return manifest


def verify(bundle: Path) -> dict[str, Any]:
    """Verify the bundle's checksum list and every manifest-declared raw response."""
    checksum_file = bundle / "SHA256SUMS"
    manifest_file = bundle / "manifest.json"
    if not checksum_file.is_file() or not manifest_file.is_file():
        raise ValueError("bundle must contain manifest.json and SHA256SUMS")

    listed: dict[str, str] = {}
    for line in checksum_file.read_text(encoding="ascii").splitlines():
        parts = line.split("  ", 1)
        if len(parts) != 2 or not _safe_artifact_name(parts[1]):
            raise ValueError("invalid SHA256SUMS entry")
        expected, name = parts
        if name in listed or len(expected) != 64 or any(ch not in "0123456789abcdefABCDEF" for ch in expected):
            raise ValueError("duplicate or invalid checksum entry")
        listed[name] = expected

    actual_names = set(listed)
    if "manifest.json" not in actual_names:
        raise ValueError("manifest.json is not covered by SHA256SUMS")

    for name, expected in listed.items():
        path = bundle / name
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"missing or unsafe artifact: {name}")
        actual = sha256_bytes(path.read_bytes())
        if actual != expected:
            raise ValueError(f"SHA-256 mismatch: {name}")

    manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
    if manifest.get("schema") != "authichain.space-evidence.v1":
        raise ValueError("unsupported evidence manifest schema")
    results = manifest.get("results")
    if not isinstance(results, list):
        raise ValueError("manifest results must be a list")

    declared: set[str] = {"manifest.json"}
    supporting_files = manifest.get("supporting_files", [])
    if not isinstance(supporting_files, list):
        raise ValueError("manifest supporting_files must be a list")
    for name in supporting_files:
        if not _safe_artifact_name(name) or name not in listed or name in declared:
            raise ValueError("manifest references an unsafe, duplicate or unhashed supporting file")
        declared.add(name)
    if "voyager_public_data.py" in supporting_files:
        source_hash = sha256_bytes((bundle / "voyager_public_data.py").read_bytes())
        if source_hash != manifest.get("collector_source_sha256"):
            raise ValueError("collector source hash does not match manifest")
    seen_targets: set[str] = set()
    for item in results:
        target = item.get("target")
        if target not in TARGETS or target in seen_targets:
            raise ValueError("manifest has an unknown or duplicate target")
        seen_targets.add(target)
        name = item.get("artifact")
        if not _safe_artifact_name(name) or name not in listed or name in declared:
            raise ValueError("manifest references an unsafe, duplicate or unhashed artifact")
        raw = (bundle / name).read_bytes()
        if len(raw) != item.get("bytes") or sha256_bytes(raw) != item.get("sha256"):
            raise ValueError(f"manifest artifact metadata mismatch: {name}")
        declared.add(name)

    if declared != actual_names:
        raise ValueError("checksum list and manifest artifact inventory differ")

    return {
        "verified": True,
        "bundle": str(bundle),
        "artifacts_verified": len(actual_names),
        "raw_responses_verified": len(results),
        "manifest_sha256": sha256_bytes(manifest_file.read_bytes()),
        "collection_complete": (
            len(results) == len(TARGETS)
            and not manifest.get("errors")
            and all(
                item.get("http_status") == 200
                and item.get("ephemeris_start_marker_present")
                and item.get("ephemeris_end_marker_present")
                for item in results
            )
        ),
        "interpretation": "Integrity verified; source content and scientific interpretation still require review.",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    collect_parser = sub.add_parser("collect", help="retrieve public Voyager ephemerides")
    collect_parser.add_argument("--out", type=Path, default=Path("evidence/voyager"))
    collect_parser.add_argument("--start-date", default=datetime.now(timezone.utc).date().isoformat())
    collect_parser.add_argument("--days", type=int, default=1)
    collect_parser.add_argument("--timeout", type=float, default=30.0)
    verify_parser = sub.add_parser("verify", help="verify an existing evidence bundle")
    verify_parser.add_argument("bundle", type=Path)
    args = parser.parse_args(argv)

    try:
        if args.command == "collect":
            result = collect(args.out, args.start_date, args.days, args.timeout)
            print(json.dumps(result, indent=2, sort_keys=True))
            return 0 if result["collection_complete"] else 2
        result = verify(args.bundle)
        print(json.dumps(result, indent=2, sort_keys=True))
        return 0
    except Exception as exc:
        print(f"error: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
