#!/usr/bin/env python3
"""Offline, fail-closed validator for a DHIA Wayback evidence record.

Validates timestamp/URL consistency, chronology, source inventory, excerpt
hashes and metric-scope matching. It cannot authenticate the publisher,
prove the underlying claim, or establish independent archive custody.
"""
from __future__ import annotations
import argparse, hashlib, json, re
from datetime import date
from pathlib import Path
from typing import Any

SCHEMA = "authichain.dhia.wayback-record.v1"
TS_RE = re.compile(r"^[0-9]{14}$")
ARCHIVE_RE = re.compile(r"^https://web\.archive\.org/web/([0-9]{14})(?:id_)?/")

def _valid_excerpt(entry: dict[str, Any], prefix: str, errors: list[str]) -> None:
    excerpt = entry.get("excerpt")
    expected = entry.get("excerpt_sha256")
    if not isinstance(excerpt, str) or not excerpt:
        errors.append(f"{prefix}:excerpt_missing")
        return
    actual = hashlib.sha256(excerpt.encode("utf-8")).hexdigest()
    if not isinstance(expected, str) or actual != expected:
        errors.append(f"{prefix}:excerpt_hash_mismatch")

def evaluate(record_path: Path) -> dict[str, Any]:
    errors: list[str] = []
    try:
        r = json.loads(record_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return {"status":"invalid","errors":[f"record_unreadable:{type(exc).__name__}"],
                "outcome":"unverified","acceptance":"blocked"}
    if not isinstance(r, dict) or r.get("schema") != SCHEMA:
        return {"status":"invalid","errors":["unsupported_schema"],
                "outcome":"unverified","acceptance":"blocked"}
    claim = r.get("claim") if isinstance(r.get("claim"), dict) else {}
    capture = r.get("archive_capture") if isinstance(r.get("archive_capture"), dict) else {}
    ts = capture.get("timestamp")
    if not isinstance(ts, str) or not TS_RE.fullmatch(ts):
        errors.append("capture_timestamp_malformed")
    else:
        try:
            captured = date(int(ts[:4]), int(ts[4:6]), int(ts[6:8]))
            published = date.fromisoformat(claim.get("publication_date", ""))
            observed = date.fromisoformat(r.get("observed_on_utc_date", ""))
            if captured < published: errors.append("capture_precedes_publication")
            if captured > observed: errors.append("capture_after_observation_date")
        except (TypeError, ValueError):
            errors.append("record_dates_malformed")
    archive_url = capture.get("archive_url")
    match = ARCHIVE_RE.match(archive_url) if isinstance(archive_url, str) else None
    if not match:
        errors.append("archive_url_malformed")
    elif isinstance(ts, str) and match.group(1) != ts:
        errors.append("archive_url_timestamp_mismatch")
    if capture.get("original_url") != claim.get("source_url"):
        errors.append("original_url_mismatch")
    if capture.get("status") != 200: errors.append("capture_not_http_200")
    if capture.get("content_type") != "text/html": errors.append("capture_content_type_unexpected")
    if capture.get("exact_timestamp_match") is not True: errors.append("capture_timestamp_not_exact")
    _valid_excerpt(capture, "capture", errors)

    sources = r.get("sources")
    if not isinstance(sources, list) or not sources:
        errors.append("source_inventory_empty")
        sources = []
    ids = {s.get("id") for s in sources if isinstance(s, dict)}
    for i, source in enumerate(sources):
        if not isinstance(source, dict):
            errors.append(f"source_{i}:malformed")
            continue
        _valid_excerpt(source, f"source_{i}", errors)
        if source.get("archive_timestamp"):
            stamp = source["archive_timestamp"]
            archived = ARCHIVE_RE.match(source.get("archive_url", ""))
            if not isinstance(stamp, str) or not TS_RE.fullmatch(stamp) or not archived or archived.group(1) != stamp:
                errors.append(f"source_{i}:archive_metadata_mismatch")
    matching = []
    try:
        deadline = date.fromisoformat(claim.get("deadline", ""))
        for src in r.get("outcome_sources", []):
            if src.get("source_id") not in ids:
                errors.append("outcome_source_reference_missing")
                continue
            if src.get("metric_scope") != claim.get("metric_scope"): continue
            if date.fromisoformat(src.get("published_date", "")) <= deadline: continue
            matching.append(src)
    except (TypeError, ValueError):
        errors.append("outcome_dates_malformed")
    outcome = "supported_by_publisher_reports" if matching else "unverified_or_scope_mismatch"
    lookup = r.get("current_wayback_lookup") if isinstance(r.get("current_wayback_lookup"), dict) else {}
    nearest = lookup.get("nearest_capture_timestamp")
    current_archive = "nearest_capture_only"
    if lookup.get("requested_date_match") is True:
        current_archive = "exact_date_capture_found"
    elif nearest and TS_RE.fullmatch(str(nearest)):
        current_archive = "nearest_capture_only"
    status = "evidence_packet_valid" if not errors else "invalid"
    return {
        "status":status, "errors":errors,
        "checks":{"source_excerpts_checked":1+len(sources),"scope_matched_outcome_sources":len(matching)},
        "outcome":outcome, "author_attribution":"publisher_attributed_only",
        "independent_custody":"not_established", "independent_reproduction":"not_established",
        "acceptance":"blocked",
        "acceptance_reason":"prototype does not validate signed third-party custody and verifier receipts",
        "current_day_archive":current_archive
    }

def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("record", type=Path)
    args = parser.parse_args()
    result = evaluate(args.record)
    print(json.dumps(result, indent=2))
    return 0 if result["status"] == "evidence_packet_valid" else 1

if __name__ == "__main__":
    raise SystemExit(main())
