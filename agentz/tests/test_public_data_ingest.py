from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

from agentz.domains import public_data_ingest as ingest


class FakeResponse:
    def __init__(self, body: bytes, status: int = 200, headers=None):
        self.status = status
        self._body = body
        self._headers = headers or {"Content-Type": "application/json; charset=utf-8"}

    def getheader(self, name):
        return self._headers.get(name)

    def read(self, limit):
        return self._body[:limit]


class FakeConnection:
    response = None
    last = None

    def __init__(self, hostname, ip_address, timeout):
        self.hostname = hostname
        self.ip_address = ip_address
        self.timeout = timeout
        self.request_args = None
        FakeConnection.last = self

    def request(self, method, path, headers):
        self.request_args = (method, path, headers)

    def getresponse(self):
        return FakeConnection.response

    def close(self):
        pass


def test_fetch_json_records_exact_hash_and_pinned_ip(monkeypatch):
    body = b'{"features":[{"attributes":{"GEOID":"26001"}}]}'
    FakeConnection.response = FakeResponse(body)
    monkeypatch.setattr(ingest, "_resolve_public_ip", lambda host: "203.0.113.10")
    monkeypatch.setattr(ingest, "PinnedHTTPSConnection", FakeConnection)

    raw, metadata = ingest.fetch_json(
        "https://data.example.gov/feature?f=json",
        allowed_hosts={"data.example.gov"},
    )

    assert raw == body
    assert metadata["sha256"] == hashlib.sha256(body).hexdigest()
    assert metadata["resolved_ip"] == "203.0.113.10"
    assert metadata["tls_hostname"] == "data.example.gov"
    assert FakeConnection.last.request_args[0] == "GET"
    assert FakeConnection.last.request_args[1] == "/feature?f=json"


@pytest.mark.parametrize(
    "url",
    [
        "http://data.example.gov/a",
        "https://user:pass@data.example.gov/a",
        "https://data.example.gov:8443/a",
        "https://not-allowed.example/a",
        "https://127.0.0.1/a",
    ],
)
def test_fetch_json_rejects_unapproved_or_unsafe_urls_before_connect(url, monkeypatch):
    monkeypatch.setattr(ingest, "PinnedHTTPSConnection", FakeConnection)
    with pytest.raises(ingest.IngestionError):
        ingest.fetch_json(url, allowed_hosts={"data.example.gov"})


def test_fetch_json_rejects_redirects(monkeypatch):
    FakeConnection.response = FakeResponse(
        b"",
        status=302,
        headers={"Content-Type": "application/json", "Location": "https://elsewhere.example/a"},
    )
    monkeypatch.setattr(ingest, "_resolve_public_ip", lambda host: "203.0.113.10")
    monkeypatch.setattr(ingest, "PinnedHTTPSConnection", FakeConnection)
    with pytest.raises(ingest.IngestionError, match="Redirect rejected"):
        ingest.fetch_json(
            "https://data.example.gov/a",
            allowed_hosts={"data.example.gov"},
        )


def test_ingest_writes_content_addressed_snapshot_and_manifest(tmp_path: Path, monkeypatch):
    body = b'{"features":[{"id":1},{"id":2}]}'
    metadata = {
        "requested_url": "https://data.example.gov/query",
        "final_url": "https://data.example.gov/query",
        "http_status": 200,
        "content_type": "application/json",
        "content_length": len(body),
        "resolved_ip": "203.0.113.10",
        "tls_hostname": "data.example.gov",
        "fetched_at": "2026-12-22T00:00:00+00:00",
        "sha256": hashlib.sha256(body).hexdigest(),
    }
    monkeypatch.setattr(ingest, "fetch_json", lambda *a, **k: (body, metadata))
    spec = {
        "id": "sample",
        "title": "Sample public data",
        "publisher": "Example public publisher",
        "url": "https://data.example.gov/query",
        "allowed_hosts": ["data.example.gov"],
        "license": "Public domain",
        "expected_top_level_key": "features",
    }

    result = ingest.ingest_dataset(spec, output_dir=tmp_path)

    snapshot = tmp_path / "sample" / f"{metadata['sha256']}.json"
    manifest_path = tmp_path / "sample" / "latest.manifest.json"
    assert snapshot.read_bytes() == body
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert result["record_count"] == 2
    assert manifest["retrieval"]["sha256"] == metadata["sha256"]
    assert manifest["snapshot_path"] == str(snapshot)


def test_ingest_rejects_unexpected_payload_shape(tmp_path: Path, monkeypatch):
    body = b'{"error":"bad query"}'
    metadata = {"sha256": hashlib.sha256(body).hexdigest()}
    monkeypatch.setattr(ingest, "fetch_json", lambda *a, **k: (body, metadata))
    spec = {
        "id": "sample",
        "title": "Sample",
        "publisher": "Example",
        "url": "https://data.example.gov/query",
        "allowed_hosts": ["data.example.gov"],
        "license": "Public domain",
        "expected_top_level_key": "features",
    }
    with pytest.raises(ingest.IngestionError, match="Expected top-level key"):
        ingest.ingest_dataset(spec, output_dir=tmp_path)
    assert not (tmp_path / "sample").exists()


def test_public_dataset_ingestor_is_workspace_reader(tmp_path: Path, monkeypatch):
    body = b'{"features":[{"id":"26001"}]}'
    metadata = {
        "requested_url": "https://data.example.gov/query",
        "final_url": "https://data.example.gov/query",
        "http_status": 200,
        "content_type": "application/json",
        "content_length": len(body),
        "resolved_ip": "203.0.113.10",
        "tls_hostname": "data.example.gov",
        "fetched_at": "2026-12-22T00:00:00+00:00",
        "sha256": hashlib.sha256(body).hexdigest(),
    }
    monkeypatch.setattr(ingest, "fetch_json", lambda *a, **k: (body, metadata))
    config = {
        "datasets": [{
            "id": "sample",
            "title": "Sample",
            "publisher": "Example",
            "url": "https://data.example.gov/query",
            "allowed_hosts": ["data.example.gov"],
            "license": "Public domain",
            "expected_top_level_key": "features",
        }]
    }
    config_path = tmp_path / "sources.json"
    config_path.write_text(json.dumps(config), encoding="utf-8")
    adapter = ingest.PublicDatasetIngestor(config_path, tmp_path / "snapshots")

    result = adapter.read_dataset("sample")

    assert result["data"]["features"][0]["id"] == "26001"
    assert result["manifest"]["retrieval"]["sha256"] == metadata["sha256"]
    with pytest.raises(KeyError):
        adapter.read_dataset("not-configured")
