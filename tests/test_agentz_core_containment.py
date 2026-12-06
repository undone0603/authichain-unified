"""Containment admission and shared runner pre-dispatch tests."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from agentz.core import containment, runner
from agentz.core.delegation import DelegationDenied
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


def test_live_runner_requires_admission_preflight_before_handler_or_context(monkeypatch, tmp_path):
    calls = []
    class DenyingAuthorizer:
        def preflight(self, workflow):
            calls.append(("preflight", workflow.id))
            raise DelegationDenied("INDEPENDENT_REVOCATION_UNAVAILABLE")
        def __call__(self, request):
            calls.append(("effect", request.effect_id))

    monkeypatch.setattr(runner, "live_dispatch_denial", lambda *args: None)
    monkeypatch.setattr(runner, "check_all", lambda _: ([], []))
    importer = Mock(side_effect=AssertionError("handler must not import"))
    monkeypatch.setattr(runner.importlib, "import_module", importer)
    wf = workflow(context_fetcher="echo must-not-run")
    result = runner.execute(
        wf, Mode.AUTO, audit_log_path=tmp_path / "audit",
        effect_authorizer=DenyingAuthorizer(),
    )
    assert result.status == "blocked"
    assert result.notes == "delegation admission: INDEPENDENT_REVOCATION_UNAVAILABLE"
    assert calls == [("preflight", wf.id)]
    importer.assert_not_called()


def test_bare_effect_callback_is_not_an_admission_authorizer(monkeypatch, tmp_path):
    monkeypatch.setattr(runner, "live_dispatch_denial", lambda *args: None)
    importer = Mock(side_effect=AssertionError("handler must not import"))
    monkeypatch.setattr(runner.importlib, "import_module", importer)
    result = runner.execute(
        workflow(), Mode.AUTO, audit_log_path=tmp_path / "audit",
        effect_authorizer=lambda _request: None,
    )
    assert result.status == "blocked"
    assert "admission preflight unavailable" in result.notes
    importer.assert_not_called()
