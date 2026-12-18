"""Tests for the read-only 25-record runner and reproducible evidence package."""
import base64
import hashlib
import json
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from agentz.integrations import public_record_review as review
from agentz.integrations.delivery_attestation import (
    DeliveryAttestationReplayError, OFFER_ID,
)


@pytest.fixture(autouse=True)
def disable_fixture_dns_lookups(request, monkeypatch):
    # Synthetic .example fixtures must never depend on runner DNS/network access.
    # Keep the dedicated private-resolution policy test on the real validation code.
    if request.node.name != "test_public_dns_policy_rejects_private_resolution":
        monkeypatch.setattr(review, "_assert_public_dns", lambda _host: None)


def make_manifest(count=25):
    return {
        "schema_version": "1",
        "batch_id": "test-batch-001",
        "records": [
            {
                "record_id": f"record-{i:02d}",
                "label": f"Public listing {i:02d}",
                "url": f"https://records.example/listing/{i:02d}",
            }
            for i in range(count)
        ],
    }


def write_manifest(path, value):
    path.write_text(json.dumps(value), encoding="utf-8")
    return path


def rebuild_package_hashes(root):
    inventory = review._file_inventory(root, exclude={"evidence_manifest.json", "SHA256SUMS"})
    review._write_json(root / "evidence_manifest.json", {
        "schema_version": "1",
        "batch_id": "test-batch-001",
        "observed_at": "2026-12-14T18:00:00Z",
        "file_count": len(inventory),
        "files": inventory,
        "integrity": "SHA-256 inventory over every listed file",
        "independent_acceptance": "not_performed",
    })
    all_files = review._file_inventory(root, exclude={"SHA256SUMS"})
    (root / "SHA256SUMS").write_text(
        "".join(f"{row['sha256']}  {row['path']}\n" for row in all_files),
        encoding="utf-8",
    )


def x402_detail_body(slug, overrides=None, provenance_overrides=None):
    data = {
        "slug": slug,
        "name": "Example Service",
        "description": "A public x402 service detail fixture.",
        "base_url": "https://service.example",
        "category": "Data",
        "source": "submitted",
        "status": "online",
        "verified": False,
        "payment_ready": True,
        "endpoint_count": 1,
        "min_price_usd": 0.001,
        "networks": ["BSE"],
        "networks_caip2": ["eip155:8453"],
        "network_names": ["Base"],
        "uptime": {"24h": 99.0, "7d": 99.1, "30d": 99.2, "90d": 99.3},
        "endpoints": [{
            "id": "endpoint-001",
            "method": "GET",
            "path": "/v1/query",
            "is_active": True,
            "networks": ["BSE"],
            "network_names": ["Base"],
            "pricing": [],
        }],
        "assessment": None,
    }
    if overrides:
        data.update(overrides)
    provenance = {
        "license": "CC-BY-4.0",
        "attribution_required": True,
        "attribution": "Data: x402-list.com (CC BY 4.0)",
        "cite_as": f"https://x402-list.com/services/{slug}",
        "source": "https://x402-list.com",
    }
    if provenance_overrides:
        provenance.update(provenance_overrides)
    return json.dumps({"data": data, "provenance": provenance}).encode("utf-8")


def fake_fetcher(record, _hosts, _timeout, _limit):
    ordinal = int(record["record_id"].rsplit("-", 1)[1])
    if ordinal in (3, 17):
        return {
            "status": 404,
            "final_url": record["url"],
            "headers": {"content_type": "text/html"},
            "body": b"not found",
            "error_code": None,
        }
    return {
        "status": 200,
        "final_url": record["url"],
        "headers": {"content_type": "application/json"},
        "body": json.dumps({"id": record["record_id"], "ok": True}).encode(),
        "error_code": None,
    }


