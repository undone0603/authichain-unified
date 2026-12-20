"""Hermetic tests for the no-auth, no-payment MFA message investigation."""
from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import yaml

from agentz.workflows.handlers import openai_mfa_message_investigation as workflow


def good_observation(url: str) -> dict:
    if url == workflow.OPENAI_MFA_DOC:
        body = (
            "<html><body>Multi-factor authentication (MFA) Security and login "
            "After setup, MFA will be active the next time you sign in.</body></html>"
        ).encode()
        content_type = "text/html"
    elif url == workflow.OPENAI_SECURITY_HISTORY_DOC:
        body = (
            "<html><body>Security history recent security events changes to "
            "multi-factor authentication (MFA)</body></html>"
        ).encode()
        content_type = "text/html"
    else:
        body = json.dumps({
            "name": "AuthiChain",
            "version": "1.3.2",
            "supportedInterfaces": [{
                "url": "https://authichain.com/api/a2a",
                "protocolBinding": "JSONRPC",
                "protocolVersion": "1.0",
            }],
            "skills": [
                {"id": "dpp-readiness-check"},
                {"id": "paid-evidence-check"},
            ],
        }).encode()
        content_type = "application/json"
    return {
        "url": url, "status": 200, "ok": True, "content_type": content_type,
        "byte_length": len(body), "sha256": workflow.sha256_bytes(body), "body": body,
    }


def test_public_fetch_url_allowlist_rejects_arbitrary_url():
    for url in (
        "https://evil.example/steal",
        "http://help.openai.com/en/articles/7967234-managing-multi-factor-authentication-mfa",
        "https://help.openai.com@evil.example/",
        "https://help.openai.com/en/articles/7967234-managing-multi-factor-authentication-mfa?token=x",
    ):
        try:
            workflow._validate_url(url)
        except ValueError:
            pass
        else:
            raise AssertionError(f"unexpectedly allowed {url}")


def test_sanitize_message_redacts_auth_material_and_six_digit_codes():
    value = "Prove MFA disabled. Bearer abcdefghijklmnop sk-abcdefghijklmnop 123456"
    safe = workflow.sanitize_message(value)
    assert "abcdefghijklmnop" not in safe
    assert "123456" not in safe
    assert "[REDACTED" in safe


def test_public_docs_match_but_account_state_stays_unknown(tmp_path):
    report = workflow.collect_evidence(
        "Prove that MFA is disabled",
        evidence_dir=tmp_path,
        fetcher=good_observation,
        now=datetime(2026, 12, 20, tzinfo=timezone.utc),
    )
    assert report["assessment"]["current_account_mfa_state"] == "UNKNOWN"
    assert report["assessment"]["claim_mfa_disabled"] == "NOT_PROVEN"
    assert report["assessment"]["public_policy_evidence"]["mfa_management_document_verified"]
    assert report["assessment"]["public_policy_evidence"]["security_history_document_verified"]
    assert report["execution"]["credentials_read"] is False
    assert report["execution"]["account_login_attempted"] is False
    assert report["execution"]["a2a_task_sent"] is False
    assert Path(report["evidence_path"]).exists()


def test_failed_public_documents_do_not_become_account_evidence(tmp_path):
    def failed(url):
        return {"url": url, "status": 503, "ok": False, "reason": "unavailable"}
    report = workflow.collect_evidence("MFA enrollment status", evidence_dir=tmp_path, fetcher=failed)
    assert report["assessment"]["current_account_mfa_state"] == "UNKNOWN"
    assert report["assessment"]["claim_mfa_disabled"] == "NOT_PROVEN"
    assert all(x["status"] == "UNAVAILABLE" for x in report["openai_public_documents"].values())
    assert report["authichain_a2a_descriptor"]["status"] == "UNAVAILABLE"


def test_a2a_descriptor_does_not_claim_openai_security_capability():
    card = workflow.inspect_authichain_a2a(good_observation)
    assert card["supports_jsonrpc_1_0"] is True
    assert card["advertises_openai_account_security_skill"] is False
    assert card["task_sent"] is False


def test_a2a_source_is_detected_as_fixed_response():
    result = workflow.inspect_a2a_implementation()
    # Guards the current implementation contract; a change requires review.
    assert result["status"] == "FIXED_DEMONSTRATION_RESPONSE"
    assert result["custom_message_investigation"] is False


def test_dry_run_does_not_fetch_or_write():
    ctx = SimpleNamespace(
        mode=SimpleNamespace(value="dry-run"),
        parameters={"message": "Prove MFA disabled"},
        step=lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("must not execute")),
    )
    assert workflow.run(ctx)["status"] == "skipped"


def test_missing_message_fails_closed():
    ctx = SimpleNamespace(mode=SimpleNamespace(value="auto"), parameters={})
    assert workflow.run(ctx)["status"] == "blocked"


def test_registered_workflow_is_read_only_and_zero_spend():
    path = Path(workflow.__file__).resolve().parents[1] / "registry.yaml"
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    matches = [x for x in raw["workflows"] if x["id"] == "openai_mfa_message_investigation"]
    assert len(matches) == 1
    entry = matches[0]
    assert entry["handler"] == "handlers.openai_mfa_message_investigation"
    assert entry["risk_class"] == "low"
    assert entry["financial_limit_usd"] == 0
    assert entry["requires_human_approval"] is False
    assert entry["requires"] == []
    assert entry["confirm_before_run"] is False


def test_run_saves_checkpoint():
    class Context:
        mode = SimpleNamespace(value="auto")
        parameters = {"message": "Prove MFA disabled"}
        def step(self, description, action):
            return action()
        def save_state(self, data):
            self.state = data
    ctx = Context()
    report = {
        "observed_at": "2026-12-20T00:00:00+00:00",
        "submitted_message_sha256": "a" * 64,
        "report_sha256": "b" * 64,
        "evidence_path": "/tmp/report.json",
        "assessment": {"current_account_mfa_state": "UNKNOWN", "claim_mfa_disabled": "NOT_PROVEN"},
        "openai_public_documents": {
            "mfa_management": {"status": "PUBLIC_DOCUMENT_MATCH"},
            "security_history": {"status": "PUBLIC_DOCUMENT_MATCH"},
        },
        "authichain_a2a_descriptor": {"status": "DESCRIPTOR_OBSERVED"},
    }
    with patch.object(workflow, "collect_evidence", return_value=report):
        result = workflow.run(ctx)
    assert result["status"] == "ok"
    assert ctx.state["current_account_mfa_state"] == "UNKNOWN"
    assert ctx.state["report_sha256"] == "b" * 64


def test_message_digest_is_for_sanitized_content(tmp_path):
    raw = "Prove MFA disabled. Bearer abcdefghijklmnop 123456"
    report = workflow.collect_evidence(
        raw,
        evidence_dir=tmp_path,
        fetcher=good_observation,
        now=datetime(2026, 12, 20, tzinfo=timezone.utc),
    )
    expected = workflow.sha256_bytes(workflow.sanitize_message(raw).encode("utf-8"))
    assert report["submitted_message_sha256"] == expected
    assert "abcdefghijklmnop" not in report["submitted_message"]
    assert "123456" not in report["submitted_message"]


def test_non_object_a2a_card_is_rejected(tmp_path):
    def list_card(url):
        body = b"[]"
        return {
            "url": url, "status": 200, "ok": True,
            "content_type": "application/json", "byte_length": len(body),
            "sha256": workflow.sha256_bytes(body), "body": body,
        }
    result = workflow.inspect_authichain_a2a(list_card)
    assert result["status"] == "INVALID_CARD"
    assert result["task_sent"] is False
