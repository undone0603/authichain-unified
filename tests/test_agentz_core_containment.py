"""Containment admission and shared runner pre-dispatch tests."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from agentz.core import containment, runner
from agentz.core.modes import Mode


def workflow(**changes):
    data = dict(id="fixture", title="Fixture", priority="low",
                blocks_revenue=False, handler="handlers.fixture",
                type="internal", estimated_minutes=1)
    data.update(changes)
    return runner.Workflow(**data)


def policy(**changes):
    data = dict(version=1, halt=False, expires_at=200,
                allowed=[dict(workflow_id="fixture", handler="handlers.fixture")])
    data.update(changes)
    return data


@pytest.mark.parametrize("value", [
    None, {}, policy(halt=True), policy(halt=0), policy(version=True),
    policy(expires_at=100), policy(expires_at=True), policy(allowed=[]),
    policy(allowed=[{"workflow_id": "fixture", "handler": "other"}]),
    policy(allowed=[{"workflow_id": "fixture", "handler": "handlers.fixture"}]*2),
    policy(allowed=[{"workflow_id": "fixture", "handler": "handlers.fixture", "extra": 1}]),
])
def test_policy_denies(value):
    assert containment.evaluate_policy(value, "fixture", "handlers.fixture", now=100)


def test_exact_admission():
    assert containment.evaluate_policy(policy(), "fixture", "handlers.fixture", now=100) is None


@pytest.mark.parametrize("change", [
    {"risk_class": "unknown"}, {"risk_class": "high"},
    {"requires_human_approval": True}, {"confirm_before_run": True},
    {"reputational_impact": "high"}, {"notifications": {"test": "value"}},
    {"context_fetcher": "not-executed"}, {"financial_limit_usd": 1},
    {"financial_limit_usd": float("nan")}, {"financial_limit_usd": False},
])
def test_scope_restrictions(change):
    assert containment.live_dispatch_denial(workflow(**change), "auto", None)


def test_parameters_denied():
    assert containment.live_dispatch_denial(workflow(), "auto", {"x": 1})


def test_missing_policy_blocks_before_credentials_or_import(monkeypatch, tmp_path):
    def missing():
        raise FileNotFoundError()
    monkeypatch.setattr(containment, "_read_operator_policy", missing)
    credentials = Mock(side_effect=AssertionError("must not preflight"))
    importer = Mock(side_effect=AssertionError("must not import"))
    monkeypatch.setattr(runner, "check_all", credentials)
    monkeypatch.setattr(runner.importlib, "import_module", importer)
    result = runner.execute(workflow(), Mode.AUTO, audit_log_path=tmp_path/"audit")
    assert result.status == "blocked"
    credentials.assert_not_called()
    importer.assert_not_called()


def test_recheck_blocks_before_handler_after_import(monkeypatch, tmp_path):
    decisions = iter([None, None, "containment halt"])
    monkeypatch.setattr(runner, "live_dispatch_denial", lambda *args: next(decisions))
    from agentz.core import delegation
    monkeypatch.setattr(delegation, "execution_authority_denial", lambda *args: None)
    from agentz.core import execution_boundary
    monkeypatch.setattr(execution_boundary, "live_execution_boundary_denial", lambda *args: None)
    monkeypatch.setattr(runner, "check_all", lambda _: ([], []))
    handler = Mock(side_effect=AssertionError("must not execute"))
    # Import the firewall before replacing the import helper.
    from agentz.core import risk_firewall
    monkeypatch.setattr(runner.importlib, "import_module", lambda _: SimpleNamespace(run=handler))
    result = runner.execute(workflow(), Mode.AUTO, audit_log_path=tmp_path/"audit")
    assert result.status == "blocked"
    handler.assert_not_called()


def test_dry_run_is_unchanged(monkeypatch):
    def forbidden():
        raise AssertionError("dry-run does not read live policy")
    monkeypatch.setattr(containment, "_read_operator_policy", forbidden)
    assert containment.live_dispatch_denial(workflow(), "dry-run", None) is None


def mfa_workflow(**changes):
    data = dict(
        id="openai_mfa_message_investigation",
        handler="handlers.openai_mfa_message_investigation",
        risk_class="low",
        reputational_impact="low",
        financial_limit_usd=0,
        requires_human_approval=False,
        confirm_before_run=False,
        context_fetcher=None,
        notifications={},
    )
    data.update(changes)
    return workflow(**data)


def mfa_policy(*, digest=containment.OPENAI_MFA_MESSAGE_SCHEMA_SHA256):
    row = {
        "workflow_id": "openai_mfa_message_investigation",
        "handler": "handlers.openai_mfa_message_investigation",
        "parameter_schema_sha256": digest,
    }
    return policy(expires_at=2_000_000_000, allowed=[row])


def test_exact_parameterized_workflow_requires_matching_operator_schema(monkeypatch):
    monkeypatch.setattr(containment, "_read_operator_policy", mfa_policy)
    result = containment.live_dispatch_denial(
        mfa_workflow(), "auto", {"message": "Prove MFA disabled"}
    )
    assert result is None


def test_parameterized_workflow_denied_without_schema_hash(monkeypatch):
    monkeypatch.setattr(containment, "_read_operator_policy", lambda: policy(
        expires_at=2_000_000_000,
        allowed=[{
            "workflow_id": "openai_mfa_message_investigation",
            "handler": "handlers.openai_mfa_message_investigation",
        }],
    ))
    result = containment.live_dispatch_denial(
        mfa_workflow(), "auto", {"message": "Prove MFA disabled"}
    )
    assert result == "workflow parameters not admitted by containment policy"


@pytest.mark.parametrize("parameters", [
    {"message": ""},
    {"message": "x" * 4001},
    {"message": 123},
    {"message": "ok", "extra": "not allowed"},
    ["Prove MFA disabled"],
    "Prove MFA disabled",
])
def test_parameterized_workflow_rejects_values_outside_schema(monkeypatch, parameters):
    monkeypatch.setattr(containment, "_read_operator_policy", mfa_policy)
    assert containment.live_dispatch_denial(
        mfa_workflow(), "auto", parameters
    ) == "workflow parameters exceed admitted schema"


def test_other_workflow_cannot_reuse_mfa_parameter_schema(monkeypatch):
    monkeypatch.setattr(containment, "_read_operator_policy", mfa_policy)
    other = workflow(id="other", handler="handlers.other", risk_class="low",
                     reputational_impact="low", financial_limit_usd=0)
    assert containment.live_dispatch_denial(
        other, "auto", {"message": "Prove MFA disabled"}
    ) == "workflow parameters exceed admitted schema"


def test_operator_schema_digest_mismatch_fails_closed():
    result = containment.evaluate_policy(
        mfa_policy(digest="0" * 64),
        "openai_mfa_message_investigation",
        "handlers.openai_mfa_message_investigation",
        now=1_900_000_000,
        parameter_schema_sha256=containment.OPENAI_MFA_MESSAGE_SCHEMA_SHA256,
    )
    assert result == "workflow parameters not admitted by containment policy"


def test_invalid_parameter_schema_digest_fails_closed():
    invalid = mfa_policy(digest="not-a-hash")
    result = containment.evaluate_policy(
        invalid,
        "openai_mfa_message_investigation",
        "handlers.openai_mfa_message_investigation",
        now=1_900_000_000,
        parameter_schema_sha256=containment.OPENAI_MFA_MESSAGE_SCHEMA_SHA256,
    )
    assert result == "invalid containment parameter schema digest"


def test_duplicate_workflow_entries_still_fail_with_parameter_schema():
    duplicate = mfa_policy()["allowed"] * 2
    result = containment.evaluate_policy(
        policy(expires_at=2_000_000_000, allowed=duplicate),
        "openai_mfa_message_investigation",
        "handlers.openai_mfa_message_investigation",
        now=1_900_000_000,
        parameter_schema_sha256=containment.OPENAI_MFA_MESSAGE_SCHEMA_SHA256,
    )
    assert result == "duplicate containment allowlist entry"


def test_parameterized_runner_still_blocks_before_import_when_policy_missing(monkeypatch, tmp_path):
    monkeypatch.setattr(containment, "_read_operator_policy", lambda: (_ for _ in ()).throw(FileNotFoundError()))
    monkeypatch.setattr(runner, "check_all", Mock(side_effect=AssertionError("must not preflight")))
    importer = Mock(side_effect=AssertionError("must not import"))
    monkeypatch.setattr(runner.importlib, "import_module", importer)
    result = runner.execute(
        mfa_workflow(),
        Mode.AUTO,
        audit_log_path=tmp_path / "audit",
        parameters={"message": "Prove MFA disabled"},
    )
    assert result.status == "blocked"
    assert "policy unavailable" in result.notes
    importer.assert_not_called()
