"""Bounded, reproducible runner for the fixed 25-public-record review.

The runner performs read-only HTTPS GETs to explicitly allowlisted public hosts.
It never logs in, submits forms, sends messages, pays, or changes remote state.
A completed package is not a payment authorization or an independent acceptance.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import ipaddress
import json
import math
import re
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Callable, Mapping

from agentz.integrations.delivery_attestation import (
    verify_and_consume_delivery_attestation,
)

OFFER_ID = "agentz-buyer-review-25-records-75-usd"
OFFER_VERSION = "1"
RECORD_COUNT = 25
MAX_BODY_BYTES = 2 * 1024 * 1024
MAX_TOTAL_BODY_BYTES = RECORD_COUNT * MAX_BODY_BYTES
MAX_REDIRECTS = 3
SENSITIVE_QUERY_NAMES = frozenset({
    "access_token", "api_key", "apikey", "auth", "authorization", "key",
    "password", "secret", "signature", "token",
})
RECORD_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
HTTP_CAPTURE_PROFILE = "http-capture-v1"
X402_LIST_PROFILE = "x402-list-service-detail-v1"
SUPPORTED_PROFILES = frozenset({HTTP_CAPTURE_PROFILE, X402_LIST_PROFILE})


class PublicRecordReviewError(ValueError):
    """Invalid batch, unsafe URL, incomplete package, or failed verification."""


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _json_bytes(value: Any) -> bytes:
    return (json.dumps(
        value, sort_keys=True, indent=2, ensure_ascii=False, allow_nan=False,
    ) + "\n").encode("utf-8")


def _reject_duplicate_pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise PublicRecordReviewError(f"duplicate JSON key: {key}")
        result[key] = value
    return result


def load_manifest(path: str | Path) -> dict[str, Any]:
    """Load and strictly validate one manifest with exactly 25 unique records."""
    try:
        raw = Path(path).read_bytes()
        value = json.loads(
            raw.decode("utf-8"),
            object_pairs_hook=_reject_duplicate_pairs,
            parse_constant=lambda token: (_ for _ in ()).throw(
                PublicRecordReviewError(f"non-finite JSON number: {token}")
            ),
        )
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PublicRecordReviewError("manifest must be readable UTF-8 JSON") from exc
    if (
        not isinstance(value, dict)
        or set(value) not in (
            {"schema_version", "batch_id", "records"},
            {"schema_version", "batch_id", "records", "profile"},
        )
    ):
        raise PublicRecordReviewError(
            "manifest must contain schema_version, batch_id, records, and optional profile"
        )
    profile = value.get("profile", HTTP_CAPTURE_PROFILE)
    if not isinstance(profile, str) or profile not in SUPPORTED_PROFILES:
        raise PublicRecordReviewError("manifest profile is not supported")
    if value["schema_version"] != "1":
        raise PublicRecordReviewError("unsupported manifest schema_version")
    batch_id = value["batch_id"]
    if not isinstance(batch_id, str) or not RECORD_ID.fullmatch(batch_id):
        raise PublicRecordReviewError("batch_id must be a safe identifier")
    records = value["records"]
    if not isinstance(records, list) or len(records) != RECORD_COUNT:
        raise PublicRecordReviewError("manifest must contain exactly 25 records")
    normalized: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in records:
        if not isinstance(item, dict) or set(item) != {"record_id", "label", "url"}:
            raise PublicRecordReviewError(
                "each record must contain exactly record_id, label, and url"
            )
        record_id, label, url = item["record_id"], item["label"], item["url"]
        if not isinstance(record_id, str) or not RECORD_ID.fullmatch(record_id):
            raise PublicRecordReviewError("record_id must be a safe identifier")
        if record_id in seen:
            raise PublicRecordReviewError(f"duplicate record_id: {record_id}")
        seen.add(record_id)
        if not isinstance(label, str) or not label.strip() or len(label) > 160:
            raise PublicRecordReviewError("record label must be non-empty text (max 160)")
        if not isinstance(url, str) or len(url) > 2048:
            raise PublicRecordReviewError("record URL must be text (max 2048)")
        normalized.append({"record_id": record_id, "label": label.strip(), "url": url})
    return {
        "schema_version": "1", "batch_id": batch_id,
        "profile": profile, "records": normalized,
    }


def _normalise_hosts(allowed_hosts: list[str] | tuple[str, ...]) -> frozenset[str]:
    hosts: set[str] = set()
    for value in allowed_hosts:
        if not isinstance(value, str) or not value.strip():
            raise PublicRecordReviewError("each --allow-host value must be a hostname")
        host = value.strip().lower()
        if host.endswith(".") or "/" in host or ":" in host or "@" in host:
            raise PublicRecordReviewError("allowlisted host must be a bare DNS hostname")
        try:
            ascii_host = host.encode("idna").decode("ascii")
        except UnicodeError:
            raise PublicRecordReviewError("allowlisted hostname is invalid") from None
        if not ascii_host or ascii_host != host or "." not in ascii_host:
            raise PublicRecordReviewError("allowlisted host must be a canonical FQDN")
        hosts.add(ascii_host)
    if not hosts:
        raise PublicRecordReviewError("at least one explicit --allow-host is required")
    return frozenset(hosts)


def _assert_public_dns(host: str) -> None:
    """Reject literal/private/reserved addresses and any DNS answer that is not global."""
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None:
        if not literal.is_global:
            raise PublicRecordReviewError("URL host is not a globally routable address")
        return
    try:
        answers = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError:
        raise PublicRecordReviewError("allowlisted host did not resolve") from None
    addresses = {answer[4][0].split("%", 1)[0] for answer in answers}
    if not addresses:
        raise PublicRecordReviewError("allowlisted host returned no addresses")
    try:
        parsed_addresses = [ipaddress.ip_address(address) for address in addresses]
    except ValueError:
        raise PublicRecordReviewError("allowlisted host returned an invalid IP address") from None
    if any(not address.is_global for address in parsed_addresses):
        raise PublicRecordReviewError("allowlisted host resolves to a non-public address")


def validate_public_url(url: str, allowed_hosts: frozenset[str]) -> str:
    """Require HTTPS, default port, exact allowlisted host, and public DNS."""
    try:
        parsed = urllib.parse.urlsplit(url)
        hostname = parsed.hostname
        port = parsed.port
        query_names = {key.lower() for key, _ in urllib.parse.parse_qsl(
            parsed.query, keep_blank_values=True,
        )}
    except ValueError:
        raise PublicRecordReviewError("URL is malformed") from None
    if (
        parsed.scheme.lower() != "https" or not hostname
        or parsed.username is not None or parsed.password is not None
        or parsed.fragment or port not in (None, 443)
    ):
        raise PublicRecordReviewError("URL must be HTTPS without credentials, fragment, or nonstandard port")
    host = hostname.lower()
    if host not in allowed_hosts:
        raise PublicRecordReviewError("URL host is not in the explicit allowlist")
    if query_names & SENSITIVE_QUERY_NAMES:
        raise PublicRecordReviewError("URL query contains a credential-like parameter")
    _assert_public_dns(host)
    return urllib.parse.urlunsplit(("https", host, parsed.path or "/", parsed.query, ""))


class _AllowlistedRedirect(urllib.request.HTTPRedirectHandler):
    def __init__(self, allowed_hosts: frozenset[str]) -> None:
        super().__init__()
        self.allowed_hosts = allowed_hosts
        self.max_redirections = MAX_REDIRECTS
        self.max_repeats = MAX_REDIRECTS

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        validate_public_url(newurl, self.allowed_hosts)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _selected_headers(headers: Any) -> dict[str, str]:
    selected: dict[str, str] = {}
    for name in ("Content-Type", "ETag", "Last-Modified"):
        value = headers.get(name) if headers is not None else None
        if value:
            selected[name.lower().replace("-", "_")] = str(value)[:512]
    return selected


def _fetch_one(
    record: Mapping[str, str],
    allowed_hosts: frozenset[str],
    timeout_seconds: int,
    max_body_bytes: int,
) -> dict[str, Any]:
    requested_url = validate_public_url(record["url"], allowed_hosts)
    handler = _AllowlistedRedirect(allowed_hosts)
    opener = urllib.request.build_opener(handler)
    request = urllib.request.Request(
        requested_url,
        headers={
            "Accept": "text/html,application/json,application/ld+json,text/plain,*/*;q=0.1",
            "User-Agent": "AuthiChain-Public-Record-Review/1.0 (read-only evidence collection)",
        },
        method="GET",
    )
    try:
        response = opener.open(request, timeout=timeout_seconds)
    except urllib.error.HTTPError as exc:
        response = exc
    except PublicRecordReviewError:
        return {
            "status": None, "final_url": requested_url, "headers": {},
            "body": None, "error_code": "unsafe_redirect",
        }
    except (TimeoutError, socket.timeout):
        return {
            "status": None, "final_url": requested_url, "headers": {},
            "body": None, "error_code": "timeout",
        }
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", None)
        code = "timeout" if isinstance(reason, (TimeoutError, socket.timeout)) else "network_error"
        return {
            "status": None, "final_url": requested_url, "headers": {},
            "body": None, "error_code": code,
        }
    except OSError:
        return {
            "status": None, "final_url": requested_url, "headers": {},
            "body": None, "error_code": "network_error",
        }
    try:
        final_url = validate_public_url(response.geturl(), allowed_hosts)
        status = int(response.getcode())
        headers = _selected_headers(response.headers)
        body = response.read(max_body_bytes + 1)
    except PublicRecordReviewError:
        return {
            "status": None, "final_url": requested_url, "headers": {},
            "body": None, "error_code": "unsafe_redirect",
        }
    except (OSError, TimeoutError, socket.timeout):
        return {
            "status": None, "final_url": requested_url, "headers": {},
            "body": None, "error_code": "network_error",
        }
    finally:
        try:
            response.close()
        except Exception:
            pass
    if len(body) > max_body_bytes:
        return {
            "status": status, "final_url": final_url, "headers": headers,
            "body": None, "error_code": "body_too_large",
        }
    return {
        "status": status, "final_url": final_url, "headers": headers,
        "body": body, "error_code": None,
    }


def _exception_message(code: str, status: int | None) -> str:
    messages = {
        "unsafe_redirect": "A redirect left the explicitly allowlisted public HTTPS scope.",
        "timeout": "The public endpoint did not respond within the configured timeout.",
        "network_error": "The public endpoint could not be fetched.",
        "body_too_large": "The response exceeded the configured per-record byte limit.",
        "http_status_error": "The endpoint returned a non-2xx HTTP status.",
        "runner_error": "The record could not be processed by the runner.",
        "schema_validation_error": "The HTTP response did not conform to the selected public API profile; see quality_findings.",
    }
    if code == "http_status_error" and status is not None:
        return f"{messages[code]} HTTP {status}."
    return messages.get(code, "The record could not be verified.")


def _write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(_json_bytes(value))


def _sha256(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _file_inventory(package_dir: Path, *, exclude: set[str]) -> list[dict[str, Any]]:
    inventory: list[dict[str, Any]] = []
    for path in sorted(p for p in package_dir.rglob("*") if p.is_file()):
        relative = path.relative_to(package_dir).as_posix()
        if relative in exclude:
            continue
        raw = path.read_bytes()
        inventory.append({"path": relative, "bytes": len(raw), "sha256": _sha256(raw)})
    return inventory


def _load_strict_json(raw: bytes, label: str) -> Any:
    try:
        return json.loads(
            raw.decode("utf-8"),
            object_pairs_hook=_reject_duplicate_pairs,
            parse_constant=lambda token: (_ for _ in ()).throw(
                PublicRecordReviewError(f"{label} contains non-finite JSON number: {token}")
            ),
        )
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise PublicRecordReviewError(f"{label} is not valid UTF-8 JSON") from None


def _validate_x402_list_service_detail(record_id: str, raw: bytes) -> tuple[dict[str, Any] | None, list[dict[str, str]]]:
    """Check a captured x402 List detail response against its published API profile.

    This validates response shape and internal consistency only. It does not
    establish the truth of operator claims, live paid-route delivery, or safety.
    """
    findings: list[dict[str, str]] = []

    def issue(code: str, path: str, message: str) -> None:
        findings.append({"code": code, "path": path, "message": message})

    try:
        envelope = _load_strict_json(raw, "x402 List service response")
    except PublicRecordReviewError:
        return None, [{
            "code": "invalid_json",
            "path": "$",
            "message": "The HTTP 2xx response was not strict UTF-8 JSON.",
        }]
    if not isinstance(envelope, dict):
        return None, [{
            "code": "invalid_envelope",
            "path": "$",
            "message": "The API response root must be a JSON object.",
        }]

    data = envelope.get("data")
    provenance = envelope.get("provenance")
    if not isinstance(data, dict):
        issue("missing_data_object", "data", "The response envelope must contain a data object.")
        return None, findings

    required_text = ("slug", "name", "description", "base_url", "category")
    for field in required_text:
        value = data.get(field)
        if not isinstance(value, str) or not value.strip():
            issue("invalid_text_field", f"data.{field}", f"{field} must be non-empty text.")

    if data.get("slug") != record_id:
        issue("slug_mismatch", "data.slug", "The returned service slug does not match the requested record ID.")

    source = data.get("source")
    if not isinstance(source, str) or source not in {"submitted", "imported:bazaar", "imported:x402scan"}:
        issue("invalid_listing_source", "data.source", "Listing source is outside the API's documented source enum.")

    status = data.get("status")
    if not isinstance(status, str) or status not in {"online", "degraded", "offline", "unknown"}:
        issue("invalid_service_status", "data.status", "Service status is outside the documented status enum.")

    for field in ("verified", "payment_ready"):
        if not isinstance(data.get(field), bool):
            issue("invalid_boolean_field", f"data.{field}", f"{field} must be a boolean.")
    if isinstance(data.get("verified"), bool) and isinstance(data.get("payment_ready"), bool):
        # Preserve these as distinct directory signals; neither implies the other.
        pass

    endpoint_count = data.get("endpoint_count")
    if (
        isinstance(endpoint_count, bool)
        or not isinstance(endpoint_count, int)
        or endpoint_count < 0
    ):
        issue("invalid_endpoint_count", "data.endpoint_count", "endpoint_count must be a non-negative integer.")

    endpoints = data.get("endpoints")
    active_endpoint_count = 0
    if not isinstance(endpoints, list):
        issue("invalid_endpoints", "data.endpoints", "endpoints must be an array.")
        endpoints = []
    else:
        for index, endpoint in enumerate(endpoints):
            prefix = f"data.endpoints[{index}]"
            if not isinstance(endpoint, dict):
                issue("invalid_endpoint", prefix, "Each endpoint must be an object.")
                continue
            for field in ("method", "path"):
                value = endpoint.get(field)
                if not isinstance(value, str) or not value.strip():
                    issue("invalid_endpoint_field", f"{prefix}.{field}", f"Endpoint {field} must be non-empty text.")
            endpoint_path = endpoint.get("path")
            if isinstance(endpoint_path, str) and (not endpoint_path.startswith("/") or endpoint_path.startswith("//")):
                issue("invalid_endpoint_path", f"{prefix}.path", "Endpoint paths must be origin-relative paths beginning with one slash.")
            is_active = endpoint.get("is_active")
            if not isinstance(is_active, bool):
                issue("invalid_endpoint_active_flag", f"{prefix}.is_active", "Endpoint is_active must be a boolean.")
            elif is_active:
                active_endpoint_count += 1
            for field in ("networks", "network_names", "pricing"):
                if not isinstance(endpoint.get(field), list):
                    issue("invalid_endpoint_array", f"{prefix}.{field}", f"Endpoint {field} must be an array.")
            networks = endpoint.get("networks")
            names = endpoint.get("network_names")
            if isinstance(networks, list) and isinstance(names, list) and len(networks) != len(names):
                issue("endpoint_network_alignment", prefix, "Endpoint networks and network_names arrays must be index-aligned.")
        if isinstance(endpoint_count, int) and not isinstance(endpoint_count, bool) and active_endpoint_count != endpoint_count:
            issue(
                "endpoint_count_mismatch",
                "data.endpoint_count",
                f"endpoint_count is {endpoint_count}, but the payload contains {active_endpoint_count} active endpoints.",
            )

    network_arrays = ("networks", "networks_caip2", "network_names")
    parsed_network_arrays: dict[str, list[Any]] = {}
    for field in network_arrays:
        value = data.get(field)
        if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
            issue("invalid_network_array", f"data.{field}", f"{field} must be an array of strings.")
        else:
            parsed_network_arrays[field] = value
    if len(parsed_network_arrays) == 3:
        lengths = {len(parsed_network_arrays[field]) for field in network_arrays}
        if len(lengths) != 1:
            issue("network_alignment", "data.networks", "networks, networks_caip2, and network_names must be index-aligned.")

    min_price = data.get("min_price_usd")
    if min_price is not None and (
        isinstance(min_price, bool)
        or not isinstance(min_price, (int, float))
        or not math.isfinite(min_price)
        or min_price < 0
    ):
        issue("invalid_min_price", "data.min_price_usd", "min_price_usd must be a finite non-negative number or null.")

    base_url = data.get("base_url")
    if isinstance(base_url, str):
        try:
            parsed_base = urllib.parse.urlsplit(base_url)
            if parsed_base.scheme.lower() != "https" or not parsed_base.hostname or parsed_base.username or parsed_base.password:
                issue("invalid_base_url", "data.base_url", "base_url must be an HTTPS URL without credentials.")
        except ValueError:
            issue("invalid_base_url", "data.base_url", "base_url is malformed.")

    uptime = data.get("uptime")
    uptime_facts: dict[str, Any] | None = None
    if uptime is not None:
        if not isinstance(uptime, dict):
            issue("invalid_uptime", "data.uptime", "uptime must be an object or null.")
        else:
            uptime_facts = {}
            for window in ("24h", "7d", "30d", "90d"):
                value = uptime.get(window)
                if value is not None and (
                    isinstance(value, bool)
                    or not isinstance(value, (int, float))
                    or not math.isfinite(value)
                    or not 0 <= value <= 100
                ):
                    issue("invalid_uptime_value", f"data.uptime.{window}", "Uptime must be between 0 and 100, or null.")
                uptime_facts[window] = value

    if provenance is not None and not isinstance(provenance, dict):
        issue("invalid_provenance", "provenance", "provenance must be an object.")
        provenance = None
    if not isinstance(provenance, dict):
        issue("missing_provenance", "provenance", "The API response must include its source and license provenance.")
        provenance_facts = None
    else:
        if provenance.get("license") != "CC-BY-4.0":
            issue("unexpected_data_license", "provenance.license", "The source response did not declare CC-BY-4.0.")
        if provenance.get("attribution_required") is not True:
            issue("missing_attribution_requirement", "provenance.attribution_required", "The source must explicitly declare attribution as required.")
        if provenance.get("attribution") != "Data: x402-list.com (CC BY 4.0)":
            issue("unexpected_attribution", "provenance.attribution", "The source attribution text is missing or differs from the documented value.")
        if provenance.get("source") != "https://x402-list.com":
            issue("unexpected_provenance_source", "provenance.source", "The provenance source does not match x402-list.com.")
        expected_cite_as = f"https://x402-list.com/services/{record_id}"
        if provenance.get("cite_as") != expected_cite_as:
            issue("unexpected_canonical_citation", "provenance.cite_as", "The canonical citation does not match the requested service page.")
        provenance_facts = {
            "license": provenance.get("license"),
            "attribution_required": provenance.get("attribution_required"),
            "attribution": provenance.get("attribution"),
            "cite_as": provenance.get("cite_as"),
            "source": provenance.get("source"),
        }

    assessment = data.get("assessment")
    if assessment is not None and not isinstance(assessment, dict):
        issue("invalid_assessment", "data.assessment", "assessment must be an object or null.")
    assessment_updated_at = assessment.get("updated_at") if isinstance(assessment, dict) else None
    facts = {
        "slug": data.get("slug") if isinstance(data.get("slug"), str) else None,
        "name": data.get("name") if isinstance(data.get("name"), str) else None,
        "category": data.get("category") if isinstance(data.get("category"), str) else None,
        "source": source if isinstance(source, str) else None,
        "status": status if isinstance(status, str) else None,
        "verified": data.get("verified") if isinstance(data.get("verified"), bool) else None,
        "payment_ready": data.get("payment_ready") if isinstance(data.get("payment_ready"), bool) else None,
        "endpoint_count": endpoint_count if isinstance(endpoint_count, int) and not isinstance(endpoint_count, bool) else None,
        "active_endpoint_count": active_endpoint_count,
        "min_price_usd": min_price if min_price is None or (isinstance(min_price, (int, float)) and not isinstance(min_price, bool) and math.isfinite(min_price)) else None,
        "networks": parsed_network_arrays.get("networks"),
        "networks_caip2": parsed_network_arrays.get("networks_caip2"),
        "network_names": parsed_network_arrays.get("network_names"),
        "uptime": uptime_facts,
        "assessment_present": isinstance(assessment, dict),
        "assessment_updated_at": assessment_updated_at if isinstance(assessment_updated_at, str) else None,
        "provenance": provenance_facts,
    }
    return facts, findings


def _package_url_allowed(url: Any, allowed_hosts: frozenset[str]) -> bool:
    if not isinstance(url, str):
        return False
    try:
        parsed = urllib.parse.urlsplit(url)
        hostname = parsed.hostname
        port = parsed.port
        query_names = {
            key.lower()
            for key, _ in urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
        }
    except ValueError:
        return False
    return (
        parsed.scheme.lower() == "https"
        and hostname is not None
        and hostname.lower() in allowed_hosts
        and parsed.username is None
        and parsed.password is None
        and parsed.fragment == ""
        and port in (None, 443)
        and not (query_names & SENSITIVE_QUERY_NAMES)
    )


def verify_package(package_dir: str | Path) -> dict[str, Any]:
    """Verify hashes, exact 25-row completeness, and cross-file report consistency."""
    root = Path(package_dir)
    if root.is_symlink() or not root.is_dir():
        raise PublicRecordReviewError("evidence package directory does not exist or is a symlink")
    files = [path for path in root.rglob("*") if path.is_file() or path.is_symlink()]
    if any(path.is_symlink() for path in files):
        raise PublicRecordReviewError("evidence package must not contain symlinks")
    sums_path = root / "SHA256SUMS"
    inventory_path = root / "evidence_manifest.json"
    if not sums_path.is_file() or not inventory_path.is_file():
        raise PublicRecordReviewError("package is missing SHA256SUMS or evidence_manifest.json")

    expected: dict[str, str] = {}
    try:
        for line in sums_path.read_text(encoding="utf-8").splitlines():
            digest, separator, relative = line.partition("  ")
            rel = PurePosixPath(relative)
            if (
                not separator
                or not re.fullmatch(r"[a-f0-9]{64}", digest)
                or rel.is_absolute()
                or ".." in rel.parts
                or "\\" in relative
                or not relative
                or rel.as_posix() != relative
                or relative in expected
            ):
                raise PublicRecordReviewError("SHA256SUMS contains a malformed, unsafe, or duplicate path")
            expected[relative] = digest
    except (OSError, UnicodeDecodeError):
        raise PublicRecordReviewError("SHA256SUMS is unreadable") from None

    actual_paths = {
        path.relative_to(root).as_posix()
        for path in root.rglob("*")
        if path.is_file() and path.name != "SHA256SUMS"
    }
    if actual_paths != set(expected):
        raise PublicRecordReviewError("SHA256SUMS does not cover exactly the package files")
    for relative, digest in expected.items():
        target = root / Path(relative)
        if target.is_symlink() or not target.is_file() or _sha256(target.read_bytes()) != digest:
            raise PublicRecordReviewError(f"package digest mismatch: {relative}")

    inventory = _load_strict_json(inventory_path.read_bytes(), "evidence_manifest.json")
    manifest = _load_strict_json((root / "manifest.json").read_bytes(), "manifest.json")
    scope = _load_strict_json((root / "scope.json").read_bytes(), "scope.json")
    report = _load_strict_json((root / "delivery-report.json").read_bytes(), "delivery-report.json")
    exceptions = _load_strict_json((root / "exceptions.json").read_bytes(), "exceptions.json")
    acceptance = _load_strict_json((root / "acceptance-request.json").read_bytes(), "acceptance-request.json")

    if not all(isinstance(value, dict) for value in (inventory, manifest, scope, report, exceptions, acceptance)):
        raise PublicRecordReviewError("package metadata files must contain JSON objects")
    batch_id = manifest.get("batch_id")
    manifest_rows = manifest.get("records")
    profile = manifest.get("profile", HTTP_CAPTURE_PROFILE)
    if (
        set(manifest) != {"schema_version", "batch_id", "profile", "records"}
        or not isinstance(profile, str)
        or profile not in SUPPORTED_PROFILES
        or manifest.get("schema_version") != "1"
        or not isinstance(batch_id, str)
        or not RECORD_ID.fullmatch(batch_id)
        or not isinstance(manifest_rows, list)
        or len(manifest_rows) != RECORD_COUNT
    ):
        raise PublicRecordReviewError("manifest does not prove a supported exact 25-record batch")
    manifest_ids: list[str] = []
    for row in manifest_rows:
        if (
            not isinstance(row, dict)
            or set(row) != {"record_id", "label", "url"}
            or not isinstance(row.get("record_id"), str)
            or not RECORD_ID.fullmatch(row["record_id"])
            or not isinstance(row.get("label"), str)
            or not isinstance(row.get("url"), str)
        ):
            raise PublicRecordReviewError("manifest record schema is invalid")
        manifest_ids.append(row["record_id"])
    if len(set(manifest_ids)) != RECORD_COUNT:
        raise PublicRecordReviewError("manifest record IDs are not unique")

    allowed_hosts_value = scope.get("allowed_hosts")
    if (
        not isinstance(allowed_hosts_value, list)
        or not allowed_hosts_value
        or any(not isinstance(host, str) or not host for host in allowed_hosts_value)
        or len(set(allowed_hosts_value)) != len(allowed_hosts_value)
    ):
        raise PublicRecordReviewError("scope does not contain a unique explicit host allowlist")
    allowed_hosts = _normalise_hosts(allowed_hosts_value)
    if list(allowed_hosts_value) != sorted(allowed_hosts):
        raise PublicRecordReviewError("scope allowlist is not canonical and sorted")

    report_rows = report.get("records")
    if (
        scope.get("profile") != profile
        or report.get("schema_version") != "1"
        or report.get("offer_id") != OFFER_ID
        or report.get("offer_version") != OFFER_VERSION
        or report.get("batch_id") != batch_id
        or report.get("validation_profile") != profile
        or report.get("record_count") != RECORD_COUNT
        or report.get("completed_all_records") is not True
        or not isinstance(report_rows, list)
        or len(report_rows) != RECORD_COUNT
    ):
        raise PublicRecordReviewError("delivery report does not prove a complete 25-record batch")
    if [row.get("record_id") if isinstance(row, dict) else None for row in report_rows] != manifest_ids:
        raise PublicRecordReviewError("delivery report record order or IDs do not match the manifest")

    response_errors: list[dict[str, Any]] = []
    successful = 0
    quality_issue_count = 0
    expected_package_paths = {
        "manifest.json", "scope.json", "delivery-report.json", "records.jsonl",
        "exceptions.json", "acceptance-request.json", "README.md",
    }
    for ordinal, row in enumerate(report_rows, start=1):
        source = manifest_rows[ordinal - 1]
        if not isinstance(row, dict) or row.get("ordinal") != ordinal:
            raise PublicRecordReviewError("delivery report ordinals are missing or out of order")
        observed = row.get("observed_at")
        try:
            observed_at = datetime.fromisoformat(observed.replace("Z", "+00:00")) if isinstance(observed, str) else None
        except ValueError:
            observed_at = None
        if observed_at is None or observed_at.tzinfo is None or observed_at.utcoffset() is None:
            raise PublicRecordReviewError("record observation timestamp must be valid ISO-8601 with a timezone")
        if (
            row.get("label") != source["label"]
            or row.get("requested_url") != source["url"]
            or not _package_url_allowed(row.get("requested_url"), allowed_hosts)
            or not _package_url_allowed(row.get("final_url"), allowed_hosts)
        ):
            raise PublicRecordReviewError(
                f"record URL or label does not match manifest/allowlist: {source['record_id']}"
            )
        code = row.get("exception_code")
        status = row.get("http_status")
        body_path = row.get("response_path")
        body_digest = row.get("response_sha256")
        body_bytes = row.get("response_bytes")
        if body_path is not None:
            rel = PurePosixPath(body_path) if isinstance(body_path, str) else None
            if (
                rel is None or rel.is_absolute() or ".." in rel.parts
                or "\\" in body_path or rel.as_posix() != body_path
                or body_path != f"responses/{row['record_id']}.body"
            ):
                raise PublicRecordReviewError("delivery report contains an unsafe response path")
            expected_package_paths.add(body_path)
            body_file = root / Path(body_path)
            if (
                body_file.is_symlink() or not body_file.is_file()
                or not isinstance(body_bytes, int) or isinstance(body_bytes, bool)
                or body_file.stat().st_size != body_bytes
                or not isinstance(body_digest, str)
                or _sha256(body_file.read_bytes()) != body_digest
            ):
                raise PublicRecordReviewError(f"record response bytes do not match report: {row['record_id']}")
            response_body = body_file.read_bytes()
        else:
            response_body = None
        if body_path is None and (body_digest is not None or body_bytes is not None):
            raise PublicRecordReviewError("record response byte metadata is incomplete")
        expected_facts = None
        expected_findings: list[dict[str, str]] = []
        if (
            profile == X402_LIST_PROFILE
            and response_body is not None
            and isinstance(status, int)
            and not isinstance(status, bool)
            and 200 <= status < 300
        ):
            expected_facts, expected_findings = _validate_x402_list_service_detail(
                row["record_id"], response_body,
            )
        if row.get("source_facts") != expected_facts or row.get("quality_findings") != expected_findings:
            raise PublicRecordReviewError("record profile findings do not reproduce from exact response bytes")
        quality_issue_count += len(expected_findings)
        if expected_findings and code != "schema_validation_error":
            raise PublicRecordReviewError("schema validation findings were not raised as an exception")
        if code == "schema_validation_error" and not expected_findings:
            raise PublicRecordReviewError("schema validation exception has no reproducible findings")

        if code is None and isinstance(status, int) and not isinstance(status, bool) and 200 <= status < 300:
            if row.get("outcome") != "http_2xx":
                raise PublicRecordReviewError("successful HTTP response has an incorrect outcome")
            if body_path is None or body_bytes is None or body_digest is None:
                raise PublicRecordReviewError("successful HTTP response is missing exact captured bytes")
            if not isinstance(row.get("response_headers"), dict):
                raise PublicRecordReviewError("successful HTTP response headers must be an object")
            successful += 1
        else:
            if row.get("outcome") != "exception" or not isinstance(code, str) or not code:
                raise PublicRecordReviewError("failed record is missing an explicit exception")
            response_errors.append({
                "ordinal": ordinal,
                "record_id": row["record_id"],
                "requested_url": row.get("requested_url"),
                "code": code,
                "http_status": status,
                "message": _exception_message(code, status),
            })

    if report.get("success_count") != successful or report.get("exception_count") != len(response_errors):
        raise PublicRecordReviewError("delivery report success/exception counts are inconsistent")
    if report.get("quality_issue_count") != quality_issue_count:
        raise PublicRecordReviewError("delivery report quality issue count is inconsistent")
    expected_attribution = (
        {
            "license": "CC-BY-4.0",
            "attribution_required": True,
            "attribution": "Data: x402-list.com (CC BY 4.0)",
            "api_specification": "https://x402-list.com/api/v1/openapi.json",
        }
        if profile == X402_LIST_PROFILE else None
    )
    if report.get("source_attribution") != expected_attribution:
        raise PublicRecordReviewError("delivery report source attribution is inconsistent with the selected profile")
    if report.get("exceptions") != response_errors:
        raise PublicRecordReviewError("delivery report exception details do not match record outcomes")
    if exceptions.get("schema_version") != "1" or exceptions.get("batch_id") != batch_id:
        raise PublicRecordReviewError("exception report batch metadata is inconsistent")
    if (
        exceptions.get("record_count") != RECORD_COUNT
        or exceptions.get("exception_count") != len(response_errors)
        or exceptions.get("exceptions") != response_errors
        or exceptions.get("all_exceptions_reported") is not True
    ):
        raise PublicRecordReviewError("exception report does not enumerate every failed record")

    scope_bytes = (root / "scope.json").read_bytes()
    report_bytes = (root / "delivery-report.json").read_bytes()
    if (
        scope.get("batch_id") != batch_id
        or scope.get("record_count") != RECORD_COUNT
        or scope.get("profile") != profile
    ):
        raise PublicRecordReviewError("scope metadata does not match the batch")
    if (
        acceptance.get("batch_id") != batch_id
        or acceptance.get("offer_id") != OFFER_ID
        or acceptance.get("offer_version") != OFFER_VERSION
        or acceptance.get("scope_sha256") != _sha256(scope_bytes)
        or acceptance.get("artifact_path") != "delivery-report.json"
        or acceptance.get("artifact_sha256") != _sha256(report_bytes)
        or acceptance.get("payment_authorized") is not False
        or acceptance.get("independent_evaluator_required") is not True
        or acceptance.get("durable_replay_required") is not True
    ):
        raise PublicRecordReviewError("acceptance request does not bind the exact report and scope")
    commercial = report.get("commercial_state")
    if (
        not isinstance(commercial, dict)
        or commercial.get("payment_authorized") is not False
        or commercial.get("checkout_enabled") is not False
        or commercial.get("offer_activation_authorized") is not False
    ):
        raise PublicRecordReviewError("commercial gate is not explicitly fail-closed")

    jsonl_path = root / "records.jsonl"
    try:
        jsonl_rows = [
            _load_strict_json(line.encode("utf-8"), "records.jsonl row")
            for line in jsonl_path.read_text(encoding="utf-8").splitlines()
        ]
    except (OSError, UnicodeDecodeError):
        raise PublicRecordReviewError("records.jsonl is unreadable") from None
    if jsonl_rows != report_rows:
        raise PublicRecordReviewError("records.jsonl does not reproduce delivery-report.json")
    readme = (root / "README.md").read_text(encoding="utf-8")
    if profile == X402_LIST_PROFILE and "Data: x402-list.com (CC BY 4.0)" not in readme:
        raise PublicRecordReviewError("README is missing required x402 List CC BY 4.0 attribution")

    actual_inventory = _file_inventory(root, exclude={"evidence_manifest.json", "SHA256SUMS"})
    actual_package_paths = {row["path"] for row in actual_inventory}
    if actual_package_paths != expected_package_paths:
        raise PublicRecordReviewError("evidence package contains missing or unreferenced files")
    if (
        inventory.get("schema_version") != "1"
        or inventory.get("batch_id") != batch_id
        or inventory.get("file_count") != len(actual_inventory)
        or inventory.get("files") != actual_inventory
        or inventory.get("independent_acceptance") != "not_performed"
    ):
        raise PublicRecordReviewError("evidence_manifest.json inventory is inconsistent")

    return {
        "valid": True,
        "batch_id": batch_id,
        "record_count": RECORD_COUNT,
        "success_count": successful,
        "exception_count": len(response_errors),
        "file_count": len(expected),
        "package_class": "hash_verified_public_record_evidence_package",
        "independent_acceptance": "not_performed",
        "payment_authorized": False,
    }

def run_review(
    manifest: dict[str, Any],
    output_dir: str | Path,
    *,
    allowed_hosts: list[str] | tuple[str, ...],
    timeout_seconds: int = 15,
    max_body_bytes: int = MAX_BODY_BYTES,
    concurrency: int = 4,
    fetcher: Callable[..., dict[str, Any]] | None = None,
    observed_at: str | None = None,
) -> dict[str, Any]:
    """Execute and package one bounded, exactly-25-record public read-only run."""
    if (
        not isinstance(manifest, dict)
        or set(manifest) not in (
            {"schema_version", "batch_id", "records"},
            {"schema_version", "batch_id", "records", "profile"},
        )
    ):
        raise PublicRecordReviewError("manifest must contain schema_version, batch_id, records, and optional profile")
    profile = manifest.get("profile", HTTP_CAPTURE_PROFILE)
    if not isinstance(profile, str) or profile not in SUPPORTED_PROFILES:
        raise PublicRecordReviewError("manifest profile is not supported")
    if manifest.get("schema_version") != "1":
        raise PublicRecordReviewError("unsupported manifest schema_version")
    batch_id = manifest.get("batch_id")
    if not isinstance(batch_id, str) or not RECORD_ID.fullmatch(batch_id):
        raise PublicRecordReviewError("batch_id must be a safe identifier")
    rows = manifest.get("records")
    if not isinstance(rows, list) or len(rows) != RECORD_COUNT:
        raise PublicRecordReviewError("runner requires exactly 25 records")
    safe_rows: list[dict[str, str]] = []
    seen_ids: set[str] = set()
    for row in rows:
        if not isinstance(row, dict) or set(row) != {"record_id", "label", "url"}:
            raise PublicRecordReviewError("each record must contain exactly record_id, label, and url")
        record_id, label, url = row["record_id"], row["label"], row["url"]
        if not isinstance(record_id, str) or not RECORD_ID.fullmatch(record_id):
            raise PublicRecordReviewError("record_id must be a safe identifier")
        if record_id in seen_ids:
            raise PublicRecordReviewError(f"duplicate record_id: {record_id}")
        seen_ids.add(record_id)
        if not isinstance(label, str) or not label.strip() or len(label) > 160:
            raise PublicRecordReviewError("record label must be non-empty text (max 160)")
        if not isinstance(url, str) or len(url) > 2048:
            raise PublicRecordReviewError("record URL must be text (max 2048)")
        safe_rows.append({"record_id": record_id, "label": label.strip(), "url": url})
    manifest = {
        "schema_version": "1", "batch_id": batch_id,
        "profile": profile, "records": safe_rows,
    }
    if (
        isinstance(timeout_seconds, bool) or not isinstance(timeout_seconds, int)
        or not 1 <= timeout_seconds <= 60
        or isinstance(max_body_bytes, bool) or not isinstance(max_body_bytes, int)
        or not 1024 <= max_body_bytes <= MAX_BODY_BYTES
    ):
        raise PublicRecordReviewError("timeout or per-record response limit is outside policy")
    if isinstance(concurrency, bool) or not isinstance(concurrency, int) or not 1 <= concurrency <= 5:
        raise PublicRecordReviewError("concurrency must be an integer between 1 and 5")
    hosts = _normalise_hosts(allowed_hosts)
    for row in manifest["records"]:
        validate_public_url(row["url"], hosts)
    if observed_at is None:
        captured_at = _utc_now()
    else:
        if not isinstance(observed_at, str):
            raise PublicRecordReviewError("observed_at must be a timezone-aware ISO-8601 timestamp")
        try:
            parsed_observed_at = datetime.fromisoformat(observed_at.replace("Z", "+00:00"))
        except ValueError:
            raise PublicRecordReviewError("observed_at must be a timezone-aware ISO-8601 timestamp") from None
        if parsed_observed_at.tzinfo is None or parsed_observed_at.utcoffset() is None:
            raise PublicRecordReviewError("observed_at must include a timezone")
        parsed_observed_at = parsed_observed_at.astimezone(timezone.utc)
        if parsed_observed_at > datetime.now(timezone.utc):
            raise PublicRecordReviewError("observed_at cannot be in the future")
        captured_at = parsed_observed_at.isoformat(timespec="seconds").replace("+00:00", "Z")

    out = Path(output_dir)
    archive = out.with_suffix(".zip")
    if out.exists() or archive.exists():
        raise PublicRecordReviewError("output path or archive already exists; refusing to overwrite evidence")
    out.mkdir(parents=True, exist_ok=False)
    fetch = fetcher or _fetch_one
    results: dict[str, dict[str, Any]] = {}

    with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as pool:
        future_to_record = {
            pool.submit(fetch, row, hosts, timeout_seconds, max_body_bytes): row
            for row in manifest["records"]
        }
        for future in concurrent.futures.as_completed(future_to_record):
            source = future_to_record[future]
            try:
                fetched = future.result()
                if not isinstance(fetched, dict):
                    raise TypeError("fetcher returned a non-object")
                fetched = dict(fetched)
                fetched["observed_at"] = captured_at if observed_at is not None else _utc_now()
            except Exception:
                fetched = {
                    "status": None, "final_url": source["url"], "headers": {},
                    "body": None, "error_code": "runner_error",
                }
            results[source["record_id"]] = fetched

    package_records: list[dict[str, Any]] = []
    exceptions: list[dict[str, Any]] = []
    response_total = 0
    for ordinal, source in enumerate(manifest["records"], start=1):
        fetched = results[source["record_id"]]
        status = fetched.get("status")
        body = fetched.get("body")
        error_code = fetched.get("error_code")
        if body is not None and not isinstance(body, bytes):
            body = None
            error_code = "runner_error"
        if body is None and error_code is None:
            error_code = "runner_error"
        if body is not None and len(body) > max_body_bytes:
            body = None
            error_code = "body_too_large"
        if body is not None:
            response_total += len(body)
            if response_total > MAX_TOTAL_BODY_BYTES:
                body = None
                error_code = "body_too_large"
                response_total -= len(fetched.get("body", b""))
        if not error_code and (not isinstance(status, int) or not 200 <= status < 300):
            error_code = "http_status_error"
        source_facts = None
        quality_findings: list[dict[str, str]] = []
        if (
            profile == X402_LIST_PROFILE
            and body is not None
            and error_code is None
            and isinstance(status, int)
            and 200 <= status < 300
        ):
            source_facts, quality_findings = _validate_x402_list_service_detail(
                source["record_id"], body,
            )
            if quality_findings:
                error_code = "schema_validation_error"
        body_path = None
        body_digest = None
        body_bytes = None
        if body is not None:
            body_path = f"responses/{source['record_id']}.body"
            body_digest = _sha256(body)
            body_bytes = len(body)
            (out / body_path).parent.mkdir(parents=True, exist_ok=True)
            (out / body_path).write_bytes(body)
        outcome = "http_2xx" if error_code is None else "exception"
        item = {
            "ordinal": ordinal,
            "record_id": source["record_id"],
            "label": source["label"],
            "requested_url": source["url"],
            "final_url": fetched.get("final_url", source["url"]),
            "observed_at": fetched.get("observed_at", captured_at),
            "outcome": outcome,
            "http_status": status,
            "response_headers": fetched.get("headers") if isinstance(fetched.get("headers"), dict) else {},
            "response_bytes": body_bytes,
            "response_path": body_path,
            "response_sha256": body_digest,
            "exception_code": error_code,
            "source_facts": source_facts,
            "quality_findings": quality_findings,
        }
        package_records.append(item)
        if error_code:
            exceptions.append({
                "ordinal": ordinal,
                "record_id": source["record_id"],
                "requested_url": source["url"],
                "code": error_code,
                "http_status": status,
                "message": _exception_message(error_code, status),
            })

    scope = {
        "offer_id": OFFER_ID,
        "offer_version": OFFER_VERSION,
        "batch_id": manifest["batch_id"],
        "record_count": RECORD_COUNT,
        "profile": profile,
        "allowed_hosts": sorted(hosts),
        "method": "read-only HTTPS GET",
        "per_record_timeout_seconds": timeout_seconds,
        "per_record_response_limit_bytes": max_body_bytes,
        "concurrency_limit": concurrency,
        "inclusions": [
            "Exactly 25 public records supplied in the manifest.",
            "Requested and final URLs, selected response headers, HTTP status, observed time, and exact response-byte digests.",
            "A per-record exception report for non-2xx responses and fetch/validation failures.",
        ],
        "exclusions": [
            "No authentication, account access, private URLs, form submissions, API mutations, messages, purchases, or payments.",
            "No claim that a source statement is true merely because its HTTP response was captured.",
            "No independent signer, recipient authority, delivery, acceptance, or payment attestation is created by this runner.",
            "Profile validation checks documented response structure and provenance; it does not certify the truth of listed service claims or perform a live paid x402 probe.",
        ],
    }
    scope_bytes = _json_bytes(scope)
    report = {
        "schema_version": "1",
        "offer_id": OFFER_ID,
        "offer_version": OFFER_VERSION,
        "batch_id": manifest["batch_id"],
        "observed_at": captured_at,
        "validation_profile": profile,
        "source_attribution": (
            {
                "license": "CC-BY-4.0",
                "attribution_required": True,
                "attribution": "Data: x402-list.com (CC BY 4.0)",
                "api_specification": "https://x402-list.com/api/v1/openapi.json",
            }
            if profile == X402_LIST_PROFILE else None
        ),
        "record_count": RECORD_COUNT,
        "success_count": sum(row["outcome"] == "http_2xx" for row in package_records),
        "quality_issue_count": sum(len(row["quality_findings"]) for row in package_records),
        "exception_count": len(exceptions),
        "completed_all_records": len(package_records) == RECORD_COUNT,
        "delivery_report_artifact": "delivery-report.json",
        "records": package_records,
        "exceptions": exceptions,
        "commercial_state": {
            "buyer_commitment": "not_established_by_runner",
            "recipient_acceptance": "not_provided",
            "independent_verification": "not_performed",
            "payment_authorized": False,
            "checkout_enabled": False,
            "offer_activation_authorized": False,
        },
    }
    report_bytes = _json_bytes(report)
    _write_json(out / "manifest.json", manifest)
    (out / "scope.json").write_bytes(scope_bytes)
    (out / "delivery-report.json").write_bytes(report_bytes)
    (out / "records.jsonl").write_text(
        "".join(json.dumps(row, sort_keys=True, ensure_ascii=False, allow_nan=False) + "\n"
                for row in package_records),
        encoding="utf-8",
    )
    _write_json(out / "exceptions.json", {
        "schema_version": "1",
        "batch_id": manifest["batch_id"],
        "record_count": RECORD_COUNT,
        "exception_count": len(exceptions),
        "exceptions": exceptions,
        "all_exceptions_reported": len(exceptions) == sum(
            row["outcome"] == "exception" for row in package_records
        ),
    })
    _write_json(out / "acceptance-request.json", {
        "schema_version": "1",
        "offer_id": OFFER_ID,
        "offer_version": OFFER_VERSION,
        "batch_id": manifest["batch_id"],
        "scope_sha256": _sha256(scope_bytes),
        "artifact_path": "delivery-report.json",
        "artifact_sha256": _sha256(report_bytes),
        "recipient_acceptance_required": True,
        "independent_evaluator_required": True,
        "trust_pin_source": "out-of-band, separately authenticated; never this package",
        "receipt_profile": "docs/agentz/independent-delivery-attestation-v1.md",
        "durable_replay_required": True,
        "payment_authorized": False,
        "instructions": [
            "Confirm recipient identity and authority independently.",
            "Deliver the exact delivery-report.json bytes to the intended recipient.",
            "Obtain a distinct recipient acceptance artifact; do not infer acceptance from delivery or silence.",
            "An independent evaluator must consent, inspect the exact report and acceptance evidence, and sign a receipt using its own key.",
            "Verify the signed receipt against out-of-band trust pins and consume it through the restricted primary-database replay RPC.",
        ],
    })
    (out / "README.md").write_text(
        "# Public-record review evidence package\n\n"
        f"Batch: {manifest['batch_id']}\n\n"
        "This package records one bounded, read-only run against exactly 25 "
        "manifest-supplied public HTTPS records. delivery-report.json is the "
        "exact report artifact to be delivered and attested; the complete package "
        "contains its source response bytes, exception report, scope, and hashes.\n\n"
        "## Reproduce\n\n"
        "From the repository root, run python -m agentz.integrations.public_record_review "
        "verify-package --package-dir PATH. To execute a new batch, supply a new "
        "25-record manifest and explicitly allowlist every DNS hostname with "
        "--allow-host. The runner refuses overwrites and non-public destinations.\n\n"
        + (
            "## Data attribution\n\n"
            "Data: x402-list.com (CC BY 4.0). Reuse requires attribution. The "
            "per-record canonical citation URL is preserved in "
            "delivery-report.json under each record's source_facts.provenance.cite_as. "
            "API specification: https://x402-list.com/api/v1/openapi.json.\n\n"
            if profile == X402_LIST_PROFILE else ""
        )
        + "## Acceptance boundary\n\n"
        "HTTP capture is not independent appraisal or buyer acceptance. See "
        "acceptance-request.json and the independent delivery-attestation profile. "
        "No evaluator key is included, no receipt is fabricated, and payment remains disabled.\n",
        encoding="utf-8",
    )
    inventory = _file_inventory(out, exclude={"evidence_manifest.json", "SHA256SUMS"})
    _write_json(out / "evidence_manifest.json", {
        "schema_version": "1",
        "batch_id": manifest["batch_id"],
        "observed_at": captured_at,
        "file_count": len(inventory),
        "files": inventory,
        "integrity": "SHA-256 inventory over every listed file",
        "independent_acceptance": "not_performed",
    })
    all_files = _file_inventory(out, exclude={"SHA256SUMS"})
    (out / "SHA256SUMS").write_text(
        "".join(f"{row['sha256']}  {row['path']}\n" for row in all_files),
        encoding="utf-8",
    )
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in sorted(p for p in out.rglob("*") if p.is_file()):
            relative = path.relative_to(out).as_posix()
            info = zipfile.ZipInfo(relative, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            zf.writestr(info, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    verification = verify_package(out)
    return {
        "batch_id": manifest["batch_id"],
        "package_dir": str(out),
        "archive_path": str(archive),
        "archive_sha256": _sha256(archive.read_bytes()),
        "record_count": RECORD_COUNT,
        "success_count": report["success_count"],
        "exception_count": len(exceptions),
        "package_verification": verification,
        "payment_authorized": False,
    }


def verify_package_delivery(
    package_dir: str | Path,
    *,
    acceptance_evidence_path: str | Path,
    receipt_path: str | Path,
    trusted_signers: Mapping[str, Mapping[str, str]],
    expected_delivery_id: str,
    expected_recipient_id: str,
    replay_rpc: Callable[[str, dict[str, Any]], Any],
    now=None,
) -> dict[str, Any]:
    """Verify package integrity, then verify and durably consume an external receipt.

    The supplied trust pins must come from an independently authenticated channel.
    replay_rpc must call the restricted primary-database consume_delivery_attestation
    RPC; no local-memory or file-based replay fallback is permitted.
    """
    root = Path(package_dir)
    package_check = verify_package(root)
    try:
        scope = (root / "scope.json").read_bytes()
        artifact = (root / "delivery-report.json").read_bytes()
        acceptance = Path(acceptance_evidence_path).read_bytes()
        receipt = Path(receipt_path).read_bytes()
    except OSError:
        raise PublicRecordReviewError("receipt, acceptance evidence, or package bytes are unavailable") from None
    result = verify_and_consume_delivery_attestation(
        receipt,
        artifact=artifact,
        acceptance_evidence=acceptance,
        scope=scope,
        trusted_signers=trusted_signers,
        expected_delivery_id=expected_delivery_id,
        expected_recipient_id=expected_recipient_id,
        replay_rpc=replay_rpc,
        now=now,
    )
    return {
        "package": package_check,
        "receipt": result,
        "payment_authorized": False,
        "offer_activation_authorized": False,
    }


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Bounded 25-public-record review runner")
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run", help="fetch and package exactly 25 public records")
    run.add_argument("--manifest", required=True)
    run.add_argument("--output-dir", required=True)
    run.add_argument("--allow-host", action="append", required=True)
    run.add_argument("--timeout-seconds", type=int, default=15)
    run.add_argument("--max-body-bytes", type=int, default=MAX_BODY_BYTES)
    run.add_argument("--concurrency", type=int, default=4)
    verify = sub.add_parser("verify-package", help="verify every evidence-package digest")
    verify.add_argument("--package-dir", required=True)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    try:
        if args.command == "verify-package":
            result = verify_package(args.package_dir)
        else:
            manifest = load_manifest(args.manifest)
            result = run_review(
                manifest,
                args.output_dir,
                allowed_hosts=args.allow_host,
                timeout_seconds=args.timeout_seconds,
                max_body_bytes=args.max_body_bytes,
                concurrency=args.concurrency,
            )
    except PublicRecordReviewError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        return 2
    print(json.dumps({"ok": True, **result}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
