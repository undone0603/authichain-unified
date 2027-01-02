from __future__ import annotations

from pathlib import Path

from scripts.evidence_provenance import live_dispatcher


class NeverCallAdapter:
    def __init__(self):
        self.called = False

    def apply_validated_change(self, request):
        self.called = True
        raise AssertionError("adapter must not be called while release switches are false")


def test_dispatcher_records_block_when_global_release_is_disabled(monkeypatch, tmp_path: Path):
    policy = {"schema": "test-policy"}
    policy_sha = live_dispatcher.live_authority_gate.sha256(policy)
    request = {
        "episode_id": "episode-1",
        "record_ref": "sales:episode-1",
        "record_type": "sales_authority_record",
        "change_set": {"status": "qualified"},
        "change_set_sha256": "a" * 64,
        "preimage_sha256": "b" * 64,
        "validated_event_ref": "evidence:validated-1",
        "rollback_plan_ref": "evidence:rollback-plan-1",
        "rollback_test_ref": "evidence:rollback-test-1",
        "idempotency_key": "idempotency-1",
        "policy_sha256": policy_sha,
        "evidence_refs": ["evidence:validated-1"],
    }
    adapter = NeverCallAdapter()
    recorded = []

    monkeypatch.setattr(
        live_dispatcher,
        "record_authorization_evaluation",
        lambda *args, **kwargs: {
            "episode_id": "episode-1",
            "event_id": "authorization-1",
            "verdict": live_dispatcher.live_authority_gate.VERDICT_CANDIDATE,
            "idempotent_replay": False,
        },
    )
    monkeypatch.setattr(
        live_dispatcher,
        "append_dispatch_event",
        lambda *args, **kwargs: recorded.append((args, kwargs)) or {
            "event_id": "dispatch-1",
            "decision": args[6],
        },
    )

    result = live_dispatcher.dispatch_production_record_change(
        db_path=tmp_path / "journal.sqlite",
        episode_id="episode-1",
        stage="qualify",
        actor="test",
        policy=policy,
        request=request,
        adapter=adapter,
    )

    assert result["dispatch"] == "BLOCKED_GLOBAL_RELEASE_DISABLED"
    assert result["adapter_invoked"] is False
    assert adapter.called is False
    assert recorded


def test_release_binding_rejects_different_intent():
    errors = live_dispatcher._release_binding_errors(
        {
            "schema": live_dispatcher.RELEASE_SCHEMA,
            "enabled": True,
            "action": "write_production_record",
            "adapter_id": live_dispatcher.ADAPTER_ID,
            "adapter_version": live_dispatcher.ADAPTER_VERSION,
            "episode_id": "episode-1",
            "intent_sha256": "different",
            "policy_sha256": "policy",
            "idempotency_key": "key",
            "release_reference": "release:1",
            "independent_review_reference": "review:1",
            "signature_ref": "signature:1",
            "verification_key_ref": "key:1",
            "revocation_check_ref": "revocation:1",
            "nonce": "nonce:1",
            "issued_at": "2026-01-01T00:00:00Z",
            "expires_at": "2099-01-01T00:00:00Z",
        },
        episode_id="episode-1",
        intent_sha256="expected",
        policy_sha256="policy",
        idempotency_key="key",
    )
    assert "release intent_sha256 does not bind to this dispatch" in errors
