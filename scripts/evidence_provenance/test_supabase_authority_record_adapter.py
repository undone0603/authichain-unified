from __future__ import annotations

import hashlib

import pytest

from scripts.evidence_provenance.supabase_authority_record_adapter import (
    EMPTY_RECORD_SHA256,
    build_rpc_arguments,
)


def _request():
    payload = {"buyer_ref": "evidence:buyer-1", "status": "qualified"}
    canonical = '{"buyer_ref":"evidence:buyer-1","status":"qualified"}'
    return {
        "episode_id": "episode-1",
        "authorization_event_ref": "authorization-event-1",
        "record_ref": "sales:episode-1",
        "record_type": "sales_authority_record",
        "change_set": payload,
        "change_set_sha256": hashlib.sha256(canonical.encode()).hexdigest(),
        "preimage_sha256": EMPTY_RECORD_SHA256,
        "validated_event_ref": "evidence:validated-1",
        "rollback_plan_ref": "evidence:rollback-plan-1",
        "rollback_test_ref": "evidence:rollback-test-1",
        "idempotency_key": "idempotency-1",
        "policy_sha256": "a" * 64,
        "evidence_refs": ["evidence:validated-1"],
    }


def test_adapter_builds_narrow_rpc_request_without_network():
    args = build_rpc_arguments(_request())
    assert args["p_record_type"] == "sales_authority_record"
    assert args["p_record_ref"] == "sales:episode-1"
    assert args["p_change_set_sha256"] == _request()["change_set_sha256"]
    assert args["p_preimage_sha256"] == EMPTY_RECORD_SHA256


def test_adapter_rejects_non_allowlisted_record_type():
    request = _request()
    request["record_type"] = "users"
    with pytest.raises(ValueError, match="not allowlisted"):
        build_rpc_arguments(request)


def test_adapter_rejects_change_set_digest_mismatch():
    request = _request()
    request["change_set"]["status"] = "closed"
    with pytest.raises(ValueError, match="does not match"):
        build_rpc_arguments(request)


def test_adapter_direct_call_is_disabled():
    from scripts.evidence_provenance.supabase_authority_record_adapter import (
        SupabaseAuthorityRecordAdapter,
    )

    adapter = SupabaseAuthorityRecordAdapter(client=object())
    with pytest.raises(RuntimeError, match="LIVE_EXECUTION_DISABLED"):
        adapter.apply_validated_change(_request())
