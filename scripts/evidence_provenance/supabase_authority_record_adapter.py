"""Narrow Supabase/Postgres adapter for AuthiChain authority records.

The only writable record type is the dedicated sales_authority_record surface.
All writes go through one transactional, idempotent Postgres RPC. This module
contains no generic table/column selector and is disabled by default.
"""
from __future__ import annotations

import hashlib
import json
import os
from typing import Any

from scripts.evidence_provenance.sales_authority_journal import (
    AdapterReceipt,
    ProductionRecordWriteRequest,
    assert_live_execution_disabled,
)

ADAPTER_ID = "authichain.supabase.authority-records"
ADAPTER_VERSION = "1.0.0"
ALLOWED_RECORD_TYPE = "sales_authority_record"
RPC_NAME = "apply_authichain_authority_record_change"
EMPTY_RECORD_SHA256 = hashlib.sha256(b"{}").hexdigest()


def canonical_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _sha256_text(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def build_rpc_arguments(request: ProductionRecordWriteRequest) -> dict[str, Any]:
    """Validate and prepare exact RPC arguments without contacting production."""
    if request.get("record_type") != ALLOWED_RECORD_TYPE:
        raise ValueError("record_type is not allowlisted")
    for field in (
        "episode_id", "authorization_event_ref", "record_ref", "validated_event_ref",
        "rollback_plan_ref", "rollback_test_ref", "idempotency_key",
    ):
        value = request.get(field)
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"{field} is required")
    policy_sha = request.get("policy_sha256")
    if not isinstance(policy_sha, str) or len(policy_sha) != 64 or any(c not in "0123456789abcdef" for c in policy_sha):
        raise ValueError("policy_sha256 must be lowercase SHA-256")
    change_set = request.get("change_set")
    if not isinstance(change_set, dict):
        raise ValueError("change_set must be a JSON object")
    canonical = canonical_json(change_set)
    change_sha = _sha256_text(canonical)
    if change_sha != request.get("change_set_sha256"):
        raise ValueError("change_set_sha256 does not match the supplied change_set")
    preimage = request.get("preimage_sha256")
    if not isinstance(preimage, str) or len(preimage) != 64 or any(c not in "0123456789abcdef" for c in preimage):
        raise ValueError("preimage_sha256 must be lowercase SHA-256")
    evidence_refs = request.get("evidence_refs")
    if not isinstance(evidence_refs, list) or not evidence_refs or not all(
        isinstance(item, str) and item.strip() for item in evidence_refs
    ):
        raise ValueError("evidence_refs must contain non-empty strings")
    return {
        "p_episode_id": request["episode_id"],
        "p_authorization_event_ref": request["authorization_event_ref"],
        "p_policy_sha256": request["policy_sha256"],
        "p_record_ref": request["record_ref"],
        "p_record_type": request["record_type"],
        "p_change_set_canonical": canonical,
        "p_change_set_sha256": change_sha,
        "p_preimage_sha256": preimage,
        "p_validated_event_ref": request["validated_event_ref"],
        "p_rollback_plan_ref": request["rollback_plan_ref"],
        "p_rollback_test_ref": request["rollback_test_ref"],
        "p_idempotency_key": request["idempotency_key"],
        "p_evidence_refs": request["evidence_refs"],
    }


class SupabaseAuthorityRecordAdapter:
    """Production adapter; direct invocation is blocked until a separate release."""

    adapter_id = ADAPTER_ID
    adapter_version = ADAPTER_VERSION

    def __init__(self, client: Any):
        self._client = client

    @classmethod
    def from_environment(cls) -> "SupabaseAuthorityRecordAdapter":
        url = os.environ.get("SUPABASE_URL")
        key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        if not url or not key:
            raise RuntimeError("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required")
        try:
            from supabase import create_client
        except ImportError as exc:
            raise RuntimeError("the repository supabase dependency is required") from exc
        return cls(create_client(url, key))

    def apply_validated_change(self, request: ProductionRecordWriteRequest) -> AdapterReceipt:
        # The adapter itself is guarded, not merely the dispatcher. No caller
        # can bypass the global release flag by invoking this class directly.
        assert_live_execution_disabled()
        args = build_rpc_arguments(request)
        result = self._client.rpc(RPC_NAME, args).execute()
        data = getattr(result, "data", None)
        if isinstance(data, list):
            data = data[0] if data else None
        if not isinstance(data, dict) or not data.get("event_id"):
            raise RuntimeError("production RPC returned no durable event receipt")
        return {
            "adapter_id": ADAPTER_ID,
            "adapter_version": ADAPTER_VERSION,
            "idempotency_key": request["idempotency_key"],
            "external_receipt_ref": str(data["event_id"]),
            "occurred_at": str(data.get("created_at", "")),
            "request_sha256": str(data.get("request_sha256", "")),
            "before_image_sha256": str(data.get("before_sha256", "")),
            "after_image_sha256": str(data.get("after_sha256", "")),
            "record_version": int(data.get("record_version", 0)),
        }