def test_manifest_requires_exactly_25_unique_records(tmp_path):
    valid_path = write_manifest(tmp_path / "valid.json", make_manifest())
    assert len(review.load_manifest(valid_path)["records"]) == 25

    too_few = write_manifest(tmp_path / "short.json", make_manifest(24))
    with pytest.raises(review.PublicRecordReviewError, match="exactly 25"):
        review.load_manifest(too_few)

    duplicate = make_manifest()
    duplicate["records"][1]["record_id"] = duplicate["records"][0]["record_id"]
    duplicate_path = write_manifest(tmp_path / "duplicate.json", duplicate)
    with pytest.raises(review.PublicRecordReviewError, match="duplicate record_id"):
        review.load_manifest(duplicate_path)


def test_manifest_rejects_duplicate_json_keys(tmp_path):
    path = tmp_path / "duplicate-keys.json"
    path.write_text(
        '{"schema_version":"1","schema_version":"1","batch_id":"batch-1","records":[]}',
        encoding="utf-8",
    )
    with pytest.raises(review.PublicRecordReviewError, match="duplicate JSON key"):
        review.load_manifest(path)


def test_url_policy_rejects_cleartext_credentials_fragments_and_unlisted_hosts(monkeypatch):
    monkeypatch.setattr(review, "_assert_public_dns", lambda _host: None)
    allowed = frozenset({"records.example"})
    assert review.validate_public_url(
        "https://records.example/path", allowed,
    ) == "https://records.example/path"
    for url in (
        "http://records.example/path",
        "https://user:pass@records.example/path",
        "https://records.example/path#frag",
        "https://other.example/path",
        "https://records.example/path?token=secret",
        "https://records.example:8443/path",
    ):
        with pytest.raises(review.PublicRecordReviewError):
            review.validate_public_url(url, allowed)


def test_public_dns_policy_rejects_private_resolution(monkeypatch):
    monkeypatch.setattr(
        review.socket, "getaddrinfo",
        lambda *_args, **_kwargs: [(None, None, None, None, ("10.0.0.5", 443))],
    )
    with pytest.raises(review.PublicRecordReviewError, match="non-public"):
        review._assert_public_dns("records.example")


def test_redirect_handler_rejects_unlisted_host(monkeypatch):
    monkeypatch.setattr(review, "_assert_public_dns", lambda _host: None)
    handler = review._AllowlistedRedirect(frozenset({"records.example"}))
    with pytest.raises(review.PublicRecordReviewError, match="explicit allowlist"):
        handler.redirect_request(
            None, None, 302, "Found", {}, "https://elsewhere.example/redirected",
        )


