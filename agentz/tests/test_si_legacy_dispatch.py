"""Legacy AgentZ execution entry points must not bypass the SI broker."""
import json
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import pytest

from agentz.core.modes import Mode
from agentz.core.runner import Workflow, execute


def test_runner_blocks_live_dispatch_before_context_fetcher_or_handler(tmp_path):
    workflow = Workflow(
        id="legacy-test", title="legacy test", priority="high",
        blocks_revenue=False, handler="does_not_exist", type="task",
        estimated_minutes=1, context_fetcher="touch SHOULD_NOT_EXIST",
    )
    with patch("agentz.core.runner.importlib.import_module") as importer:
        result = execute(workflow, Mode.AUTO, verbose=False,
                         audit_log_path=tmp_path / "audit.jsonl")
    assert result.status == "blocked"
    assert "SI broker HOLD" in result.notes
    importer.assert_not_called()
    assert not (tmp_path / "SHOULD_NOT_EXIST").exists()


def test_governor_direct_live_entry_returns_hold_without_cycle_mutation(tmp_path):
    from agentz.core.governor import LaunchGovernor

    governor = LaunchGovernor(mode=Mode.AUTO, audit_log_path=tmp_path / "audit.jsonl")
    with patch.object(governor, "_observe", side_effect=AssertionError("must not observe")):
        cycle = governor.run_cycle(verbose=False)
    assert cycle.veto_exercised is True
    assert cycle.actions_blocked
    assert "SI broker HOLD" in cycle.actions_blocked[0]["reason"]
    assert not (tmp_path / "audit.jsonl").exists()


def test_bulk_runner_no_longer_invokes_handler_modules_directly():
    script = Path(__file__).resolve().parents[1] / "scripts" / "run_all_workflows.py"
    source = script.read_text(encoding="utf-8")
    assert "from agentz.core.runner import execute, load_registry" in source
    assert "module.run(ctx)" not in source
    assert "spec_from_file_location" not in source


def test_execution_context_actions_require_broker_capability():
    from agentz.core.modes import ExecutionContext, Mode
    from agentz.core.si_kernel import _BROKER_EXECUTION_TOKEN

    direct = ExecutionContext(mode=Mode.AUTO, workflow_id="direct")
    with pytest.raises(PermissionError, match="outside an authorized broker dispatch"):
        direct.step("write file", action=lambda: "written")

    brokered = ExecutionContext(
        mode=Mode.AUTO,
        workflow_id="brokered",
        _si_broker_token=_BROKER_EXECUTION_TOKEN,
    )
    assert brokered.step("write file", action=lambda: "written") == "written"


def test_unclassified_workflow_cannot_execute_even_with_an_envelope(tmp_path):
    workflow = Workflow(
        id="unclassified-test", title="unclassified", priority="high",
        blocks_revenue=False, handler="does_not_exist", type="task",
        estimated_minutes=1, si_action_class="unclassified",
    )
    from agentz.core.si_reasoner import SIReasoner

    evidence = [{
        "evidence_id": "test-evidence",
        "source": "https://evidence.example.test/source",
        "captured_at": datetime.now(timezone.utc).isoformat(),
        "sha256": "sha256:" + "a" * 64,
        "evidence_class": "deployed_runtime_observation",
        "evidence_type": "geospatial_dataset",
    }]
    payload = {
        "schema_version": "1.0.0",
        "objective": "Inspect the unclassified test workflow",
        "assumptions": [],
        "unknowns": [],
        "steps": [{
            "step_id": "step.unclassified.001",
            "description": "Inspect the workflow",
            "operation": "agentz.workflow.read",
            "target": "unclassified-test",
            "mode": "read",
            "depends_on": [],
            "evidence_requirements": [{
                "claim": "The workflow is present in the registry",
                "evidence_type": "geospatial_dataset",
                "minimum_sources": 1,
                "independent_source_required": False,
            }],
            "evidence_refs": ["test-evidence"],
            "risk_level": "low",
        }],
        "claims": [{
            "claim_id": "claim.workflow.exists",
            "statement": "The workflow exists.",
            "evidence_refs": ["test-evidence"],
        }],
    }
    plan = SIReasoner(lambda _prompt: json.dumps(payload)).plan(
        payload["objective"], evidence=evidence,
    )
    assert plan.gate_status == "READY_FOR_AUTHICHAIN_APPRAISAL"
    result = execute(
        workflow, Mode.AUTO, verbose=False,
        audit_log_path=tmp_path / "audit.jsonl",
        task_envelope={"task_id": "owner-signed-envelope-placeholder"},
        si_reasoning_plan=plan,
        si_step_id="step.unclassified.001",
    )
    assert result.status == "blocked"
    assert "no reviewed si_action_class" in result.notes


