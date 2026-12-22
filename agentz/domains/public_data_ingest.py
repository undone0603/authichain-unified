"""Reproducible, read-only ingestion of explicitly allowlisted public JSON APIs.

Security model:
- HTTPS only, exact hostname allowlist, port 443 only.
- Resolve once and pin the TCP connection to a globally routable IP.
- Keep TLS hostname verification against the original hostname.
- Reject redirects; callers must explicitly review and allow a new origin.
- Enforce response byte/time limits and JSON parsing before persistence.
- Persist the exact response bytes by SHA-256 and a separate provenance manifest.

This module is intentionally not a general-purpose crawler.
"""
from __future__ import annotations

import argparse
import hashlib
import http.client
import ipaddress
import json
import os
import socket
import ssl
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit


USER_AGENT = "AuthiChain-PublicData-Ingest/0.1 (+https://authichain.com)"


class IngestionError(RuntimeError):
    pass


class PinnedHTTPSConnection(http.client.HTTPSConnection):
    """HTTPS connection pinned to a prevalidated IP while retaining SNI/TLS host checks."""

    def __init__(self, hostname: str, ip_address: str, timeout: float):
        super().__init__(hostname, port=443, timeout=timeout, context=ssl.create_default_context())
        self._pinned_ip = ip_address

    def connect(self) -> None:
        raw = socket.create_connection((self._pinned_ip, 443), self.timeout)
        try:
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except Exception:
            raw.close()
            raise


