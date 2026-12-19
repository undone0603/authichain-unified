"""Isolated ASGI benchmark for AgentZ read-only endpoints.

Runs the actual FastAPI app in-process via ASGITransport; it does not bind a port,
resume Local Runner, contact the runtime, or invoke workflow/action endpoints.
"""
from __future__ import annotations

import asyncio
import json
import os
import resource
import statistics
import time
from collections import Counter
from pathlib import Path

import httpx

from agentz.api.main import app

TARGET_PER_MINUTE = int(os.getenv("TARGET_PER_MINUTE", "4000"))
DURATION_SECONDS = float(os.getenv("DURATION_SECONDS", "60"))
ENDPOINTS = ("/health", "/identity")


async def run() -> dict:
    interval = 60.0 / TARGET_PER_MINUTE
    latencies: dict[str, list[float]] = {path: [] for path in ENDPOINTS}
    statuses: Counter[str] = Counter()
    errors: Counter[str] = Counter()
    started = time.perf_counter()
    deadline = started + DURATION_SECONDS
    next_issue = started
    issued = 0
    semaphore = asyncio.Semaphore(128)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://agentz-benchmark.invalid",
        timeout=5.0,
    ) as client:
        async def one(path: str) -> None:
            async with semaphore:
                begin = time.perf_counter()
                try:
                    response = await client.get(path)
                    statuses[f"{path}:{response.status_code}"] += 1
                    await response.aread()
                except Exception as exc:  # benchmark evidence, not silent success
                    errors[f"{path}:{type(exc).__name__}"] += 1
                finally:
                    latencies[path].append((time.perf_counter() - begin) * 1000)

        pending: set[asyncio.Task] = set()
        while next_issue < deadline:
            path = ENDPOINTS[issued % len(ENDPOINTS)]
            pending.add(asyncio.create_task(one(path)))
            issued += 1
            next_issue += interval
            delay = next_issue - time.perf_counter()
            if delay > 0:
                await asyncio.sleep(delay)
            if len(pending) >= 256:
                done, pending = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
                for task in done:
                    task.result()
        if pending:
            await asyncio.gather(*pending)

    elapsed = time.perf_counter() - started

    def summary(values: list[float]) -> dict:
        ordered = sorted(values)
        def percentile(p: float) -> float:
            if not ordered:
                return 0.0
            return round(ordered[min(len(ordered) - 1, int((len(ordered) - 1) * p))], 3)
        return {
            "count": len(values),
            "p50_ms": percentile(0.50),
            "p95_ms": percentile(0.95),
            "p99_ms": percentile(0.99),
        }

    completed = sum(statuses.values())
    return {
        "lane": "AgentZ",
        "source": "agentz.api.main:app",
        "endpoints": list(ENDPOINTS),
        "network": "in-process ASGITransport; no listening socket",
        "target_calls_per_minute": TARGET_PER_MINUTE,
        "duration_seconds": round(elapsed, 3),
        "attempted": issued,
        "completed_http_responses": completed,
        "achieved_http_responses_per_minute": round(completed * 60 / elapsed, 2),
        "statuses": dict(statuses),
        "errors": dict(errors),
        "latency": {path: summary(values) for path, values in latencies.items()},
        "peak_rss_kib": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
        "limitations": [
            "in-process ASGI benchmark; not deployed-container throughput",
            "identity endpoint reads local identity status",
            "does not exercise workflow execution or external dependencies",
            "run separately from Signals and DEX",
        ],
    }


if __name__ == "__main__":
    result = asyncio.run(run())
    out = Path(os.getenv("REPORT_PATH", "agentz-read-only-benchmark.json"))
    out.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2))
