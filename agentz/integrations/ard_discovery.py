"""Guarded, read-only client for public Agentic Resource Discovery (ARD) finders.

Discovery returns untrusted directory metadata. This module never resolves or
invokes a returned MCP/A2A endpoint; authentication, authorization, invocation
and commercial acceptance are recorded as separate evidence stages.
"""
from __future__ import annotations

import hashlib
import json
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

# The Hugging Face Discover endpoint is published in Hugging Face's official
# ARD launch documentation. Do not add a finder here until its operator
# publishes the endpoint, schema, and terms in primary documentation.
PROVIDERS: dict[str, str] = {
    "huggingface": "https://huggingface-hf-discover.hf.space/search",
}
DEFAULT_PROVIDERS = tuple(PROVIDERS)
DEFAULT_AUDIT_PATH = Path(__file__).resolve().parents[1] / "logs" / "ard-events.jsonl"
MAX_RESPONSE_BYTES = 262_144
MAX_PAGE_SIZE = 10
DEFAULT_TIMEOUT_SECONDS = 10.0
ARD_RESOURCE_TYPES = (
    "application/a2a-agent-card+json",
    "application/mcp-server-card+json",
)

Transport = Callable[[str, dict[str, Any], float], tuple[int, bytes, dict[str, str]]]


class ArDDiscoveryError(Exception):
    """A bounded ARD discovery failure with a stable code."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _request_payload(query: str, page_size: int) -> dict[str, Any]:
    clean = query.strip()
    if not clean:
        raise ArDDiscoveryError("invalid_query", "query must not be empty")
    if len(clean) > 1000:
        raise ArDDiscoveryError("invalid_query", "query exceeds 1000 characters")
    size = min(max(int(page_size), 1), MAX_PAGE_SIZE)
    return {
        "query": {
            "text": clean,
            "filter": {"type": list(ARD_RESOURCE_TYPES)},
        },
        "pageSize": size,
    }


def _http_transport(
    url: str, payload: dict[str, Any], timeout: float
) -> tuple[int, bytes, dict[str, str]]:
    try:
        import httpx
    except ImportError as exc:
        raise ArDDiscoveryError("dependency_missing", "httpx is required for ARD search") from exc
    try:
        response = httpx.post(
            url,
            json=payload,
            timeout=timeout,
            follow_redirects=False,
            headers={
                "Accept": "application/json",
                "Content-Type": "application/json",
                "User-Agent": "AuthiChain-AgentZ-ARD/1.0",
            },
        )
    except httpx.HTTPError as exc:
        raise ArDDiscoveryError("transport_error", type(exc).__name__) from None
    raw = response.content
    if len(raw) > MAX_RESPONSE_BYTES:
        raise ArDDiscoveryError("response_too_large", "ARD response exceeds evidence limit")
    return response.status_code, raw, dict(response.headers)


def _extract_entries(document: Any) -> list[dict[str, Any]]:
    if not isinstance(document, dict):
        return []
    for key in ("results", "items", "entries"):
        values = document.get(key)
        if isinstance(values, list):
            return [value for value in values if isinstance(value, dict)]
    return []


def _append_events(path: Path, events: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        for event in events:
            handle.write(json.dumps(event, sort_keys=True, separators=(",", ":")) + "\n")


def _event(
    stage: str,
    provider: str,
    status: str,
    *,
    query_sha256: str,
    request_sha256: str,
    response_sha256: str | None = None,
    details: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "event_id": str(uuid.uuid4()),
        "occurred_at": _utc_now(),
        "stage": stage,
        "provider": provider,
        "status": status,
        "query_sha256": query_sha256,
        "request_sha256": request_sha256,
        "response_sha256": response_sha256,
        "details": details or {},
    }


def search_registry(
    query: str,
    provider: str,
    *,
    page_size: int = 5,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    transport: Transport | None = None,
    audit_path: Path = DEFAULT_AUDIT_PATH,
) -> dict[str, Any]:
    """Search one preconfigured ARD finder; no arbitrary target URL is accepted."""
    if provider not in PROVIDERS:
        raise ArDDiscoveryError("unknown_provider", f"provider must be one of {', '.join(DEFAULT_PROVIDERS)}")
    payload = _request_payload(query, page_size)
    encoded_request = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    query_bytes = query.strip().encode()
    request_hash = _sha256(encoded_request)
    query_hash = _sha256(query_bytes)
    endpoint = PROVIDERS[provider]
    sender = transport or _http_transport
    started = time.monotonic()
    requested_at = _utc_now()

    status: int | None = None
    raw = b""
    headers: dict[str, str] = {}
    document: Any = None
    error: dict[str, str] | None = None
    try:
        status, raw, headers = sender(endpoint, payload, min(max(timeout_seconds, 1), 20))
        if len(raw) > MAX_RESPONSE_BYTES:
            raise ArDDiscoveryError("response_too_large", "ARD response exceeds evidence limit")
        try:
            document = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            error = {"code": "invalid_json", "message": "finder response was not valid JSON"}
        if status < 200 or status >= 300:
            error = {
                "code": "http_error",
                "message": f"finder returned HTTP {status}",
            }
    except ArDDiscoveryError as exc:
        error = {"code": exc.code, "message": str(exc)}
    except Exception as exc:  # injected transports may fail too
        error = {"code": "transport_error", "message": type(exc).__name__}

    duration_ms = round((time.monotonic() - started) * 1000)
    received_at = _utc_now()
    response_hash = _sha256(raw) if raw else None
    entries = _extract_entries(document) if error is None else []
    is_success = error is None and status is not None and 200 <= status < 300

    discovery_status = "MATCHES_FOUND" if entries else "NO_MATCHES"
    if not is_success:
        discovery_status = "BLOCKED" if status in (401, 403) else "FAILED"
    auth_status = (
        "NOT_REQUIRED_FOR_PUBLIC_QUERY"
        if is_success
        else "AUTH_REQUIRED"
        if status in (401, 403)
        else "UNKNOWN"
    )

    response_text = raw.decode("utf-8", errors="replace") if raw else ""
    events = [
        _event(
            "discovery",
            provider,
            discovery_status,
            query_sha256=query_hash,
            request_sha256=request_hash,
            response_sha256=response_hash,
            details={
                "endpoint": endpoint,
                "requested_at": requested_at,
                "received_at": received_at,
                "http_status": status,
                "duration_ms": duration_ms,
                "result_count": len(entries),
                "request": payload,
                "response_body": response_text,
                "error": error,
            },
        ),
        _event(
            "authentication",
            provider,
            auth_status,
            query_sha256=query_hash,
            request_sha256=request_hash,
            response_sha256=response_hash,
            details={
                "observed": "no credentials were sent",
                "http_status": status,
            },
        ),
        _event(
            "authorization",
            provider,
            "READ_ONLY_SEARCH_ONLY",
            query_sha256=query_hash,
            request_sha256=request_hash,
            response_sha256=response_hash,
            details={
                "authorization_source": "operator_request",
                "scope": "query this allowlisted public ARD finder only",
                "remote_capability_invocation_authorized": False,
            },
        ),
        _event(
            "invocation",
            provider,
            "NOT_ATTEMPTED_DISCOVERY_ONLY",
            query_sha256=query_hash,
            request_sha256=request_hash,
            response_sha256=response_hash,
            details={"reason": "search results are untrusted metadata, not permission to connect"},
        ),
        _event(
            "commercial_acceptance",
            provider,
            "NOT_ASSERTED",
            query_sha256=query_hash,
            request_sha256=request_hash,
            response_sha256=response_hash,
            details={"reason": "directory discovery is not buyer interest, agreement, or acceptance"},
        ),
    ]
    _append_events(audit_path, events)

    return {
        "provider": provider,
        "endpoint": endpoint,
        "ok": is_success,
        "http_status": status,
        "query": query.strip(),
        "requested_at": requested_at,
        "received_at": received_at,
        "duration_ms": duration_ms,
        "request_sha256": request_hash,
        "response_sha256": response_hash,
        "result_count": len(entries),
        "results": entries,
        "error": error,
        "stages": {
            "discovery": discovery_status,
            "authentication": auth_status,
            "authorization": "READ_ONLY_SEARCH_ONLY",
            "invocation": "NOT_ATTEMPTED_DISCOVERY_ONLY",
            "commercial_acceptance": "NOT_ASSERTED",
        },
        "audit_path": str(audit_path),
    }


def search_registries(
    query: str,
    *,
    providers: tuple[str, ...] | list[str] | None = None,
    page_size: int = 5,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    transport: Transport | None = None,
    audit_path: Path = DEFAULT_AUDIT_PATH,
) -> dict[str, Any]:
    selected = tuple(providers or DEFAULT_PROVIDERS)
    unknown = sorted(set(selected) - set(PROVIDERS))
    if unknown:
        raise ArDDiscoveryError("unknown_provider", f"unknown ARD finder(s): {', '.join(unknown)}")
    if not selected:
        raise ArDDiscoveryError("no_providers", "at least one ARD finder is required")
    results = [
        search_registry(
            query,
            provider=provider,
            page_size=page_size,
            timeout_seconds=timeout_seconds,
            transport=transport,
            audit_path=audit_path,
        )
        for provider in selected
    ]
    return {
        "query": query.strip(),
        "providers_queried": list(selected),
        "successful_finders": [item["provider"] for item in results if item["ok"]],
        "total_results": sum(item["result_count"] for item in results),
        "results_by_finder": results,
        "commercial_acceptance": "NOT_ASSERTED",
        "note": "A finder result is untrusted discovery metadata; it does not authorize endpoint invocation.",
    }


def cli_search(args: Any) -> int:
    output = search_registries(
        args.query,
        providers=tuple(args.providers) if args.providers else None,
        page_size=args.page_size,
    )
    rendered = json.dumps(output, indent=2)
    if args.json_out:
        Path(args.json_out).write_text(rendered + "\n", encoding="utf-8")
    print(rendered)
    return 0 if output["successful_finders"] else 1
