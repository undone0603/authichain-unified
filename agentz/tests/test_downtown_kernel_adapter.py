from datetime import datetime, timedelta, timezone

import pytest

from agentz.core.si_kernel import AuditRecorder, ExecutionBroker, InMemoryReplayStore, PolicyEvaluator
from agentz.domains.downtown import DowntownWorkspace


def fixture_task():
    now = datetime.now(timezone.utc)
    principal = {"issuer": "https://authichain.com", "subject": "owner", "audience": "agentz"}
    agent = {"issuer": "https://authichain.com", "subject": "agentz", "audience": "agentz"}
    return {
        "schema_version": "1.0.0", "task_id": "downtown-task-0001",
        "objective": "Read cited parcel data", "domain": "downtown",
        "requesting_principal": principal, "executing_agent": agent,
        "issued_at": (now - timedelta(minutes=1)).isoformat(),
        "expires_at": (now + timedelta(minutes=10)).isoformat(),
        "permitted_actions": [{"operation": "downtown.read_dataset",
            "target": "dataset:parcels-2026", "mode": "read"}],
        "spend_limit_usd": 0, "payment_authorized": False,
        "human_approval": {"required": False, "approval_scope": []},
        "delegation": {"redelegation_allowed": False, "chain": [{
            "delegator": principal, "delegate": agent,
            "scope": ["downtown.read_dataset|dataset:parcels-2026|read"],
            "expires_at": (now + timedelta(minutes=5)).isoformat(), "jti": "delegation-downtown-1"}]},
        "replay_guard": {"jti": "downtown-jti-0001", "nonce": "d" * 24, "single_use": True},
        "evidence_requirements": [{"claim": "parcel dataset", "evidence_type": "geospatial_dataset", "minimum_sources": 1}],
        "output_contract": {"format": "json", "required_fields": ["features"]},
    }


def test_downtown_adapter_uses_shared_broker_and_exact_dataset_target(tmp_path):
    task = fixture_task()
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
    task["permitted_actions"] = []
    evaluator = PolicyEvaluator("agentz", principal_trusted=lambda identity: True,
        delegation_active=lambda link: True, approval_valid=lambda ref, envelope: False)
    broker = ExecutionBroker(evaluator, InMemoryReplayStore(), AuditRecorder(tmp_path / "downtown.jsonl"))
    workspace = DowntownWorkspace(broker, task["executing_agent"])
    with pytest.raises(PermissionError):
        workspace.read_dataset(task, "private-parcels", lambda: pytest.fail("must not dispatch"))
