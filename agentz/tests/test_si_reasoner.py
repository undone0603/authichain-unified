from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest

from agentz.core.si_kernel import (
    AuditRecorder,
    ExecutionBroker,
    InMemoryReplayStore,
    PolicyEvaluator,
    sha256_digest,
)
from agentz.core.si_reasoner import (
    ReasoningPlanError,
    SIExecutionAdapter,
    SIReasoner,
)


def evidence_record(evidence_id="census-snapshot"):
    return {
        "evidence_id": evidence_id,
        "source": "https://data.example.gov/counties",
        "captured_at": datetime.now(timezone.utc).isoformat(),
        "sha256": "sha256:" + "a" * 64,
        "evidence_class": "deployed_runtime_observation",
        "evidence_type": "geospatial_dataset",
    }


def plan_payload(evidence_id="census-snapshot"):
    return {
        "schema_version": "1.0.0",
        "objective": "Review a public county dataset",
        "assumptions": ["The source is intended for public use."],
        "unknowns": ["Current vintage must be confirmed."],
        "steps": [{
            "step_id": "step.fetch.001",
            "description": "Fetch the approved county dataset",
            "operation": "read_public_data",
            "target": "dataset:counties",
            "mode": "read",
            "depends_on": [],
            "evidence_requirements": [{
                "claim": "County attributes came from the Census service",
                "evidence_type": "geospatial_dataset",
                "minimum_sources": 1,
                "independent_source_required": False,
            }],
            "evidence_refs": [evidence_id],
            "risk_level": "low",
        }],
        "claims": [{
            "claim_id": "claim.county.source",
            "statement": "A county data snapshot is available.",
            "evidence_refs": [evidence_id],
        }],
    }


