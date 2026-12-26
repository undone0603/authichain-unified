"""AgentZ assurance identity, evidence, append-only ledger and independence tests."""
from __future__ import annotations

import json
import os
import sqlite3
import tempfile
from pathlib import Path
from unittest.mock import patch

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from agentz.assurance.crypto import (
    AgentZSigner,
    AssuranceUnavailable,
    sign_with_ed25519,
    verify_ed25519_signature,
)
from agentz.assurance.service import build_evaluation_record, hash_evidence_files
from agentz.assurance.store import AssuranceStore
from agentz.core import identity


def _pem(key: Ed25519PrivateKey) -> bytes:
    return key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )


@pytest.fixture
def assurance_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    key = Ed25519PrivateKey.generate()
    pem = _pem(key)
    did = identity.did_key_from_pem(pem)
    key_dir = tmp_path / "private-key"
    key_dir.mkdir(mode=0o700)
    key_path = key_dir / "agentz.ed25519.pem"
    key_path.write_bytes(pem)
    if os.name != "nt":
        key_path.chmod(0o600)

    monkeypatch.setattr(identity, "DID_KEY", did)
    monkeypatch.setattr(
        identity,
        "published_identity",
        lambda: {
            "did": "did:web:authichain.com:agents:agentz",
            "did_key": did,
            "valid_until": "2027-01-17T18:00:00Z",
        },
    )
    monkeypatch.setenv("AGENTZ_KEY_DIR", str(key_dir))

    evidence_root = tmp_path / "evidence"
    evidence_root.mkdir(mode=0o700)
    (evidence_root / "trace.json").write_text('{"trace":"fixture","result":"pass"}', encoding="utf-8")
    db_path = tmp_path / "assurance" / "agentz-assurance.sqlite3"
    db_path.parent.mkdir(mode=0o700)
    monkeypatch.setenv("AGENTZ_ASSURANCE_DB", str(db_path))
    monkeypatch.setenv("AGENTZ_ASSURANCE_EVIDENCE_ROOT", str(evidence_root))

    signer = AgentZSigner.load(now=identity.datetime.fromisoformat("2026-12-22T12:00:00+00:00"))
    store = AssuranceStore(db_path, signer)
    return {
        "key": key,
        "did": did,
        "signer": signer,
        "store": store,
        "db_path": db_path,
        "evidence_root": evidence_root,
        "tmp_path": tmp_path,
    }


def _case(store: AssuranceStore, *, owner: str = "Example Manufacturer") -> dict:
    return store.open_case(
        subject_ref="urn:example:product:123",
        scope_id="agentic-commerce-identity",
        scope_version="1.0.0",
        subject_owner=owner,
        subject_developer="Example Manufacturer",
        subject_operator="Example Manufacturer",
        disclosed_relationships=["AgentZ is operated by AuthiChain"],
    )


def _record(env, case):
    return build_evaluation_record(
        signer=env["signer"],
        case=case,
        scope=["agent_identity", "authorization", "transaction_evidence"],
        method_id="agentic-commerce-assurance",
        method_version="1.0.0",
        criteria=["signature_validity", "subject_binding", "replay_resistance"],
        test_cases=[
            {
                "test_id": "identity-positive",
                "outcome": "pass",
                "expected": "trusted identity accepted",
                "observed": "trusted identity accepted",
                "evidence_refs": ["trace.json"],
            },
            {
                "test_id": "replay-negative",
                "outcome": "fail",
                "expected": "replayed request rejected",
                "observed": "replayed request accepted",
                "evidence_refs": ["trace.json"],
            },
        ],
        evidence_paths=["trace.json"],
        source_revision="a" * 40,
        runtime={"os": "linux", "architecture": "x86_64", "python": "3.12"},
        dependencies=["cryptography==48.0.1"],
    )


def _external(key: Ed25519PrivateKey) -> tuple[str, Ed25519PrivateKey]:
    return identity.did_key_from_pem(_pem(key)), key


def test_agentz_signer_reuses_published_agentz_identity_and_not_authichain_key(assurance_env):
    signer = assurance_env["signer"]
    assert signer.did_key == assurance_env["did"]
    assert signer.did_key != signer.did_web
    payload = {"type": "probe", "value": 1}
    signature = signer.sign(payload)
    assert verify_ed25519_signature(payload, signature, expected_did=signer.did_key)


def test_agentz_signer_refuses_missing_key_or_identity_mismatch(tmp_path, monkeypatch):
    monkeypatch.delenv("AGENTZ_KEY_DIR", raising=False)
    with pytest.raises(AssuranceUnavailable, match="AGENTZ_KEY_DIR"):
        AgentZSigner.load()

    key = Ed25519PrivateKey.generate()
    key_dir = tmp_path / "key"
    key_dir.mkdir(mode=0o700)
    p = key_dir / "agentz.ed25519.pem"
    p.write_bytes(_pem(key))
    if os.name != "nt":
        p.chmod(0o600)
    monkeypatch.setenv("AGENTZ_KEY_DIR", str(key_dir))
    monkeypatch.setattr(identity, "DID_KEY", "did:key:z6MkDifferent")
    with pytest.raises(AssuranceUnavailable, match="published did:key"):
        AgentZSigner.load()


