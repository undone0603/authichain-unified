from datetime import datetime, timedelta, timezone

import pytest

from agentz.core.si_kernel import AuditRecorder, ExecutionBroker, InMemoryReplayStore, PolicyEvaluator
from agentz.domains.downtown import DowntownWorkspace
from agentz.tests.test_si_kernel import fixture_task


def test_downtown_adapter_uses_shared_broker_and_exact_dataset_target(tmp_path):
    task = fixture_task()
    task["permitted_actions"] = [{
        "operation": "downtown.read_dataset", "target": "dataset:parcels-2026", "mode": "read"
    }]
    task["delegation"]["chain"][0]["scope"] = [
        "downtown.read_dataset|dataset:parcels-2026|read"
    ]
    evaluator = PolicyEvaluator("agentz", principal_trusted=lambda identity: True,
        delegation_active=lambda link: True, approval_valid=lambda ref, envelope: False)
    broker = ExecutionBroker(evaluator, InMemoryReplayStore(), AuditRecorder(tmp_path / "downtown.jsonl"))
    workspace = DowntownWorkspace(broker, task["executing_agent"])
    result, decision, receipt = workspace.read_dataset(
        task, "parcels-2026", lambda: {"source": "county GIS", "features": []},
        evidence=[{"source": "county GIS", "dataset_version": "2026", "digest": "sha256:" + "a" * 64}],
    )
    assert result["source"] == "county GIS"
    assert decision.allowed and receipt.status == "executed"
    assert receipt.target == "dataset:parcels-2026"


def test_downtown_adapter_cannot_read_unpermitted_dataset(tmp_path):
    task = fixture_task()
    evaluator = PolicyEvaluator("agentz", principal_trusted=lambda identity: True,
        delegation_active=lambda link: True, approval_valid=lambda ref, envelope: False)
    broker = ExecutionBroker(evaluator, InMemoryReplayStore(), AuditRecorder(tmp_path / "downtown.jsonl"))
    workspace = DowntownWorkspace(broker, task["executing_agent"])
    with pytest.raises(PermissionError):
        workspace.read_dataset(task, "private-parcels", lambda: pytest.fail("must not dispatch"))
