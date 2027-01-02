"""Scoped AgentZ assurance API.

Only AgentZ may issue AgentZ evaluation records. External challengers and
assigned reviewers submit their own did:key-signed messages; their signatures
prove key control, not legal identity, competence, impartiality or accreditation.
"""
from __future__ import annotations

import os
import sqlite3
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field

from agentz.api.auth import Scope, require_scope
from agentz.assurance.crypto import AgentZSigner, AssuranceUnavailable, authichain_issuer_did_key
from agentz.assurance.service import build_evaluation_record
from agentz.assurance.store import AssuranceStore


router = APIRouter(prefix="/assurance", tags=["AgentZ Assurance"])


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class OpenCaseRequest(StrictModel):
    subject_ref: str = Field(min_length=1, max_length=512)
    scope_id: str = Field(min_length=1, max_length=160)
    scope_version: str = Field(min_length=1, max_length=80)
    subject_owner: str = Field(default="", max_length=256)
    subject_developer: str = Field(default="", max_length=256)
    subject_operator: str = Field(default="", max_length=256)
    funder: str = Field(default="", max_length=256)
    disclosed_relationships: list[str] = Field(default_factory=list, max_length=32)


class TestCaseInput(StrictModel):
    test_id: str = Field(min_length=1, max_length=160)
    outcome: str = Field(min_length=1, max_length=24)
    expected: str = Field(max_length=4000)
    observed: str = Field(max_length=4000)
    evidence_refs: list[str] = Field(default_factory=list, max_length=64)


class EvaluationRequest(StrictModel):
    scope: list[str] = Field(min_length=1, max_length=32)
    method_id: str = Field(min_length=1, max_length=160)
    method_version: str = Field(min_length=1, max_length=80)
    criteria: list[str] = Field(min_length=1, max_length=64)
    test_cases: list[TestCaseInput] = Field(min_length=1, max_length=200)
    evidence_paths: list[str] = Field(min_length=1, max_length=64)
    source_revision: str = Field(min_length=40, max_length=64)
    runtime: dict[str, Any]
    dependencies: list[str] = Field(default_factory=list, max_length=128)
    limitations: list[str] = Field(default_factory=list, max_length=64)


class AssignmentRequest(StrictModel):
    role: str = Field(min_length=1, max_length=64)
    principal_did: str = Field(min_length=1, max_length=256)
    conflict_declaration: str = Field(min_length=1, max_length=4000)
    competence_reference: str = Field(min_length=1, max_length=1000)


class SignedMessageRequest(StrictModel):
    statement: dict[str, Any]
    signature: dict[str, Any]


def _store() -> AssuranceStore:
    signer = AgentZSigner.load()
    return AssuranceStore.from_env(signer)


def _raise(exc: Exception) -> None:
    if isinstance(exc, KeyError):
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if isinstance(exc, ValueError):
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if isinstance(exc, (AssuranceUnavailable, sqlite3.Error, OSError)):
        raise HTTPException(status_code=503, detail="AgentZ assurance prerequisites or ledger unavailable") from exc
    raise HTTPException(status_code=500, detail="AgentZ assurance operation failed") from exc


@router.get("/status", dependencies=[Depends(require_scope(Scope.READ))])
def assurance_status():
    try:
        store = _store()
        chain = store.verify_event_chain()
        return {
            "available": bool(chain["valid"]),
            "authority": "AgentZ Assurance",
            "authority_id": "urn:authichain:agentz:assurance",
            "issuer_did_key": store.signer.did_key,
            "issuer_did_web": store.signer.did_web,
            "key_possession": "proven_by_matching_private_key",
            "authichain_key_separation": store.signer.did_key != authichain_issuer_did_key(),
            "control_separation": "not_established_common_operator_disclosed",
            "event_chain": chain,
            "certification_authority": False,
            "accredited": False,
            "external_recognition": False,
            "runtime_state": "local_assurance_api_enabled_if_deployed_with_private_durable_storage",
        }
    except Exception as exc:
        return {
            "available": False,
            "authority": "AgentZ Assurance",
            "authority_id": "urn:authichain:agentz:assurance",
            "reason": str(exc) if isinstance(exc, AssuranceUnavailable) else "assurance prerequisites unavailable",
            "key_possession": "unproven",
            "certification_authority": False,
            "accredited": False,
            "external_recognition": False,
        }