def test_complete_25_record_run_emits_exception_report_and_hash_bound_package(tmp_path):
    manifest = make_manifest()
    out = tmp_path / "sample-package"
    result = review.run_review(
        manifest,
        out,
        allowed_hosts=["records.example"],
        fetcher=fake_fetcher,
        observed_at="2026-12-14T18:00:00Z",
    )

    assert result["record_count"] == 25
    assert result["success_count"] == 23
    assert result["exception_count"] == 2
    assert result["payment_authorized"] is False
    assert result["package_verification"]["valid"] is True

    report = json.loads((out / "delivery-report.json").read_text(encoding="utf-8"))
    exceptions = json.loads((out / "exceptions.json").read_text(encoding="utf-8"))
    assert len(report["records"]) == 25
    assert [item["record_id"] for item in exceptions["exceptions"]] == [
        "record-03", "record-17",
    ]
    assert exceptions["all_exceptions_reported"] is True
    assert report["commercial_state"]["checkout_enabled"] is False
    assert report["commercial_state"]["payment_authorized"] is False

    lines = (out / "records.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(lines) == 25
    first = json.loads(lines[0])
    assert first["response_path"] == "responses/record-00.body"
    assert first["response_sha256"] == hashlib.sha256(
        (out / first["response_path"]).read_bytes()
    ).hexdigest()

    acceptance = json.loads((out / "acceptance-request.json").read_text(encoding="utf-8"))
    assert acceptance["artifact_sha256"] == hashlib.sha256(
        (out / "delivery-report.json").read_bytes()
    ).hexdigest()
    assert acceptance["scope_sha256"] == hashlib.sha256(
        (out / "scope.json").read_bytes()
    ).hexdigest()
    assert acceptance["independent_evaluator_required"] is True
    assert acceptance["payment_authorized"] is False

    assert Path(result["archive_path"]).is_file()
    with zipfile.ZipFile(result["archive_path"]) as archive:
        assert "delivery-report.json" in archive.namelist()
        assert "SHA256SUMS" in archive.namelist()
        assert len([name for name in archive.namelist() if name.endswith(".body")]) == 25


def test_package_integrity_detects_a_tampered_body(tmp_path):
    out = tmp_path / "sample-package"
    review.run_review(
        make_manifest(), out, allowed_hosts=["records.example"],
        fetcher=fake_fetcher, observed_at="2026-12-14T18:00:00Z",
    )
    (out / "responses/record-00.body").write_bytes(b"tampered")
    with pytest.raises(review.PublicRecordReviewError, match="digest mismatch"):
        review.verify_package(out)


def test_runner_refuses_to_overwrite_existing_output(tmp_path):
    out = tmp_path / "package"
    out.mkdir()
    with pytest.raises(review.PublicRecordReviewError, match="refusing to overwrite"):
        review.run_review(
            make_manifest(), out, allowed_hosts=["records.example"],
            fetcher=fake_fetcher,
        )


def test_runner_refuses_unapproved_host_before_creating_package(tmp_path, monkeypatch):
    monkeypatch.setattr(review, "_assert_public_dns", lambda _host: None)
    out = tmp_path / "package"
    with pytest.raises(review.PublicRecordReviewError, match="explicit allowlist"):
        review.run_review(
            make_manifest(), out, allowed_hosts=["other.example"],
            fetcher=fake_fetcher,
        )
    assert not out.exists()


def test_acceptance_bridge_supplies_exact_package_bytes_and_requires_durable_replay(
    tmp_path, monkeypatch,
):
    out = tmp_path / "sample-package"
    review.run_review(
        make_manifest(), out, allowed_hosts=["records.example"],
        fetcher=fake_fetcher, observed_at="2026-12-14T18:00:00Z",
    )
    acceptance = tmp_path / "recipient-acceptance.bin"
    receipt = tmp_path / "external-receipt.json"
    acceptance.write_bytes(b"acceptance artifact bytes")
    receipt.write_bytes(b"externally signed receipt bytes")
    captured = {}

    def fake_consume(raw, **kwargs):
        captured["raw"] = raw
        captured.update(kwargs)
        assert kwargs["replay_rpc"]("consume_delivery_attestation", {"p_delivery_id": "D-1"}) is True
        return {"valid": True, "replay_status": "first_use_durably_consumed"}

    monkeypatch.setattr(review, "verify_and_consume_delivery_attestation", fake_consume)
    result = review.verify_package_delivery(
        out,
        acceptance_evidence_path=acceptance,
        receipt_path=receipt,
        trusted_signers={"https://independent.example": {"key_id": "k1"}},
        expected_delivery_id="D-1",
        expected_recipient_id="recipient-1",
        replay_rpc=lambda _name, _params: True,
    )
    assert captured["artifact"] == (out / "delivery-report.json").read_bytes()
    assert captured["scope"] == (out / "scope.json").read_bytes()
    assert captured["acceptance_evidence"] == b"acceptance artifact bytes"
    assert captured["raw"] == b"externally signed receipt bytes"
    assert result["receipt"]["replay_status"] == "first_use_durably_consumed"
    assert result["payment_authorized"] is False
    assert result["offer_activation_authorized"] is False


def test_real_external_signature_and_durable_replay_bridge_end_to_end(tmp_path):
    out = tmp_path / "sample-package"
    review.run_review(
        make_manifest(), out, allowed_hosts=["records.example"],
        fetcher=lambda record, *_args: {
            "status": 200, "final_url": record["url"], "headers": {},
            "body": record["record_id"].encode(), "error_code": None,
        },
        observed_at="2026-12-14T18:00:00Z",
    )
    acceptance = tmp_path / "recipient-acceptance.bin"
    acceptance.write_bytes(b"recipient independently accepted delivery D-25")
    artifact = (out / "delivery-report.json").read_bytes()
    scope = (out / "scope.json").read_bytes()
    private = Ed25519PrivateKey.from_private_bytes(bytes(range(1, 33)))
    public = private.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw,
    )
    def b64url(raw):
        return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    claim = {
        "version": "1",
        "attestation_id": "attestation-test-001",
        "delivery_id": "delivery-test-001",
        "offer_id": OFFER_ID,
        "offer_version": "1",
        "recipient_id": "buyer:test-recipient",
        "scope_sha256": hashlib.sha256(scope).hexdigest(),
        "artifact_sha256": hashlib.sha256(artifact).hexdigest(),
        "delivered_at": "2026-12-14T18:00:00Z",
        "accepted_at": "2026-12-14T18:15:00Z",
        "acceptance_evidence_sha256": hashlib.sha256(acceptance.read_bytes()).hexdigest(),
        "signer_id": "https://independent-evaluator.example",
        "key_id": "fixture-key-001",
        "expires_at": "2027-01-14T18:15:00Z",
    }
    canonical = lambda value: json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
    ).encode("utf-8")
    envelope = {
        "attestation": claim,
        "signature": {"value": b64url(private.sign(canonical(claim)))},
    }
    receipt = tmp_path / "independent-receipt.json"
    receipt.write_bytes(canonical(envelope))
    pins = {
        claim["signer_id"]: {
            "key_id": claim["key_id"],
            "public_key_b64url": b64url(public),
            "valid_from": "2026-01-01T00:00:00Z",
        }
    }
    consumed = set()
    def replay_rpc(name, params):
        assert name == "consume_delivery_attestation"
        key = (params["p_attestation_id"], params["p_delivery_id"])
        if key in consumed:
            return False
        consumed.add(key)
        return True

    now = datetime(2026, 12, 14, 18, 30, tzinfo=timezone.utc)
    result = review.verify_package_delivery(
        out,
        acceptance_evidence_path=acceptance,
        receipt_path=receipt,
        trusted_signers=pins,
        expected_delivery_id="delivery-test-001",
        expected_recipient_id="buyer:test-recipient",
        replay_rpc=replay_rpc,
        now=now,
    )
    assert result["receipt"]["valid"] is True
    assert result["receipt"]["replay_status"] == "first_use_durably_consumed"
    assert result["receipt"]["payment_authorized"] is False
    assert result["payment_authorized"] is False
    assert result["offer_activation_authorized"] is False

    with pytest.raises(DeliveryAttestationReplayError, match="already consumed"):
        review.verify_package_delivery(
            out,
            acceptance_evidence_path=acceptance,
            receipt_path=receipt,
            trusted_signers=pins,
            expected_delivery_id="delivery-test-001",
            expected_recipient_id="buyer:test-recipient",
            replay_rpc=replay_rpc,
            now=now,
        )


