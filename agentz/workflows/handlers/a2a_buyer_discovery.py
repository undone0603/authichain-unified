"""Read-only public A2A/MCP buyer-agent discovery campaign for AgentZ.

This workflow queries only the preconfigured public ARD finder. It never
contacts discovered agents, fetches their endpoints, invokes remote tools,
posts listings, negotiates, sends messages, or pays. Finder results are
untrusted discovery metadata. Raw finder responses and request/response
hashes are recorded by ard_discovery.py; this handler adds a campaign
manifest linking each query to the underlying evidence hashes.
"""
from __future__ import annotations

import hashlib
import json
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from agentz.core.modes import Mode
from agentz.integrations.ard_discovery import search_registries

QUERIES = (
    "A2A buyer agents procurement sourcing vendor onboarding supplier qualification purchasing",
    "MCP A2A interoperability conformance security verification independent assessment",
    "IT asset disposition ITAD electronics recycling data erasure reverse logistics procurement",
    "agent identity trust attestations provenance evidence verification compliance buyer",
)
PAGE_SIZE = 10


def _sha256_json(value: Any) -> str:
    raw = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()
    return hashlib.sha256(raw).hexdigest()


def _campaign_log_path() -> Path:
    return Path(__file__).resolve().parents[2] / "logs" / "a2a-buyer-discovery.jsonl"


def run(ctx: Any) -> dict[str, Any]:
    if ctx.mode == Mode.DRY_RUN:
        return {
            "status": "skipped",
            "notes": "Dry-run only; no public finder query was made.",
        }

    campaign_id = str(uuid.uuid4())
    started_at = datetime.now(timezone.utc).isoformat()
    rows: list[dict[str, Any]] = []
    failures = 0

    for query in QUERIES:
        result = search_registries(query, page_size=PAGE_SIZE)
        providers = []
        for provider_result in result.get("results_by_finder", []):
            entries = provider_result.get("results", [])
            providers.append({
                "provider": provider_result.get("provider"),
                "ok": provider_result.get("ok") is True,
                "http_status": provider_result.get("http_status"),
                "result_count": provider_result.get("result_count", len(entries)),
                "request_sha256": provider_result.get("request_sha256"),
                "response_sha256": provider_result.get("response_sha256"),
                "candidate_sha256": [_sha256_json(item) for item in entries],
                "error": provider_result.get("error"),
            })
            if provider_result.get("ok") is not True:
                failures += 1

        rows.append({
            "schema_version": 1,
            "campaign_id": campaign_id,
            "occurred_at": datetime.now(timezone.utc).isoformat(),
            "query": query,
            "providers": providers,
            "result_count": result.get("total_results", 0),
            "mode": "public_read_only_discovery",
            "outbound_messages": 0,
            "remote_agent_invocations": 0,
            "remote_mcp_tool_calls": 0,
            "paid_calls": 0,
            "wallet_operations": 0,
            "commercial_acceptance": "NOT_ASSERTED",
        })

    path = _campaign_log_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, sort_keys=True, separators=(",", ":")) + "\n")
        handle.flush()
        os.fsync(handle.fileno())
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass

    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    total = sum(row["result_count"] for row in rows)
    status = "ok" if failures == 0 else "failed"
    return {
        "status": status,
        "notes": (
            f"campaign_id={campaign_id}; queries={len(rows)}; candidates={total}; "
            f"finder_failures={failures}; audit={path}; sha256={digest}; "
            "outbound=0; remote_invocations=0; paid_calls=0; acceptance=NOT_ASSERTED"
        ),
    }