@router.post("/cases", status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_scope(Scope.RUN))])
def open_assurance_case(request: OpenCaseRequest):
    try:
        return _store().open_case(**request.model_dump())
    except Exception as exc:
        _raise(exc)


@router.get("/cases/{case_id}", dependencies=[Depends(require_scope(Scope.READ))])
def read_assurance_case(case_id: str):
    try:
        return _store().get_case(case_id)
    except Exception as exc:
        _raise(exc)


@router.post(
    "/cases/{case_id}/evaluations",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_scope(Scope.RUN))],
)
def issue_evaluation(case_id: str, request: EvaluationRequest):
    try:
        store = _store()
        case_view = store.get_case(case_id)
        case = {"case_id": case_id, "subject_ref": case_view["metadata"]["subject_ref"], **case_view["metadata"]}
        record = build_evaluation_record(
            signer=store.signer,
            case=case,
            scope=request.scope,
            method_id=request.method_id,
            method_version=request.method_version,
            criteria=request.criteria,
            test_cases=[test.model_dump() for test in request.test_cases],
            evidence_paths=request.evidence_paths,
            source_revision=request.source_revision,
            runtime=request.runtime,
            dependencies=request.dependencies,
            limitations=request.limitations,
        )
        stored = store.append_evaluation(case_id, record)
        return {"record": record, "storage": stored}
    except Exception as exc:
        _raise(exc)


@router.post(
    "/cases/{case_id}/assignments",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_scope(Scope.RUN))],
)
def assign_assurance_role(case_id: str, request: AssignmentRequest):
    try:
        return _store().assign_role(case_id, **request.model_dump())
    except Exception as exc:
        _raise(exc)


# External role acceptance proves that the nominated principal controls
# the assigned did:key and has accepted the exact case scope. It does not
# establish competence or impartiality.
@router.post("/assignments/acceptances", status_code=status.HTTP_202_ACCEPTED)
def accept_assurance_role(request: SignedMessageRequest):
    if os.environ.get("AGENTZ_ASSURANCE_PUBLIC_INTAKE_ENABLED", "").lower() != "true":
        raise HTTPException(status_code=503, detail="public assurance intake is disabled pending abuse controls")
    try:
        return _store().accept_role_assignment(
            statement=request.statement,
            signature=request.signature,
        )
    except Exception as exc:
        _raise(exc)


# Challenge intake and appeal decisions authenticate the submitter's own
# Ed25519 did:key signature rather than accepting an AuthiChain/AgentZ token.
# This permits external challenges without granting the submitter runtime access.
@router.post("/challenges", status_code=status.HTTP_202_ACCEPTED)
def submit_assurance_challenge(request: SignedMessageRequest):
    if os.environ.get("AGENTZ_ASSURANCE_PUBLIC_INTAKE_ENABLED", "").lower() != "true":
        raise HTTPException(status_code=503, detail="public assurance intake is disabled pending abuse controls")
    try:
        return _store().submit_challenge(
            statement=request.statement,
            signature=request.signature,
        )
    except Exception as exc:
        _raise(exc)


@router.post("/appeals/decisions", status_code=status.HTTP_202_ACCEPTED)
def submit_appeal_decision(request: SignedMessageRequest):
    if os.environ.get("AGENTZ_ASSURANCE_PUBLIC_INTAKE_ENABLED", "").lower() != "true":
        raise HTTPException(status_code=503, detail="public assurance intake is disabled pending abuse controls")
    try:
        return _store().submit_appeal_decision(
            statement=request.statement,
            signature=request.signature,
        )
    except Exception as exc:
        _raise(exc)
