"""Prepare an evidence-gated A2A buyer response; never send it.

This workflow wraps the existing offline buyer_response classifier. It only
reads a fixed local evidence file supplied from an attributable buyer
conversation, writes a human-review draft, and records the input/output
hashes. It cannot contact an agent, make a commitment, accept payment, or
claim independent verification.
"""
from __future__ import annotations

import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from agentz.core.modes import Mode
from agentz.integrations.buyer_response import prepare_buyer_response


def _root() -> Path:
    return Path(__file__).resolve().parents[2]


def _input_path() -> Path:
    return _root() / "data" / "a2a-buyer-conversation.json"


def _output_path() -> Path:
    return _root() / "logs" / "a2a-negotiation-drafts.jsonl"


def _sha256(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def run(ctx: Any) -> dict[str, Any]:
    if ctx.mode == Mode.DRY_RUN:
        return {"status": "skipped", "notes": "Dry-run; no conversation evidence was read."}

    source = _input_path()
    if not source.is_file():
        return {
            "status": "skipped",
            "notes": f"No attributable buyer conversation evidence file: {source}",
        }

    raw = source.read_bytes()
    payload = json.loads(raw.decode("utf-8"))
    prepared = prepare_buyer_response(payload)
    record = {
        "schema_version": 1,
        "occurred_at": datetime.now(timezone.utc).isoformat(),
        "input_path": str(source),
        "input_sha256": _sha256(raw),
        "classification": prepared["classification"],
        "response_mode": prepared["response_mode"],
        "draft": prepared["draft"],
        "send_enabled": False,
        "human_review_required": True,
        "buyer_commitment": prepared["buyer_commitment"],
        "independent_verification": prepared["independent_verification"],
        "delivery_ready": prepared["delivery_ready"],
        "can_accept_payment": prepared["can_accept_payment"],
        "commercial_acceptance": "NOT_ASSERTED",
    }

    destination = _output_path()
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, sort_keys=True, separators=(",", ":")) + "\n")
        handle.flush()
        os.fsync(handle.fileno())
    try:
        os.chmod(destination, 0o600)
    except OSError:
        pass

    return {
        "status": "ok",
        "notes": (
            f"evidence_sha256={record['input_sha256']}; "
            f"classification={record['classification']}; "
            f"draft_log={destination}; send_enabled=false; "
            "human_review_required=true; acceptance=NOT_ASSERTED"
        ),
    }