def make_broker(tmp_path):
    identity = {
        "issuer": "https://authichain.com",
        "subject": "agentz",
        "audience": "agentz",
    }
    evaluator = PolicyEvaluator(
        "agentz",
        principal_trusted=lambda value: True,
        delegation_active=lambda value: True,
        approval_valid=lambda reference, task: False,
    )
    broker = ExecutionBroker(
        evaluator,
        InMemoryReplayStore(),
        AuditRecorder(tmp_path / "audit.jsonl"),
    )
    task = {
        "schema_version": "1.0.0",
        "task_id": "si-reasoner-test-001",
        "objective": "Read approved public dataset",
        "domain": "public_data",
        "requesting_principal": identity,
        "executing_agent": identity,
        "issued_at": (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat(),
        "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat(),
        "permitted_actions": [{
            "operation": "read_public_data",
            "target": "dataset:counties",
            "mode": "read",
        }],
        "spend_limit_usd": 0,
        "payment_authorized": False,
        "human_approval": {"required": False, "approval_scope": []},
        "delegation": {"redelegation_allowed": False, "chain": []},
        "replay_guard": {
            "jti": "reasoner-jti-001",
            "nonce": "n" * 24,
            "single_use": True,
        },
        "evidence_requirements": [{
            "claim": "Dataset response",
            "evidence_type": "geospatial_dataset",
            "minimum_sources": 1,
        }],
        "output_contract": {"format": "json", "required_fields": ["features"]},
    }
    return broker, identity, task


def test_valid_plan_is_ready_for_independent_appraisal():
    payload = plan_payload()
    reasoner = SIReasoner(lambda prompt: json.dumps(payload))
    result = reasoner.plan(
        "Review a public county dataset",
        evidence=[evidence_record()],
    )
    assert result.gate_status == "READY_FOR_AUTHICHAIN_APPRAISAL"
    assert result.authority == "none"
    assert result.plan_digest.startswith("sha256:")


def test_repository_source_snapshot_is_a_distinct_accepted_evidence_class():
    record = evidence_record()
    record["evidence_class"] = "repository_source_state"
    result = SIReasoner(lambda prompt: json.dumps(plan_payload())).plan(
        "Plan a read-only repository inspection",
        evidence=[record],
    )
    assert result.gate_status == "READY_FOR_AUTHICHAIN_APPRAISAL"


def test_planner_cannot_invent_evidence_ids():
    payload = plan_payload("made-up-evidence")
    reasoner = SIReasoner(lambda prompt: json.dumps(payload))
    result = reasoner.plan("Review a public county dataset", evidence=[evidence_record()])
    assert result.gate_status == "HOLD"
    assert "invented or referenced unavailable evidence IDs" in result.gate_reasons[0]
    assert result.steps == ()


def test_unsubstantiated_claim_is_indeterminate_not_verified():
    payload = plan_payload()
    payload["claims"][0]["evidence_refs"] = []
    result = SIReasoner(lambda prompt: json.dumps(payload)).plan(
        "Review a public county dataset",
        evidence=[evidence_record()],
    )
    assert result.gate_status == "INDETERMINATE"
    assert "no source evidence" in result.gate_reasons[0]


def test_planner_failure_returns_hold_without_deterministic_execution():
    def fail(_prompt):
        raise RuntimeError("model unavailable")

    result = SIReasoner(fail).plan("Do something")
    assert result.gate_status == "HOLD"
    assert result.steps == ()
    assert result.authority == "none"


def test_plan_dependency_cycle_is_held():
    payload = plan_payload()
    payload["steps"][0]["depends_on"] = ["step.fetch.001"]
    result = SIReasoner(lambda prompt: json.dumps(payload)).plan(
        "Review a public county dataset",
        evidence=[evidence_record()],
    )
    assert result.gate_status == "HOLD"
    assert "depend on itself" in result.gate_reasons[0]


def test_malformed_evidence_provenance_is_held():
    record = evidence_record()
    record["sha256"] = "not-a-digest"
    result = SIReasoner(lambda prompt: json.dumps(plan_payload())).plan(
        "Review a public county dataset",
        evidence=[record],
    )
    assert result.gate_status == "HOLD"
    assert "invalid SHA-256" in result.gate_reasons[0]


def test_execution_adapter_requires_exact_owner_envelope(tmp_path):
    payload = plan_payload()
    plan = SIReasoner(lambda prompt: json.dumps(payload)).plan(
        "Review a public county dataset",
        evidence=[evidence_record()],
    )
    broker, identity, task = make_broker(tmp_path)
    adapter = SIExecutionAdapter(broker, identity)
    task["permitted_actions"][0]["target"] = "dataset:other"
    called = []
    with pytest.raises(ReasoningPlanError, match="does not authorize"):
        adapter.execute_step(plan, "step.fetch.001", task, lambda: called.append(True))
    assert called == []


def test_execution_adapter_dispatches_only_through_shared_broker(tmp_path):
    payload = plan_payload()
    plan = SIReasoner(lambda prompt: json.dumps(payload)).plan(
        "Review a public county dataset",
        evidence=[evidence_record()],
    )
    broker, identity, task = make_broker(tmp_path)
    adapter = SIExecutionAdapter(broker, identity)

    result, decision, receipt = adapter.execute_step(
        plan,
        "step.fetch.001",
        task,
        lambda: {"features": [{"GEOID": "26001"}]},
        request_payload={"query": "county parcels"},
    )

    assert result["features"][0]["GEOID"] == "26001"
    assert decision.allowed is True
    assert receipt.status == "executed"
    assert receipt.evidence[-1]["plan_digest"] == plan.plan_digest
    assert receipt.evidence[-1]["authority"] == "none"


def test_owner_signed_standing_scope_reuses_low_risk_read_plan(tmp_path):
    plan = SIReasoner(lambda prompt: json.dumps(plan_payload())).plan(
        "Review a public county dataset",
        evidence=[evidence_record()],
    )
    broker, identity, task = make_broker(tmp_path)
    task["metadata"] = {"standing_plan_scope": True}
    task["reasoning_plan_digest"] = "sha256:" + "f" * 64
    task["permitted_actions"] = [{
        "operation": "read_parcels",
        "target": "dataset:parcels:v1",
        "mode": "read",
    }]
    result, decision, receipt = SIExecutionAdapter(broker, identity).execute_step(
        plan, "step.fetch.001", task, lambda: {"features": []}, request_payload={"query": "parcel-index"}
    )
    assert result == {"features": []}
    assert decision.allowed and receipt.status == "executed"


def test_standing_scope_cannot_authorize_high_risk_or_write_plan(tmp_path):
    payload = plan_payload()
    payload["steps"][0]["risk_level"] = "high"
    plan = SIReasoner(lambda prompt: json.dumps(payload)).plan(
        "Review a public county dataset",
        evidence=[evidence_record()],
    )
    broker, identity, task = make_broker(tmp_path)
    task["metadata"] = {"standing_plan_scope": True}
    task["reasoning_plan_digest"] = "sha256:" + "f" * 64
    with pytest.raises(ReasoningPlanError, match="standing read-only scope"):
        SIExecutionAdapter(broker, identity).execute_step(
            plan, "step.fetch.001", task, lambda: pytest.fail("must not run"), request_payload={"query": "parcel-index"}
        )


def test_hold_plan_cannot_execute(tmp_path):
    plan = SIReasoner(lambda prompt: "not json").plan("Review data")
    broker, identity, task = make_broker(tmp_path)
    with pytest.raises(ReasoningPlanError, match="HOLD/INDETERMINATE plans cannot execute"):
        SIExecutionAdapter(broker, identity).execute_step(
            plan, "step.fetch.001", task, lambda: pytest.fail("must not run"), request_payload={"query": "parcel-index"}
        )


def test_execution_adapter_requires_completed_dependencies(tmp_path):
    payload = plan_payload()
    payload["steps"].append({
        "step_id": "step.analyze.002",
        "description": "Analyze fetched dataset",
        "operation": "analyze_public_data",
        "target": "dataset:counties",
        "mode": "analyze",
        "depends_on": ["step.fetch.001"],
        "evidence_requirements": [{
            "claim": "Analysis is derived from the retrieved dataset",
            "evidence_type": "execution_receipt",
            "minimum_sources": 1,
            "independent_source_required": False,
        }],
        "evidence_refs": ["census-snapshot"],
        "risk_level": "low",
    })
    plan = SIReasoner(lambda prompt: json.dumps(payload)).plan(
        "Review a public county dataset",
        evidence=[evidence_record()],
    )
    broker, identity, task = make_broker(tmp_path)
    with pytest.raises(ReasoningPlanError, match="dependencies lack independently verified completion receipts"):
        SIExecutionAdapter(broker, identity).execute_step(
            plan,
            "step.analyze.002",
            task,
            lambda: pytest.fail("dependency gate must stop dispatch"),
            request_payload={"dataset": "counties"},
        )


def test_dependency_executes_only_after_authoritative_receipt_verification(tmp_path):
    payload = plan_payload()
    payload["steps"].append({
        "step_id": "step.analyze.002",
        "description": "Analyze fetched dataset",
        "operation": "analyze_public_data",
        "target": "dataset:counties",
        "mode": "analyze",
        "depends_on": ["step.fetch.001"],
        "evidence_requirements": [{
            "claim": "Analysis derives from fetched data",
            "evidence_type": "execution_receipt",
            "minimum_sources": 1,
            "independent_source_required": False,
        }],
        "evidence_refs": ["census-snapshot"],
        "risk_level": "low",
    })
    plan = SIReasoner(lambda prompt: json.dumps(payload)).plan(
        "Review a public county dataset",
        evidence=[evidence_record()],
    )
    broker, identity, task = make_broker(tmp_path)
    task["permitted_actions"] = [{
        "operation": "analyze_public_data",
        "target": "dataset:counties",
        "mode": "analyze",
    }]
    adapter = SIExecutionAdapter(
        broker,
        identity,
        dependency_verifier=lambda dependency, receipts: (
            dependency == "step.fetch.001"
            and any(item.get("verified_by") == "authichain" for item in receipts)
        ),
    )
    result, decision, receipt = adapter.execute_step(
        plan,
        "step.analyze.002",
        task,
        lambda: {"analysis": "complete"},
        request_payload={"dataset": "counties"},
        completed_step_receipts=[{
            "step_id": "step.fetch.001",
            "verified_by": "authichain",
            "receipt_ref": "receipt:example",
        }],
    )
    assert result == {"analysis": "complete"}
    assert decision.allowed and receipt.status == "executed"


def test_plan_mutation_after_generation_is_detected(tmp_path):
    payload = plan_payload()
    plan = SIReasoner(lambda prompt: json.dumps(payload)).plan(
        "Review a public county dataset",
        evidence=[evidence_record()],
    )
    plan.steps[0]["target"] = "dataset:attacker"
    broker, identity, task = make_broker(tmp_path)
    with pytest.raises(ReasoningPlanError, match="digest mismatch"):
        SIExecutionAdapter(broker, identity).execute_step(
            plan, "step.fetch.001", task, lambda: pytest.fail("must not run")
        )


def test_consequential_step_requires_independent_appraisal(tmp_path):
    payload = plan_payload()
    payload["steps"][0]["mode"] = "write"
    payload["steps"][0]["risk_level"] = "high"
    payload["steps"][0]["operation"] = "write_public_record"
    plan = SIReasoner(lambda prompt: json.dumps(payload)).plan(
        "Review a public county dataset",
        evidence=[evidence_record()],
    )
    broker, identity, task = make_broker(tmp_path)
    task["permitted_actions"] = [{
        "operation": "write_public_record",
        "target": "dataset:counties",
        "mode": "write",
    }]
    task["human_approval"] = {
        "required": True,
        "approval_scope": ["data_mutation"],
        "approval_reference": "owner-approval-1",
    }
    called = []
    request_payload = {"record": {"id": "public-1", "status": "reviewed"}}
    request_digest = sha256_digest(request_payload)
    task["permitted_actions"][0]["request_digest"] = request_digest
    task["replay_guard"]["request_digest"] = request_digest
    with pytest.raises(ReasoningPlanError, match="lacks an authoritative AuthiChain appraisal verifier"):
        SIExecutionAdapter(broker, identity).execute_step(
            plan,
            "step.fetch.001",
            task,
            lambda: called.append(True),
            request_payload=request_payload,
            approval_reference="owner-approval-1",
        )
    assert called == []


def test_consequential_dispatch_uses_canonical_payload_digest(tmp_path):
    payload = plan_payload()
    payload["steps"][0]["operation"] = "write_public_record"
    payload["steps"][0]["mode"] = "write"
    payload["steps"][0]["risk_level"] = "high"
    plan = SIReasoner(lambda prompt: json.dumps(payload)).plan(
        "Write an approved public record",
        evidence=[evidence_record()],
    )
    broker, identity, task = make_broker(tmp_path)
    request_payload = {"record": {"id": "public-1", "status": "reviewed"}}
    request_digest = sha256_digest(request_payload)
    task["permitted_actions"] = [{
        "operation": "write_public_record",
        "target": "dataset:counties",
        "mode": "write",
        "request_digest": request_digest,
    }]
    task["replay_guard"]["request_digest"] = request_digest
    task["delegation"]["chain"] = [{
        "delegator": task["requesting_principal"],
        "delegate": task["executing_agent"],
        "scope": ["write_public_record|dataset:counties|write"],
        "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat(),
        "jti": "delegation-write-0001",
    }]
    task["human_approval"] = {
        "required": True,
        "approval_scope": ["data_mutation"],
        "approval_reference": "approved-1",
    }
    adapter = SIExecutionAdapter(
        broker,
        identity,
        appraisal_verifier=lambda plan, step, records: any(
            record.get("verified_by") == "authichain" for record in records
        ),
    )

    result, decision, receipt = adapter.execute_step(
        plan,
        "step.fetch.001",
        task,
        lambda canonical_payload: {"written": canonical_payload},
        request_payload=request_payload,
        appraisal_evidence=[{"verified_by": "authichain", "appraisal_ref": "appraisal:1"}],
        approval_reference="approved-1",
    )

    assert result == {"written": request_payload}
    assert decision.allowed and receipt.status == "executed"


def test_consequential_dispatch_rejects_caller_digest_not_matching_payload(tmp_path):
    payload = plan_payload()
    payload["steps"][0]["operation"] = "write_public_record"
    payload["steps"][0]["mode"] = "write"
    payload["steps"][0]["risk_level"] = "high"
    plan = SIReasoner(lambda prompt: json.dumps(payload)).plan(
        "Write an approved public record",
        evidence=[evidence_record()],
    )
    broker, identity, task = make_broker(tmp_path)
    request_payload = {"record": "actual"}
    actual_digest = sha256_digest(request_payload)
    task["permitted_actions"] = [{
        "operation": "write_public_record",
        "target": "dataset:counties",
        "mode": "write",
        "request_digest": actual_digest,
    }]
    task["replay_guard"]["request_digest"] = actual_digest
    adapter = SIExecutionAdapter(
        broker,
        identity,
        appraisal_verifier=lambda plan, step, records: True,
    )
    with pytest.raises(ReasoningPlanError, match="does not match canonical request payload"):
        adapter.execute_step(
            plan,
            "step.fetch.001",
            task,
            lambda canonical_payload: pytest.fail("must not dispatch"),
            request_payload=request_payload,
            request_digest="sha256:" + "f" * 64,
            appraisal_evidence=[{"appraisal": "verified"}],
        )


def test_evidence_minimum_source_count_is_enforced():
    payload = plan_payload()
    payload["steps"][0]["evidence_requirements"][0]["minimum_sources"] = 2
    result = SIReasoner(lambda prompt: json.dumps(payload)).plan(
        "Review a public county dataset",
        evidence=[evidence_record()],
    )
    assert result.gate_status == "INDETERMINATE"
    assert "needs 2 source(s), found 1" in " ".join(result.gate_reasons)


def test_evidence_freshness_and_independence_require_appraisal():
    payload = plan_payload()
    requirement = payload["steps"][0]["evidence_requirements"][0]
    requirement["freshness_max_seconds"] = 60
    requirement["independent_source_required"] = True
    old_record = evidence_record()
    old_record["captured_at"] = "2020-01-01T00:00:00+00:00"
    result = SIReasoner(lambda prompt: json.dumps(payload)).plan(
        "Review a public county dataset",
        evidence=[old_record],
    )
    assert result.gate_status == "INDETERMINATE"
    reasons = " ".join(result.gate_reasons)
    assert "stale evidence" in reasons
    assert "independent source appraisal" in reasons