def test_direct_api_rejects_path_traversal_record_id_before_writing(tmp_path, monkeypatch):
    monkeypatch.setattr(review, "_assert_public_dns", lambda _host: None)
    manifest = make_manifest()
    manifest["records"][0]["record_id"] = "../escape"
    out = tmp_path / "package"
    with pytest.raises(review.PublicRecordReviewError, match="safe identifier"):
        review.run_review(
            manifest, out, allowed_hosts=["records.example"], fetcher=fake_fetcher,
        )
    assert not out.exists()


def test_http_adapter_performs_public_get_and_captures_response_bytes(monkeypatch):
    monkeypatch.setattr(review, "_assert_public_dns", lambda _host: None)
    class Response:
        headers = {"Content-Type": "application/json", "ETag": '"fixture-etag"'}
        closed = False
        def geturl(self):
            return "https://records.example/listing/1"
        def getcode(self):
            return 200
        def read(self, limit):
            assert limit == 1025
            return b'{"listing":"public"}'
        def close(self):
            self.closed = True
    response = Response()
    class Opener:
        def open(self, request, timeout):
            assert request.get_method() == "GET"
            assert request.full_url == "https://records.example/listing/1"
            assert request.headers["User-agent"].startswith("AuthiChain-Public-Record-Review/")
            assert timeout == 7
            return response
    monkeypatch.setattr(review.urllib.request, "build_opener", lambda *_args: Opener())
    fetched = review._fetch_one(
        {"record_id": "record-01", "label": "Public record",
         "url": "https://records.example/listing/1"},
        frozenset({"records.example"}), 7, 1024,
    )
    assert fetched["status"] == 200
    assert fetched["body"] == b'{"listing":"public"}'
    assert fetched["headers"]["content_type"] == "application/json"
    assert fetched["error_code"] is None
    assert response.closed is True


