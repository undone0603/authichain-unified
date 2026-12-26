"""FastAPI integration checks for the AgentZ assurance routes."""
from __future__ import annotations

import os
from pathlib import Path

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi.testclient import TestClient

from agentz.core import credentials, identity
import agentz.api.main as api


def _pem(key: Ed25519PrivateKey) -> bytes:
    return key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )


@pytest.fixture
def assurance_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(credentials, "_loaded", True)
    # main's runtime HOLD answers every mutating request with 503 before auth.
    # Lift it here so these tests reach the assurance routes' own scope checks.
    monkeypatch.setattr(api, "AGENTZ_RUNTIME_HOLD", False)
    for name in ("AGENT_SECRET", "AGENT_SECRET_READ", "AGENT_SECRET_RUN"):
        monkeypatch.delenv(name, raising=False)
    key = Ed25519PrivateKey.generate()
    pem = _pem(key)
    did = identity.did_key_from_pem(pem)
    key_dir = tmp_path / "key"
    key_dir.mkdir(mode=0o700)
    key_file = key_dir / "agentz.ed25519.pem"
    key_file.write_bytes(pem)
    if os.name != "nt":
        key_file.chmod(0o600)

    evidence_root = tmp_path / "evidence"
    evidence_root.mkdir(mode=0o700)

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
    monkeypatch.setenv("AGENTZ_ASSURANCE_DB", str(tmp_path / "assurance" / "assurance.sqlite3"))
    monkeypatch.setenv("AGENTZ_ASSURANCE_EVIDENCE_ROOT", str(evidence_root))
    monkeypatch.setenv("AGENT_SECRET_READ", "test-assurance-read-token")
    monkeypatch.setenv("AGENT_SECRET_RUN", "test-assurance-run-token")
    monkeypatch.delenv("AGENTZ_ASSURANCE_PUBLIC_INTAKE_ENABLED", raising=False)
    return TestClient(api.app), did


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_assurance_case_route_requires_run_scope_and_read_route_requires_read_scope(assurance_client):
    client, _ = assurance_client
    response = client.post(
        "/assurance/cases",
        json={
            "subject_ref": "urn:example:commerce-subject:001",
            "scope_id": "agentic-commerce-identity",
            "scope_version": "1.0.0",
            "subject_owner": "Example Merchant",
            "subject_developer": "Example Merchant",
            "subject_operator": "Example Merchant",
        },
    )
    assert response.status_code == 401

    created = client.post(
        "/assurance/cases",
        headers=_auth("test-assurance-run-token"),
        json={
            "subject_ref": "urn:example:commerce-subject:001",
            "scope_id": "agentic-commerce-identity",
            "scope_version": "1.0.0",
            "subject_owner": "Example Merchant",
            "subject_developer": "Example Merchant",
            "subject_operator": "Example Merchant",
        },
    )
    assert created.status_code == 201, created.text
    case_id = created.json()["case_id"]

    forbidden = client.get(f"/assurance/cases/{case_id}", headers=_auth("test-assurance-run-token"))
    assert forbidden.status_code == 401

    read = client.get(f"/assurance/cases/{case_id}", headers=_auth("test-assurance-read-token"))
    assert read.status_code == 200
    assert read.json()["certification_state"] == "not_certified"
    assert read.json()["event_chain"]["valid"] is True


def test_assurance_status_reports_key_separation_not_control_independence(assurance_client):
    client, did = assurance_client
    response = client.get(
        "/assurance/status",
        headers=_auth("test-assurance-read-token"),
    )
    assert response.status_code == 200
    body = response.json()
    assert body["available"] is True
    assert body["authority_id"] == "urn:authichain:agentz:assurance"
    assert body["issuer_did_key"] == did
    assert body["authichain_key_separation"] is True
    assert body["control_separation"] == "not_established_common_operator_disclosed"
    assert body["certification_authority"] is False
    assert body["accredited"] is False


def test_public_challenge_and_role_acceptance_intake_is_disabled_by_default(assurance_client):
    client, _ = assurance_client
    for route in ("/assurance/challenges", "/assurance/assignments/acceptances"):
        response = client.post(
            route,
            json={"statement": {}, "signature": {}},
        )
        assert response.status_code == 503
        assert "disabled" in response.json()["detail"]