def test_internal_live_runner_and_governor_cores_require_broker_capability(tmp_path):
    workflow = Workflow(
        id="internal-core-test", title="internal core", priority="high",
        blocks_revenue=False, handler="does_not_exist", type="task",
        estimated_minutes=1,
    )
    result = __import__("agentz.core.runner", fromlist=["_execute_core"])._execute_core(
        workflow, Mode.AUTO, verbose=False, audit_log_path=tmp_path / "audit.jsonl",
    )
    assert result.status == "blocked"
    assert "cannot be called directly" in result.notes

    from agentz.core.governor import LaunchGovernor
    governor = LaunchGovernor(mode=Mode.AUTO, audit_log_path=tmp_path / "gov.jsonl")
    with pytest.raises(PermissionError, match="cannot be called directly"):
        governor._run_cycle_core(verbose=False)


def test_live_governor_requires_precomputed_evidence_ready_plan_before_observation(tmp_path):
    from agentz.core.governor import LaunchGovernor

    governor = LaunchGovernor(
        mode=Mode.AUTO,
        audit_log_path=tmp_path / "audit.jsonl",
        si_cycle_envelope={"placeholder": "not a valid authorization"},
    )
    with patch.object(governor, "_observe", side_effect=AssertionError("must not observe")):
        cycle = governor.run_cycle(verbose=False)
    assert cycle.veto_exercised is True
    assert "precomputed SI reasoning plan is required" in cycle.actions_blocked[0]["reason"]
    assert not (tmp_path / "audit.jsonl").exists()


def test_brokered_handler_is_never_retried_under_single_use_authority(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from agentz.core.runner import _execute_core
    from agentz.core.si_kernel import _BROKER_EXECUTION_TOKEN

    calls = []
    def handler(ctx):
        calls.append("called")
        raise RuntimeError("simulated partial side effect")

    workflow = Workflow(
        id="single-use-retry-test", title="single use", priority="low",
        blocks_revenue=False, handler="test_handler", type="task",
        estimated_minutes=1, max_retries=5,
    )
    monkeypatch.setattr("agentz.core.runner.live_dispatch_denial", lambda *a, **k: None)
    monkeypatch.setattr(
        "agentz.core.runner.importlib.import_module",
        lambda _name: SimpleNamespace(run=handler),
    )
    result = _execute_core(
        workflow, Mode.AUTO, verbose=False,
        audit_log_path=tmp_path / "audit.jsonl",
        _si_broker_token=_BROKER_EXECUTION_TOKEN,
    )
    assert result.status == "failed"
    assert calls == ["called"]


def test_brokered_handler_does_not_emit_unbrokered_notifications(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from agentz.core.runner import _execute_core
    from agentz.core.si_kernel import _BROKER_EXECUTION_TOKEN

    notifications = []
    workflow = Workflow(
        id="no-notification-bypass-test", title="no notification", priority="low",
        blocks_revenue=False, handler="test_handler", type="task",
        estimated_minutes=1, notifications={"webhook": "https://example.test/hook"},
    )
    monkeypatch.setattr("agentz.core.runner.live_dispatch_denial", lambda *a, **k: None)
    monkeypatch.setattr(
        "agentz.core.runner.importlib.import_module",
        lambda _name: SimpleNamespace(run=lambda _ctx: "ok"),
    )
    monkeypatch.setattr(
        "agentz.core.runner._trigger_notifications",
        lambda *args, **kwargs: notifications.append((args, kwargs)),
    )
    result = _execute_core(
        workflow, Mode.AUTO, verbose=False,
        audit_log_path=tmp_path / "audit.jsonl",
        _si_broker_token=_BROKER_EXECUTION_TOKEN,
    )
    assert result.status == "ok"
    assert notifications == []


def test_only_reviewed_read_only_workflows_are_live_classified():
    from agentz.core.runner import load_registry

    registry = load_registry()
    expected = {"launch_observe", "launch_bottleneck", "launch_score_prospects"}
    classified = {
        workflow_id
        for workflow_id, workflow in registry.items()
        if workflow.si_action_class != "unclassified"
    }
    assert classified == expected
    for workflow_id in expected:
        workflow = registry[workflow_id]
        assert workflow.si_action_class == "read_only"
        assert workflow.risk_class == "low"
        assert workflow.financial_limit_usd <= 1
        assert workflow.requires_human_approval is False