def test_http_adapter_flags_oversized_response_without_packaging_truncated_body(monkeypatch):
    monkeypatch.setattr(review, "_assert_public_dns", lambda _host: None)
    class Response:
        headers = {"Content-Type": "text/html"}
        def geturl(self):
            return "https://records.example/large"
        def getcode(self):
            return 200
        def read(self, limit):
            return b"x" * limit
        def close(self):
            pass
    class Opener:
        def open(self, _request, timeout):
            return Response()
    monkeypatch.setattr(review.urllib.request, "build_opener", lambda *_args: Opener())
    fetched = review._fetch_one(
        {"record_id": "record-02", "label": "Large response",
         "url": "https://records.example/large"},
        frozenset({"records.example"}), 7, 1024,
    )
    assert fetched["status"] == 200
    assert fetched["body"] is None
    assert fetched["error_code"] == "body_too_large"


def test_identical_fixture_run_reproduces_identical_archive_bytes(tmp_path):
    manifest = make_manifest()
    first = tmp_path / "first-package"
    second = tmp_path / "second-package"
    kwargs = {
        "allowed_hosts": ["records.example"],
        "fetcher": fake_fetcher,
        "observed_at": "2026-12-14T18:00:00Z",
    }
    one = review.run_review(manifest, first, **kwargs)
    two = review.run_review(manifest, second, **kwargs)
    assert one["archive_sha256"] == two["archive_sha256"]
    assert Path(one["archive_path"]).read_bytes() == Path(two["archive_path"]).read_bytes()


def test_real_x402_list_sample_manifest_is_exactly_25_allowlisted_public_lookups(monkeypatch):
    monkeypatch.setattr(review, "_assert_public_dns", lambda _host: None)
    manifest_path = (
        Path(__file__).resolve().parents[1]
        / "fixtures" / "public-record-review" / "x402-list-25-manifest.json"
    )
    manifest = review.load_manifest(manifest_path)
    assert manifest["batch_id"] == "x402list-public-sample-20261214"
    assert manifest["profile"] == review.X402_LIST_PROFILE
    assert len(manifest["records"]) == 25
    assert len({row["record_id"] for row in manifest["records"]}) == 25
    assert all(
        row["url"].startswith("https://x402-list.com/api/v1/services/")
        for row in manifest["records"]
    )
    for row in manifest["records"]:
        review.validate_public_url(row["url"], frozenset({"x402-list.com"}))


def test_package_verifier_rejects_incomplete_report_even_if_hashes_are_recomputed(tmp_path):
    out = tmp_path / "sample-package"
    review.run_review(
        make_manifest(), out, allowed_hosts=["records.example"],
        fetcher=fake_fetcher, observed_at="2026-12-14T18:00:00Z",
    )
    report = json.loads((out / "delivery-report.json").read_text(encoding="utf-8"))
    report["record_count"] = 24
    (out / "delivery-report.json").write_bytes(review._json_bytes(report))
    rebuild_package_hashes(out)
    with pytest.raises(review.PublicRecordReviewError, match="complete 25-record batch"):
        review.verify_package(out)


