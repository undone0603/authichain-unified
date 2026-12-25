"""Fail-closed policy for agentz.workflows.runner and agentz.core.runner (#2289)."""
from __future__ import annotations

import json
import types
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import pytest

from agentz.core import runner as core_runner
from agentz.core.modes import ExecutionContext, Mode
from agentz.core.risk_firewall import assess_workflow, should_force_confirm
from agentz.workflows import runner as wf_runner
from agentz.scripts import run_all_workflows as bulk_runner
from agentz.workflows.handlers.gsc_setup import run as run_gsc_setup


def _wf(**overrides):
    base = dict(
        id="policy_probe", title="t", priority="low", blocks_revenue=False,
        handler="handlers.policy_probe", type="shell", estimated_minutes=1,
        risk_class="low",
    )
    base.update(overrides)
    return core_runner.Workflow(**base)


@pytest.fixture
def probe(monkeypatch, tmp_path):
    """Install a fake handler module and registry; record the mode it ran in."""
    calls: list[Mode] = []
    module = types.ModuleType("agentz.workflows.handlers.policy_probe")
    module.run = lambda ctx: calls.append(ctx.mode) or "ran"
    monkeypatch.setitem(__import__("sys").modules, module.__name__, module)
    registry: dict = {"policy_probe": _wf()}
    monkeypatch.setattr(core_runner, "load_registry", lambda *a, **k: registry)
    monkeypatch.setattr(wf_runner, "AUDIT_LOG_PATH", tmp_path / "runs.jsonl")
    monkeypatch.delenv("AGENTZ_MODE", raising=False)
    monkeypatch.delenv("AGENTZ_PROTOCOL_VETO", raising=False)
    return types.SimpleNamespace(calls=calls, registry=registry, log=tmp_path / "runs.jsonl")


@pytest.mark.parametrize("mode", ["dry-run", "confirm", "auto"])
def test_legacy_runner_fails_closed_before_registry_lookup_or_handler_import(
    probe, monkeypatch, mode
):
    import importlib
    from unittest.mock import Mock

    registry_lookup = Mock(side_effect=AssertionError("registry must not be loaded"))
    handler_import = Mock(side_effect=AssertionError("handler must not be imported"))
    monkeypatch.setattr(wf_runner, "resolve_registry_entry", registry_lookup)
    monkeypatch.setattr(importlib, "import_module", handler_import)

    assert wf_runner.main(["--handler", "policy_probe", "--mode", mode]) == wf_runner.POLICY_REFUSED
    registry_lookup.assert_not_called()
    handler_import.assert_not_called()
    assert probe.calls == []


def test_legacy_runner_fails_closed_when_environment_requests_auto(probe, monkeypatch):
    monkeypatch.setenv("AGENTZ_MODE", "auto")
    assert wf_runner.main(["--handler", "policy_probe"]) == wf_runner.POLICY_REFUSED
    assert probe.calls == []


def test_bulk_runner_fails_closed_without_discovering_or_importing_handlers(
    tmp_path, monkeypatch
):
    import importlib.util
    from unittest.mock import Mock

    monkeypatch.chdir(tmp_path)
    source_import = Mock(side_effect=AssertionError("handler source must not be imported"))
    monkeypatch.setattr(importlib.util, "spec_from_file_location", source_import)

    assert bulk_runner.run_all_workflows() == bulk_runner.POLICY_REFUSED
    source_import.assert_not_called()
    assert not (tmp_path / "workflow_execution_summary.log").exists()


@pytest.mark.parametrize("mode", ["auto", "confirm"])
def test_unregistered_handler_refused_outside_dry_run(probe, mode):
    probe.registry.clear()
    assert wf_runner.main(["--handler", "policy_probe", "--mode", mode]) == wf_runner.POLICY_REFUSED
    assert probe.calls == []


def test_unregistered_handler_is_also_refused_in_dry_run(probe):
    probe.registry.clear()
    assert wf_runner.main(["--handler", "policy_probe", "--mode", "dry-run"]) == wf_runner.POLICY_REFUSED
    assert probe.calls == []