def test_evidence_hashing_rejects_path_traversal_and_symlinks(assurance_env):
    with pytest.raises(ValueError, match="relative paths"):
        hash_evidence_files(["../outside.txt"], root=assurance_env["evidence_root"])
    target = assurance_env["tmp_path"] / "outside.txt"
    target.write_text("outside", encoding="utf-8")
    link = assurance_env["evidence_root"] / "escape.txt"
    try:
        link.symlink_to(target)
    except OSError:
        pytest.skip("symlinks unavailable on this platform")
    with pytest.raises(ValueError, match="symlinked"):
        hash_evidence_files(["escape.txt"], root=assurance_env["evidence_root"])


def test_record_is_signed_and_tampering_is_rejected(assurance_env):
    store = assurance_env["store"]
    case = _case(store)
    record = _record(assurance_env, case)
    assert record["authority_id"] == "urn:authichain:agentz:assurance"
    assert record["issuer"] == assurance_env["did"]
    assert record["claims"]["evidence_assessed"] is True
    assert record["claims"]["conformity_certified"] is False
    assert record["claims"]["accredited_assessment"] is False
    assert record["assessment"]["test_result"] == "fail"
    stored = store.append_evaluation(case["case_id"], record)
    assert stored["stored"] is True

    tampered = json.loads(json.dumps(record))
    tampered["assessment"]["test_result"] = "pass"
    with pytest.raises(ValueError, match="digest"):
        store.append_evaluation(case["case_id"], tampered)


def test_authichain_subject_is_always_labelled_related_party(assurance_env):
    case = _case(assurance_env["store"], owner="AuthiChain")
    assert case["independence_class"] == "related_party_self_assessment"
    record = _record(assurance_env, case)
    assert record["assessment"]["independence_class"] == "related_party_self_assessment"
    assert record["claims"]["independently_reproduced"] is False


def test_external_subject_is_not_promoted_to_independent_by_default(assurance_env):
    case = _case(assurance_env["store"], owner="Example Manufacturer")
    assert case["independence_class"] == "independence_not_established"


def test_event_chain_verifies_and_events_are_append_only(assurance_env):
    store = assurance_env["store"]
    case = _case(store)
    store.append_evaluation(case["case_id"], _record(assurance_env, case))
    verified = store.verify_event_chain()
    assert verified["valid"] is True
    assert verified["events_checked"] == 2
    with sqlite3.connect(assurance_env["db_path"]) as db:
        with pytest.raises(sqlite3.IntegrityError, match="append-only"):
            db.execute("DELETE FROM assurance_events")
    assert store.verify_event_chain()["valid"] is True


def test_conflicted_role_combinations_are_blocked(assurance_env):
    store = assurance_env["store"]
    case = _case(store)
    reviewer, _ = _external(Ed25519PrivateKey.generate())
    appeal, _ = _external(Ed25519PrivateKey.generate())
    assignment = store.assign_role(
        case["case_id"],
        role="independent_reviewer",
        principal_did=reviewer,
        conflict_declaration="No known financial or operational relationship; declaration is self-attested.",
        competence_reference="https://reviewer.example/qualification-evidence",
    )
    assert assignment["competence_status"] == "unverified"
    assert assignment["independence_status"] == "self_declared_not_independently_verified"
    with pytest.raises(ValueError, match="multiple"):
        store.assign_role(
            case["case_id"],
            role="appeal_authority",
            principal_did=reviewer,
            conflict_declaration="same reviewer",
            competence_reference="https://reviewer.example/qualification-evidence",
        )
    with pytest.raises(ValueError, match="AgentZ"):
        store.assign_role(
            case["case_id"],
            role="appeal_authority",
            principal_did=assurance_env["did"],
            conflict_declaration="AgentZ cannot review its own case.",
            competence_reference="https://reviewer.example/qualification-evidence",
        )
    assert store.assign_role(
        case["case_id"],
        role="appeal_authority",
        principal_did=appeal,
        conflict_declaration="No known conflict; self-declared.",
        competence_reference="https://appeal.example/qualification-evidence",
    )["role"] == "appeal_authority"