def test_package_verifier_rejects_report_url_outside_manifest_allowlist_after_rehash(tmp_path):
    out = tmp_path / "sample-package"
    review.run_review(
        make_manifest(), out, allowed_hosts=["records.example"],
        fetcher=fake_fetcher, observed_at="2026-12-14T18:00:00Z",
    )
    report = json.loads((out / "delivery-report.json").read_text(encoding="utf-8"))
    report["records"][0]["requested_url"] = "https://attacker.example/replace"
    (out / "delivery-report.json").write_bytes(review._json_bytes(report))
    rebuild_package_hashes(out)
    with pytest.raises(review.PublicRecordReviewError, match="URL or label"):
        review.verify_package(out)


def test_package_verifier_rejects_symlinks(tmp_path):
    out = tmp_path / "sample-package"
    review.run_review(
        make_manifest(), out, allowed_hosts=["records.example"],
        fetcher=fake_fetcher, observed_at="2026-12-14T18:00:00Z",
    )
    (out / "linked-body").symlink_to(out / "responses/record-00.body")
    with pytest.raises(review.PublicRecordReviewError, match="symlinks"):
        review.verify_package(out)


def test_package_verifier_requires_captured_bytes_for_every_successful_record(tmp_path):
    out = tmp_path / "sample-package"
    review.run_review(
        make_manifest(), out, allowed_hosts=["records.example"],
        fetcher=fake_fetcher, observed_at="2026-12-14T18:00:00Z",
    )
    report = json.loads((out / "delivery-report.json").read_text(encoding="utf-8"))
    report["records"][0]["response_path"] = None
    report["records"][0]["response_sha256"] = None
    report["records"][0]["response_bytes"] = None
    (out / "delivery-report.json").write_bytes(review._json_bytes(report))
    rebuild_package_hashes(out)
    with pytest.raises(review.PublicRecordReviewError, match="missing exact captured bytes"):
        review.verify_package(out)


@pytest.mark.parametrize("observed_at, message", [
    ("2026-12-14T18:00:00", "must include a timezone"),
    ("not-a-timestamp", "timezone-aware ISO-8601"),
    ("2999-01-01T00:00:00Z", "cannot be in the future"),
])
def test_runner_rejects_invalid_or_future_capture_timestamps(tmp_path, observed_at, message):
    out = tmp_path / "package"
    with pytest.raises(review.PublicRecordReviewError, match=message):
        review.run_review(
            make_manifest(),
            out,
            allowed_hosts=["records.example"],
            fetcher=fake_fetcher,
            observed_at=observed_at,
        )
    assert not out.exists()


def test_package_verifier_rejects_unreferenced_files_even_if_hashes_are_recomputed(tmp_path):
    out = tmp_path / "sample-package"
    review.run_review(
        make_manifest(), out, allowed_hosts=["records.example"],
        fetcher=fake_fetcher, observed_at="2026-12-14T18:00:00Z",
    )
    (out / "unreferenced.body").write_bytes(b"unreferenced evidence")
    rebuild_package_hashes(out)
    with pytest.raises(review.PublicRecordReviewError, match="unreferenced files"):
        review.verify_package(out)


def test_live_capture_uses_per_record_observation_times(tmp_path, monkeypatch):
    base = datetime(2026, 12, 14, 18, 0, tzinfo=timezone.utc)
    counter = {"value": 0}
    def fake_now():
        value = base + timedelta(seconds=counter["value"])
        counter["value"] += 1
        return value.isoformat(timespec="seconds").replace("+00:00", "Z")
    monkeypatch.setattr(review, "_utc_now", fake_now)

    out = tmp_path / "sample-package"
    review.run_review(
        make_manifest(),
        out,
        allowed_hosts=["records.example"],
        fetcher=fake_fetcher,
    )
    report = json.loads((out / "delivery-report.json").read_text(encoding="utf-8"))
    observed = [row["observed_at"] for row in report["records"]]
    assert len(observed) == 25
    assert len(set(observed)) == 25
    assert all(value.endswith("Z") for value in observed)
    assert report["observed_at"] == "2026-12-14T18:00:00Z"