def test_invalid_handler_name_rejected(probe):
    assert wf_runner.main(["--handler", "../os", "--mode", "dry-run"]) == 1


@pytest.mark.parametrize(
    "overrides",
    [{"risk_class": "high"}, {"requires_human_approval": True}, {"confirm_before_run": True}],
)
def test_escalation_to_confirm_without_tty_is_refused(probe, monkeypatch, overrides):
    probe.registry["policy_probe"] = _wf(**overrides)
    monkeypatch.setattr("sys.stdin", types.SimpleNamespace(isatty=lambda: False))
    assert wf_runner.main(["--handler", "policy_probe", "--mode", "auto"]) == wf_runner.POLICY_REFUSED
    assert probe.calls == []


def _spend(log, wf_id, amount):
    log.write_text(json.dumps({
        "workflow_id": wf_id, "status": "ok", "cost_usd": amount,
        "started_at": datetime.now(timezone.utc).isoformat(),
    }) + "\n")


def test_registry_budget_enforced_not_placeholder(probe):
    probe.registry["policy_probe"] = _wf(financial_limit_usd=1.0)
    _spend(probe.log, "policy_probe", 1.0)
    assert wf_runner.main(["--handler", "policy_probe", "--mode", "auto"]) == wf_runner.POLICY_REFUSED
    assert probe.calls == []


def test_protocol_veto_blocks(probe, monkeypatch):
    probe.registry.clear()
    probe.registry["protocol_schema_validate"] = _wf(
        id="protocol_schema_validate", risk_class="critical")
    monkeypatch.setenv("AGENTZ_PROTOCOL_VETO", "1")
    assert wf_runner.main(["--handler", "policy_probe", "--mode", "auto"]) == wf_runner.POLICY_REFUSED
    assert probe.calls == []


def test_most_restrictive_entry_wins_when_handler_shared():
    reg = {
        "a": _wf(id="a", risk_class="low"),
        "b": _wf(id="b", risk_class="high"),
    }
    assert wf_runner.resolve_registry_entry("policy_probe", reg).id == "b"


def test_scheduled_callers_are_registered():
    """Every handler a workflow runs live through the legacy runner must resolve."""
    for handler in ("ghost_traffic_engine", "authichain_compliance_audit", "repo_audit_integrate"):
        assert wf_runner.resolve_registry_entry(handler) is not None, handler


@pytest.mark.parametrize("isolate_legacy_gate, expected_reason", [
    (False, "workflow exceeds initial containment admission scope"),
    (True, "capability broker"),
])
def test_core_execute_blocks_on_exhausted_budget(
    monkeypatch, tmp_path, probe, isolate_legacy_gate, expected_reason,
):
    if isolate_legacy_gate:
        # Bypass only the earlier admission/owner checks in this test process
        # to prove the execution-boundary fence still wins before budget or dispatch.
        monkeypatch.setattr(core_runner, "live_dispatch_denial", lambda *args: None)
        monkeypatch.setattr("agentz.core.delegation.execution_authority_denial", lambda *args: None)
    monkeypatch.setattr(core_runner, "check_all", lambda required: ([], []))
    monkeypatch.setattr(core_runner, "_trigger_notifications", lambda *a: None)
    log = tmp_path / "core.jsonl"
    _spend(log, "policy_probe", 5.0)
    result = core_runner.execute(_wf(financial_limit_usd=5.0), Mode.AUTO, audit_log_path=log)
    assert result.status == "blocked"
    assert expected_reason in result.notes
    assert probe.calls == []


def test_core_execute_dry_run_is_blocked_until_isolated_broker(monkeypatch, tmp_path, probe):
    monkeypatch.setattr(core_runner, "check_all", lambda required: ([], []))
    log = tmp_path / "core.jsonl"
    _spend(log, "policy_probe", 5.0)
    result = core_runner.execute(_wf(financial_limit_usd=5.0), Mode.DRY_RUN, audit_log_path=log)
    assert result.status == "blocked"
    assert "capability broker" in result.notes
    assert probe.calls == []