def _resolve_public_ip(hostname: str) -> str:
    try:
        records = socket.getaddrinfo(hostname, 443, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise IngestionError(f"DNS resolution failed for {hostname}: {exc}") from exc
    addresses = sorted({record[4][0] for record in records})
    if not addresses:
        raise IngestionError(f"No DNS addresses returned for {hostname}")
    parsed = [ipaddress.ip_address(address) for address in addresses]
    if any(not address.is_global for address in parsed):
        raise IngestionError(f"DNS for {hostname} included a non-public address")
    return addresses[0]


def fetch_json(
    url: str,
    *,
    allowed_hosts: set[str],
    timeout_seconds: float = 20,
    max_bytes: int = 5_000_000,
) -> tuple[bytes, dict[str, Any]]:
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname:
        raise IngestionError("Only absolute HTTPS URLs are accepted")
    if parts.username or parts.password or parts.port not in (None, 443):
        raise IngestionError("URL credentials and non-standard ports are prohibited")
    if parts.fragment:
        raise IngestionError("URL fragments are not sent to the origin")
    hostname = parts.hostname.lower().rstrip(".")
    if hostname not in {host.lower().rstrip(".") for host in allowed_hosts}:
        raise IngestionError(f"Host is not explicitly allowlisted: {hostname}")

    pinned_ip = _resolve_public_ip(hostname)
    path = parts.path or "/"
    if parts.query:
        path += "?" + parts.query
    connection = PinnedHTTPSConnection(hostname, pinned_ip, timeout_seconds)
    try:
        connection.request(
            "GET",
            path,
            headers={
                "Accept": "application/json",
                "User-Agent": USER_AGENT,
                "Accept-Encoding": "identity",
                "Connection": "close",
            },
        )
        response = connection.getresponse()
        if response.status in (301, 302, 303, 307, 308):
            raise IngestionError(
                f"Redirect rejected ({response.status}); review and allow the destination explicitly"
            )
        if response.status != 200:
            raise IngestionError(f"Origin returned HTTP {response.status}")
        content_type = (response.getheader("Content-Type") or "").lower()
        if "json" not in content_type:
            raise IngestionError(f"Expected JSON content type, received {content_type!r}")
        declared_length = response.getheader("Content-Length")
        if declared_length and int(declared_length) > max_bytes:
            raise IngestionError(f"Response declares {declared_length} bytes; cap is {max_bytes}")
        body = response.read(max_bytes + 1)
        if len(body) > max_bytes:
            raise IngestionError(f"Response exceeded {max_bytes}-byte cap")
        try:
            json.loads(body)
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise IngestionError(f"Response is not valid JSON: {exc}") from exc
        metadata = {
            "requested_url": url,
            "final_url": url,
            "http_status": response.status,
            "content_type": content_type,
            "content_length": len(body),
            "resolved_ip": pinned_ip,
            "tls_hostname": hostname,
            "fetched_at": datetime.now(timezone.utc).isoformat(),
            "sha256": hashlib.sha256(body).hexdigest(),
        }
        return body, metadata
    finally:
        connection.close()


def _atomic_write(path: Path, content: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except Exception:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
        raise


def ingest_dataset(
    spec: dict[str, Any],
    *,
    output_dir: Path,
    timeout_seconds: float = 20,
    max_bytes: int = 5_000_000,
) -> dict[str, Any]:
    dataset_id = spec["id"]
    if not dataset_id.replace("_", "").replace("-", "").isalnum():
        raise IngestionError("Dataset id must be a simple alphanumeric slug")
    body, provenance = fetch_json(
        spec["url"],
        allowed_hosts=set(spec["allowed_hosts"]),
        timeout_seconds=timeout_seconds,
        max_bytes=max_bytes,
    )
    parsed = json.loads(body)
    if spec.get("expected_top_level_key") and spec["expected_top_level_key"] not in parsed:
        raise IngestionError(
            f"Expected top-level key {spec['expected_top_level_key']!r} missing from response"
        )
    digest = provenance["sha256"]
    snapshot_path = output_dir / dataset_id / f"{digest}.json"
    _atomic_write(snapshot_path, body)
    manifest = {
        "schema_version": "1.0.0",
        "dataset_id": dataset_id,
        "title": spec["title"],
        "publisher": spec["publisher"],
        "source_url": spec["url"],
        "license": spec["license"],
        "attribution": spec.get("attribution", ""),
        "update_frequency": spec.get("update_frequency", "publisher-defined"),
        "retrieval": provenance,
        "snapshot_path": str(snapshot_path),
        "record_count": len(parsed.get(spec.get("expected_top_level_key", ""), []))
        if isinstance(parsed.get(spec.get("expected_top_level_key", "")), list)
        else None,
        "limitations": spec.get("limitations", []),
    }
    manifest_path = output_dir / dataset_id / "latest.manifest.json"
    _atomic_write(
        manifest_path,
        (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode("utf-8"),
    )
    return manifest



class PublicDatasetIngestor:
    """Adapter used by DiscoveryWorkspace to fetch and persist configured datasets."""

    def __init__(self, config_path: Path, output_dir: Path, discovery_reader=None):
        config = json.loads(config_path.read_text(encoding="utf-8"))
        self.datasets = {item["id"]: item for item in config["datasets"]}
        self.output_dir = output_dir
        self.discovery_reader = discovery_reader

    def fetch_json(self, url: str) -> dict[str, Any]:
        if self.discovery_reader is None:
            raise IngestionError("No separate discovery-card reader was configured")
        return self.discovery_reader.fetch_json(url)

    def mcp_tools_list(self, endpoint: str) -> dict[str, Any]:
        if self.discovery_reader is None:
            raise IngestionError("No separate read-only MCP client was configured")
        return self.discovery_reader.mcp_tools_list(endpoint)

    def read_dataset(self, dataset_id: str) -> dict[str, Any]:
        if dataset_id not in self.datasets:
            raise KeyError(f"Unknown configured public dataset: {dataset_id}")
        manifest = ingest_dataset(self.datasets[dataset_id], output_dir=self.output_dir)
        payload = json.loads(Path(manifest["snapshot_path"]).read_text(encoding="utf-8"))
        return {"manifest": manifest, "data": payload}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", default="config/public_data_sources.json")
    parser.add_argument("--dataset", required=True)
    parser.add_argument("--output", default="data/public_ingest")
    parser.add_argument("--timeout", type=float, default=20)
    parser.add_argument("--max-bytes", type=int, default=5_000_000)
    args = parser.parse_args()

    config = json.loads(Path(args.config).read_text(encoding="utf-8"))
    datasets = {item["id"]: item for item in config["datasets"]}
    if args.dataset not in datasets:
        parser.error(f"unknown dataset {args.dataset!r}; known: {', '.join(sorted(datasets))}")
    manifest = ingest_dataset(
        datasets[args.dataset],
        output_dir=Path(args.output),
        timeout_seconds=args.timeout,
        max_bytes=args.max_bytes,
    )
    print(json.dumps(manifest, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