def test_x402_profile_emits_source_facts_and_cc_by_attribution(tmp_path):
    manifest = make_manifest()
    manifest["profile"] = review.X402_LIST_PROFILE
    out = tmp_path / "x402-package"

    def fetcher(record, *_args):
        return {
            "status": 200,
            "final_url": record["url"],
            "headers": {"content_type": "application/json"},
            "body": x402_detail_body(record["record_id"]),
            "error_code": None,
        }

    result = review.run_review(
        manifest, out, allowed_hosts=["records.example"],
        fetcher=fetcher, observed_at="2026-12-14T18:00:00Z",
    )
    report = json.loads((out / "delivery-report.json").read_text(encoding="utf-8"))
    first = report["records"][0]
    assert result["success_count"] == 25
    assert result["exception_count"] == 0
    assert report["quality_issue_count"] == 0
    assert report["validation_profile"] == review.X402_LIST_PROFILE
    assert report["source_attribution"]["license"] == "CC-BY-4.0"
    assert first["source_facts"]["slug"] == "record-00"
    assert first["source_facts"]["verified"] is False
    assert first["source_facts"]["payment_ready"] is True
    assert first["source_facts"]["provenance"]["attribution_required"] is True
    assert first["source_facts"]["provenance"]["cite_as"] == (
        "https://x402-list.com/services/record-00"
    )
    assert first["quality_findings"] == []
    assert "Data: x402-list.com (CC BY 4.0)" in (
        out / "README.md"
    ).read_text(encoding="utf-8")
    assert review.verify_package(out)["valid"] is True


def test_x402_profile_surfaces_slug_mismatch_as_exception_and_reproducible_finding(tmp_path):
    manifest = make_manifest()
    manifest["profile"] = review.X402_LIST_PROFILE
    out = tmp_path / "x402-package"

    def fetcher(record, *_args):
        slug = "wrong-slug" if record["record_id"] == "record-00" else record["record_id"]
        return {
            "status": 200,
            "final_url": record["url"],
            "headers": {"content_type": "application/json"},
            "body": x402_detail_body(slug),
            "error_code": None,
        }

    result = review.run_review(
        manifest, out, allowed_hosts=["records.example"],
        fetcher=fetcher, observed_at="2026-12-14T18:00:00Z",
    )
    report = json.loads((out / "delivery-report.json").read_text(encoding="utf-8"))
    exceptions = json.loads((out / "exceptions.json").read_text(encoding="utf-8"))
    first = report["records"][0]
    assert result["success_count"] == 24
    assert result["exception_count"] == 1
    assert first["exception_code"] == "schema_validation_error"
    assert [finding["code"] for finding in first["quality_findings"]] == [
        "slug_mismatch",
        "unexpected_canonical_citation",
    ]
    assert exceptions["all_exceptions_reported"] is True
    assert review.verify_package(out)["valid"] is True


def test_x402_profile_surfaces_missing_cc_by_attribution(tmp_path):
    manifest = make_manifest()
    manifest["profile"] = review.X402_LIST_PROFILE
    out = tmp_path / "x402-package"

    def fetcher(record, *_args):
        return {
            "status": 200,
            "final_url": record["url"],
            "headers": {"content_type": "application/json"},
            "body": x402_detail_body(
                record["record_id"],
                provenance_overrides={"attribution_required": False},
            ),
            "error_code": None,
        }

    result = review.run_review(
        manifest, out, allowed_hosts=["records.example"],
        fetcher=fetcher, observed_at="2026-12-14T18:00:00Z",
    )
    report = json.loads((out / "delivery-report.json").read_text(encoding="utf-8"))
    assert result["success_count"] == 0
    assert result["exception_count"] == 25
    assert report["quality_issue_count"] == 25
    assert "missing_attribution_requirement" in [
        finding["code"] for finding in report["records"][0]["quality_findings"]
    ]
    assert review.verify_package(out)["valid"] is True
