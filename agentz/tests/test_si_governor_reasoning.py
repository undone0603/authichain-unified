import json
from datetime import datetime, timezone
from unittest.mock import patch

from agentz.core.governor import LaunchGovernor
from agentz.core.modes import Mode
from agentz.core.runner import Workflow
from agentz.core.si_reasoner import SIReasoner


def _plan(target="safe-read"):
    evidence = [{
        "evidence_id": "registry-evidence",
        "source": "https://evidence.example.test/registry",
        "captured_at": datetime.now(timezone.utc).isoformat(),
        "sha256": "sha256:" + "d" * 64,
        "evidence_class": "deployed_runtime_observation",
        "evidence_type": "source_record",
    }]
    payload = {
        "schema_version": "1.0.0",
        "objective": "Inspect an approved read-only workflow",
        "assumptions": [],
        "unknowns": [],
        "steps": [{
            "step_id": "step.registry.read.001",
            "description": "Read the approved workflow status",
            "operation": "agentz.workflow.read",
            "target": target,
            "mode": "read",
            "depends_on": [],
            "evidence_requirements": [{
                "claim": "The workflow registry entry is recorded",
                "evidence_type": "source_record",
                "minimum_sources": 1,
                "independent_source_required": False,
            }],
            "evidence_refs": ["registry-evidence"],
            "risk_level": "low",
        }],
        "claims": [{
            "claim_id": "claim.registry.exists",
            "statement": "The workflow is listed.",
            "evidence_refs": ["registry-evidence"],
        }],
    }
    return SIReasoner(lambda _prompt: json.dumps(payload)).plan(
        payload["objective"], evidence=evidence,
    )


def test_governor_actions_come_only_from_reviewed_si_plan_steps(tmp_path):
    workflow = Workflow(
        id="safe-read", title="safe read", priority="low",
        blocks_revenue=False, handler="does_not_exist", type="task",
        estimated_minutes=1, risk_class="low", si_action_class="read_only",
    )
    governor = LaunchGovernor(mode=Mode.DRY_RUN, audit_log_path=tmp_path / "audit.jsonl")
    context = {"_si_reasoning_plan": _plan()}
    with patch("agentz.core.governor.load_registry", return_value={"safe-read": workflow}):
        actions = governor._generate_actions({}, context)
    assert len(actions) == 1
    assert actions[0]["workflow_id"] == "safe-read"
    assert actions[0]["si_step_id"] == "step.registry.read.001"


def test_governor_rejects_unclassified_or_mismatched_plan_steps(tmp_path):
    workflow = Workflow(
        id="safe-read", title="safe read", priority="low",
        blocks_revenue=False, handler="does_not_exist", type="task",
        estimated_minutes=1, risk_class="low", si_action_class="unclassified",
    )
    governor = LaunchGovernor(mode=Mode.DRY_RUN, audit_log_path=tmp_path / "audit.jsonl")
    context = {"_si_reasoning_plan": _plan()}
    with patch("agentz.core.governor.load_registry", return_value={"safe-read": workflow}):
        actions = governor._generate_actions({}, context)
    assert actions == []
    assert "no reviewed si_action_class" in context["_si_plan_rejections"][0]["reason"]