def _gsc_context(tmp_path: Path, mode: Mode):
    workspace = tmp_path / "workspace"
    workspace.mkdir(exist_ok=True)
    ctx = ExecutionContext(
        mode=mode, workflow_id="gsc_setup_authichain", verbose=False
    )
    return workspace, ctx, tmp_path / "AuthiChain" / "public" / "google7c95eee4dd86e0e9.html"


def test_gsc_setup_dry_run_does_not_create_directories(tmp_path, monkeypatch):
    workspace, ctx, target = _gsc_context(tmp_path, Mode.DRY_RUN)
    monkeypatch.setattr("agentz.workflows.handlers.gsc_setup.os.getcwd", lambda: str(workspace))
    result = run_gsc_setup(ctx)
    assert "dry-run" in result
    assert not target.parent.exists()


def test_gsc_setup_confirm_decline_does_not_create_directories(tmp_path, monkeypatch):
    workspace, ctx, target = _gsc_context(tmp_path, Mode.CONFIRM)
    monkeypatch.setattr("agentz.workflows.handlers.gsc_setup.os.getcwd", lambda: str(workspace))
    with patch("builtins.input", return_value="n"):
        result = run_gsc_setup(ctx)
    assert "not completed" in result
    assert not target.parent.exists()


def test_gsc_setup_auto_refuses_before_creating_any_file(tmp_path, monkeypatch):
    workspace, ctx, target = _gsc_context(tmp_path, Mode.AUTO)
    monkeypatch.setattr("agentz.workflows.handlers.gsc_setup.os.getcwd", lambda: str(workspace))
    with pytest.raises(PermissionError, match="capability broker"):
        run_gsc_setup(ctx)
    assert not target.parent.exists()


def test_unclassified_risk_escalates_to_confirm(probe):
    assessment = assess_workflow(
        wf_id="policy_probe",
        risk_class="unclassified",
        financial_limit_usd=0,
        requires_human_approval=False,
        current_mode="auto",
        audit_log_path=probe.log,
    )
    assert assessment.approved
    assert assessment.escalated_mode == "confirm"
    assert "unclassified" in assessment.reason
    assert should_force_confirm("unclassified", False, "auto")


def test_unclassified_registered_handler_refused_without_tty(probe, monkeypatch):
    probe.registry["policy_probe"] = _wf(risk_class="unknown")
    monkeypatch.setattr("sys.stdin", types.SimpleNamespace(isatty=lambda: False))
    assert wf_runner.main(["--handler", "policy_probe", "--mode", "auto"]) == wf_runner.POLICY_REFUSED
    assert probe.calls == []


@pytest.mark.parametrize("isolate_legacy_gate, expected_reason", [
    (False, "workflow exceeds initial containment admission scope"),
    (True, "capability broker"),
])
def test_core_execute_unknown_risk_blocks_before_context_fetcher(
    monkeypatch, tmp_path, isolate_legacy_gate, expected_reason,
):
    if isolate_legacy_gate:
        monkeypatch.setattr(core_runner, "live_dispatch_denial", lambda *args: None)
        monkeypatch.setattr("agentz.core.delegation.execution_authority_denial", lambda *args: None)
    calls = []
    monkeypatch.setattr(core_runner, "check_all", lambda required: ([], []))
    monkeypatch.setattr("sys.stdin", types.SimpleNamespace(isatty=lambda: False))
    monkeypatch.setattr(
        "subprocess.check_output",
        lambda *args, **kwargs: calls.append((args, kwargs)) or "must not run",
    )
    wf = _wf(risk_class="unknown", context_fetcher="echo must-not-run")
    result = core_runner.execute(wf, Mode.AUTO, audit_log_path=tmp_path / "core.jsonl")
    assert result.status == "blocked"
    assert expected_reason in result.notes
    assert calls == []