def test_external_signed_challenge_and_reviewer_signed_appeal(assurance_env):
    store = assurance_env["store"]
    case = _case(store)
    reviewer_did, reviewer_key = _external(Ed25519PrivateKey.generate())
    nomination = store.assign_role(
        case["case_id"],
        role="appeal_authority",
        principal_did=reviewer_did,
        conflict_declaration="No known conflict; self-declared by reviewer.",
        competence_reference="Reviewer portfolio URI pending external review",
    )
    assert nomination["assignment_status"] == "pending_external_acceptance"

    challenger_did, challenger_key = _external(Ed25519PrivateKey.generate())
    challenge = {
        "type": "AgentZAssuranceChallenge",
        "case_id": case["case_id"],
        "challenge_id": "challenge-001",
        "challenger_did": challenger_did,
        "category": "subject_binding",
        "statement": "The evaluation did not establish that the scanned subject is the item in hand.",
        "evidence_refs": [],
        "request_appeal": True,
        "created_at": "2026-12-22T12:00:00Z",
    }
    challenge_signature = sign_with_ed25519(challenge, challenger_key, challenger_did)
    submitted = store.submit_challenge(statement=challenge, signature=challenge_signature)
    assert submitted["status"] == "challenge_recorded"
    assert submitted["appeal_id"]

    decision = {
        "type": "AgentZAssuranceAppealDecision",
        "case_id": case["case_id"],
        "appeal_id": submitted["appeal_id"],
        "assignment_id": nomination["assignment_id"],
        "reviewer_did": reviewer_did,
        "decision": "remand",
        "reason": "The subject-to-item binding evidence needs a separate test.",
        "evidence_refs": [],
        "conflict_declaration": "No known conflict; this remains a self-declaration.",
        "signed_at": "2026-12-22T12:05:00Z",
    }
    decision_signature = sign_with_ed25519(decision, reviewer_key, reviewer_did)
    with pytest.raises(ValueError, match="accepted appeal authority"):
        store.submit_appeal_decision(statement=decision, signature=decision_signature)

    acceptance = {
        "type": "AgentZAssuranceRoleAcceptance",
        "case_id": case["case_id"],
        "assignment_id": nomination["assignment_id"],
        "role": "appeal_authority",
        "principal_did": reviewer_did,
        "scope_id": case["scope_id"],
        "scope_version": case["scope_version"],
        "accepted": True,
        "scope_acknowledged": True,
        "conflict_declaration": nomination["conflict_declaration"],
        "competence_reference": nomination["competence_reference"],
        "accepted_at": "2026-12-22T12:04:00Z",
    }
    acceptance_signature = sign_with_ed25519(acceptance, reviewer_key, reviewer_did)
    accepted = store.accept_role_assignment(
        statement=acceptance,
        signature=acceptance_signature,
    )
    assert accepted["identity_status"] == "did_key_signature_verified_key_possession_proven"
    mismatched_decision = {**decision, "conflict_declaration": "No conflicts exist; revised without review."}
    mismatched_signature = sign_with_ed25519(mismatched_decision, reviewer_key, reviewer_did)
    with pytest.raises(ValueError, match="does not match the accepted role declaration"):
        store.submit_appeal_decision(
            statement=mismatched_decision,
            signature=mismatched_signature,
        )
    assert accepted["competence_status"] == "unverified"
    assert accepted["independence_status"] == "self_declared_not_independently_verified"

    response = store.submit_appeal_decision(statement=decision, signature=decision_signature)
    assert response["status"] == "reviewer_response_recorded"
    assert response["independence_status"] == "not_independently_established"

    view = store.get_case(case["case_id"])
    assert len(view["challenges"]) == 1
    assert len(view["appeals"]) == 1
    assert len(view["appeal_responses"]) == 1
    assert len(view["role_nominations"]) == 1
    assert len(view["role_acceptances"]) == 1
    assert view["certification_state"] == "not_certified"
    assert view["event_chain"]["valid"] is True


def test_challenge_signature_and_replay_are_checked(assurance_env):
    store = assurance_env["store"]
    case = _case(store)
    challenger_did, key = _external(Ed25519PrivateKey.generate())
    other_key = Ed25519PrivateKey.generate()
    statement = {
        "type": "AgentZAssuranceChallenge",
        "case_id": case["case_id"],
        "challenge_id": "challenge-replay",
        "challenger_did": challenger_did,
        "category": "evidence_integrity",
        "statement": "The referenced artifact hash does not match the supplied source.",
        "evidence_refs": [],
        "request_appeal": False,
        "created_at": "2026-12-22T12:00:00Z",
    }
    with pytest.raises(ValueError, match="signature"):
        store.submit_challenge(
            statement=statement,
            signature=sign_with_ed25519(statement, other_key, identity.did_key_from_pem(_pem(other_key))),
        )
    signature = sign_with_ed25519(statement, key, challenger_did)
    store.submit_challenge(statement=statement, signature=signature)
    with pytest.raises(ValueError, match="already been used"):
        store.submit_challenge(statement=statement, signature=signature)


if __name__ == "__main__":
    pytest.main([__file__])
