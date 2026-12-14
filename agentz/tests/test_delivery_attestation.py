"""Deterministic positive and adversarial tests for independent delivery receipts."""
import base64
import hashlib
import json
from datetime import datetime, timezone

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from agentz.integrations.delivery_attestation import (
    DeliveryAttestationError, OFFER_ID, verify_delivery_attestation,
)

ARTIFACT = b"fixture: exact delivered 25-record report\n"
ACCEPTANCE = b"fixture: recipient accepted delivery D-001\n"
SCOPE = b"25 public records; one report"
NOW = datetime(2026, 12, 14, 18, 0, tzinfo=timezone.utc)


def b64url(raw):
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


@pytest.fixture
def signed_fixture():
    private = Ed25519PrivateKey.from_private_bytes(bytes(range(1, 33)))
    public = private.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw,
    )
    claim = {
        "version": "1",
        "attestation_id": "attest-D-001",
        "delivery_id": "D-001",
        "offer_id": OFFER_ID,
        "offer_version": "1",
        "recipient_id": "buyer:fixture-001",
        "scope_sha256": hashlib.sha256(b"25 public records; one report").hexdigest(),
        "artifact_sha256": hashlib.sha256(ARTIFACT).hexdigest(),
        "delivered_at": "2026-12-14T17:00:00Z",
        "accepted_at": "2026-12-14T17:30:00Z",
        "acceptance_evidence_sha256": hashlib.sha256(ACCEPTANCE).hexdigest(),
        "signer_id": "https://independent-evaluator.example",
        "expires_at": "2027-01-14T17:30:00Z",
    }
    envelope = {
        "attestation": claim,
        "signature": {"key_id": "evaluator-key-01", "value": b64url(private.sign(canonical(claim)))},
    }
    pins = {claim["signer_id"]: {"key_id": "evaluator-key-01", "public_key_b64url": b64url(public)}}
    return envelope, pins


def verify(envelope, pins):
    return verify_delivery_attestation(
        envelope, artifact=ARTIFACT, acceptance_evidence=ACCEPTANCE, scope=SCOPE,
        trusted_signers=pins, expected_delivery_id="D-001",
        expected_recipient_id="buyer:fixture-001", now=NOW,
    )


def test_valid_external_receipt_is_reproducibly_verified(signed_fixture):
    envelope, pins = signed_fixture
    result = verify(envelope, pins)
    assert result["valid"] is True
    assert result["evidence_class"] == "independently_signed_completed_delivery"
    assert result["payment_authorized"] is False
    assert result["future_delivery_authorized"] is False


def test_tampered_report_bytes_rejected(signed_fixture):
    envelope, pins = signed_fixture
    with pytest.raises(DeliveryAttestationError, match="artifact digest mismatch"):
        verify_delivery_attestation(
            envelope, artifact=ARTIFACT + b"tampered", acceptance_evidence=ACCEPTANCE, scope=SCOPE,
            trusted_signers=pins, expected_delivery_id="D-001",
            expected_recipient_id="buyer:fixture-001", now=NOW,
        )


def test_tampered_acceptance_evidence_rejected(signed_fixture):
    envelope, pins = signed_fixture
    with pytest.raises(DeliveryAttestationError, match="acceptance evidence digest mismatch"):
        verify_delivery_attestation(
            envelope, artifact=ARTIFACT, acceptance_evidence=ACCEPTANCE + b"tampered", scope=SCOPE,
            trusted_signers=pins, expected_delivery_id="D-001",
            expected_recipient_id="buyer:fixture-001", now=NOW,
        )


def test_unknown_or_replaced_trust_pin_rejected(signed_fixture):
    envelope, pins = signed_fixture
    with pytest.raises(DeliveryAttestationError, match="out-of-band trust pins"):
        verify(envelope, {})


def test_wrong_delivery_or_recipient_rejected(signed_fixture):
    envelope, pins = signed_fixture
    with pytest.raises(DeliveryAttestationError, match="delivery_id"):
        verify_delivery_attestation(
            envelope, artifact=ARTIFACT, acceptance_evidence=ACCEPTANCE, scope=SCOPE,
            trusted_signers=pins, expected_delivery_id="D-OTHER",
            expected_recipient_id="buyer:fixture-001", now=NOW,
        )


def test_authichain_cannot_self_attest(signed_fixture):
    envelope, pins = signed_fixture
    envelope["attestation"]["signer_id"] = "https://authichain.com"
    with pytest.raises(DeliveryAttestationError, match="cannot act as the independent"):
        verify(envelope, pins)


def test_modified_claim_invalidates_signature(signed_fixture):
    envelope, pins = signed_fixture
    envelope["attestation"]["attestation_id"] = "attest-D-TAMPERED"
    with pytest.raises(DeliveryAttestationError, match="signature is invalid"):
        verify(envelope, pins)


def test_expired_receipt_rejected(signed_fixture):
    envelope, pins = signed_fixture
    envelope["attestation"]["expires_at"] = "2026-12-14T17:45:00Z"
    # Re-sign so this test reaches the expiry check rather than signature failure.
    private = Ed25519PrivateKey.from_private_bytes(bytes(range(1, 33)))
    envelope["signature"]["value"] = b64url(private.sign(canonical(envelope["attestation"])))
    with pytest.raises(DeliveryAttestationError, match="expired"):
        verify(envelope, pins)


def test_acceptance_before_delivery_rejected(signed_fixture):
    envelope, pins = signed_fixture
    envelope["attestation"]["accepted_at"] = "2026-12-14T16:59:00Z"
    private = Ed25519PrivateKey.from_private_bytes(bytes(range(1, 33)))
    envelope["signature"]["value"] = b64url(private.sign(canonical(envelope["attestation"])))
    with pytest.raises(DeliveryAttestationError, match="cannot precede"):
        verify(envelope, pins)
