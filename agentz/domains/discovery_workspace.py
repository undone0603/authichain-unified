"""Governed read-only workspace joining public datasets and agent discovery.

Network operations are injected through PublicReadAdapter. Implementations MUST
enforce HTTPS, exact publisher/host allowlists, DNS/IP egress restrictions,
redirect re-validation, response-size/time limits, and rate limits. This module
never submits A2A tasks or invokes MCP business tools.
"""
from __future__ import annotations

import ipaddress
from typing import Any, Protocol
from urllib.parse import urlsplit

from agentz.core.si_kernel import ExecutionBroker


class PublicReadAdapter(Protocol):
    def fetch_json(self, url: str) -> dict[str, Any]: ...
    def mcp_tools_list(self, endpoint: str) -> dict[str, Any]: ...
    def read_dataset(self, dataset_id: str) -> dict[str, Any]: ...


class DiscoveryWorkspace:
    """Expose discovery and public datasets through the shared SI execution kernel."""

    def __init__(
        self,
        broker: ExecutionBroker,
        actor: dict[str, Any],
        directory: dict[str, Any],
        datasets: dict[str, dict[str, Any]],
        reader: PublicReadAdapter,
        allowed_hosts: set[str],
    ) -> None:
        self.broker = broker
        self.actor = actor
        self.directory = directory
        self.datasets = datasets
        self.reader = reader
        self.allowed_hosts = {h.lower().rstrip(".") for h in allowed_hosts}

    def _check_public_url(self, url: str) -> str:
        parsed = urlsplit(url)
        if parsed.scheme != "https" or not parsed.hostname:
            raise ValueError("Only absolute HTTPS URLs are permitted")
        if parsed.username or parsed.password or parsed.port not in (None, 443):
            raise ValueError("Credentials and non-standard ports are not permitted")
        host = parsed.hostname.lower().rstrip(".")
        if host not in self.allowed_hosts:
            raise ValueError("Host is not in the owner-approved public allowlist")
        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            address = None
        if address is not None and (not address.is_global):
            raise ValueError("Non-public IP destinations are prohibited")
        return url

    def _run(self, envelope: dict[str, Any], operation: str, target: str,
             mode: str, action, evidence: list[dict[str, Any]] | None = None):
        return self.broker.execute(
            envelope, operation=operation, target=target, mode=mode,
            actor=self.actor, action=action, evidence=evidence or [],
        )

    def list_sources(self, envelope: dict[str, Any]):
        return self._run(
            envelope, "discovery.list_sources", "catalog:public-a2a-mcp",
            "read", lambda: self.directory.get("sources", []),
            [{"kind": "catalog_snapshot", "schema_version": self.directory.get("schema_version")}],
        )

    def inspect_a2a_card(self, envelope: dict[str, Any], source_id: str, card_url: str):
        url = self._check_public_url(card_url)
        return self._run(
            envelope, "discovery.fetch_a2a_card", f"source:{source_id}",
            "read", lambda: self.reader.fetch_json(url),
            [{"kind": "publisher_declared_card_url", "url": url}],
        )

    def inspect_mcp_server_card(self, envelope: dict[str, Any], source_id: str, card_url: str):
        url = self._check_public_url(card_url)
        return self._run(
            envelope, "discovery.fetch_mcp_server_card", f"source:{source_id}",
            "read", lambda: self.reader.fetch_json(url),
            [{"kind": "publisher_declared_server_card_url", "url": url}],
        )

    def list_mcp_capabilities(self, envelope: dict[str, Any], source_id: str, endpoint: str):
        url = self._check_public_url(endpoint)
        return self._run(
            envelope, "discovery.mcp_tools_list", f"source:{source_id}",
            "read", lambda: self.reader.mcp_tools_list(url),
            [{"kind": "mcp_read_only_capability_listing", "endpoint": url,
              "business_tools_invoked": False}],
        )

    def list_public_datasets(self, envelope: dict[str, Any]):
        return self._run(
            envelope, "public_data.list_datasets", "catalog:public-datasets",
            "read", lambda: list(self.datasets.values()),
            [{"kind": "public_dataset_catalog_snapshot"}],
        )

    def inspect_public_dataset(self, envelope: dict[str, Any], dataset_id: str):
        if dataset_id not in self.datasets:
            raise KeyError(f"Unknown public dataset: {dataset_id}")
        spec = self.datasets[dataset_id]
        source_url = spec.get("source_url") or spec.get("url")
        if source_url:
            self._check_public_url(source_url)
        return self._run(
            envelope, "public_data.read_dataset", f"dataset:{dataset_id}",
            "read", lambda: self.reader.read_dataset(dataset_id),
            [{"kind": "public_dataset_read", "dataset_id": dataset_id,
              "source_url": source_url, "license": spec.get("license"),
              "provenance": spec.get("provenance")}],
        )

    # Intentionally no submit_a2a_task(), tools/call, payment, or write API.
    # A public capability card is not permission to execute arbitrary tasks.
