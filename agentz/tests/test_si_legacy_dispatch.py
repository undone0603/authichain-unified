"""Legacy AgentZ execution entry points must not bypass the SI broker."""
from pathlib import Path
from unittest.mock import patch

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
    result = execute(
        workflow, Mode.AUTO, verbose=False,
        audit_log_path=tmp_path / "audit.jsonl",
        task_envelope={"task_id": "owner-signed-envelope-placeholder"},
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
