"""Deterministic positive and adversarial tests for independent delivery receipts."""
import base64
import hashlib
import json
from datetime import datetime, timezone

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from agentz.integrations.delivery_attestation import (
    DeliveryAttestationError, DeliveryAttestationReplayError, OFFER_ID,
    parse_delivery_attestation, verify_delivery_attestation,
    verify_and_consume_delivery_attestation,
)

ARTIFACT = b"fixture: exact delivered 25-record report\n"
ACCEPTANCE = b"fixture: recipient accepted delivery D-001\n"
SCOPE = b"25 public records; one report"
NOW = datetime(2026, 12, 14, 18, 0, tzinfo=timezone.utc)
PRIVATE_BYTES = bytes(range(1, 33))


def b64url(raw):
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def resign(envelope):
    private = Ed25519PrivateKey.from_private_bytes(PRIVATE_BYTES)
    envelope["signature"]["value"] = b64url(private.sign(canonical(envelope["attestation"])))
    return envelope


@pytest.fixture
def signed_fixture():
    private = Ed25519PrivateKey.from_private_bytes(PRIVATE_BYTES)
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
        "scope_sha256": hashlib.sha256(SCOPE).hexdigest(),
        "artifact_sha256": hashlib.sha256(ARTIFACT).hexdigest(),
        "delivered_at": "2026-12-14T17:00:00Z",
        "accepted_at": "2026-12-14T17:30:00Z",
        "acceptance_evidence_sha256": hashlib.sha256(ACCEPTANCE).hexdigest(),
        "signer_id": "https://independent-evaluator.example",
        "key_id": "evaluator-key-01",
        "expires_at": "2027-01-14T17:30:00Z",
    }
    envelope = {"attestation": claim, "signature": {"value": b64url(private.sign(canonical(claim)))}}
    pins = {claim["signer_id"]: {
        "key_id": "evaluator-key-01", "public_key_b64url": b64url(public),
        "valid_from": "2026-01-01T00:00:00Z",
    }}
    return envelope, pins


def verify(envelope, pins):
    return verify_delivery_attestation(
            canonical(envelope), artifact=ARTIFACT, acceptance_evidence=ACCEPTANCE, scope=SCOPE,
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
    assert result["key_id"] == "evaluator-key-01"


def test_tampered_report_bytes_rejected(signed_fixture):
    envelope, pins = signed_fixture
    with pytest.raises(DeliveryAttestationError, match="artifact digest mismatch"):
        verify_delivery_attestation(
            canonical(envelope), artifact=ARTIFACT + b"tampered", acceptance_evidence=ACCEPTANCE, scope=SCOPE,
            trusted_signers=pins, expected_delivery_id="D-001",
            expected_recipient_id="buyer:fixture-001", now=NOW,
        )


def test_tampered_acceptance_evidence_rejected(signed_fixture):
    envelope, pins = signed_fixture
    with pytest.raises(DeliveryAttestationError, match="acceptance evidence digest mismatch"):
        verify_delivery_attestation(
            canonical(envelope), artifact=ARTIFACT, acceptance_evidence=ACCEPTANCE + b"tampered", scope=SCOPE,
            trusted_signers=pins, expected_delivery_id="D-001",
            expected_recipient_id="buyer:fixture-001", now=NOW,
        )


def test_tampered_scope_bytes_rejected(signed_fixture):
    envelope, pins = signed_fixture
    with pytest.raises(DeliveryAttestationError, match="scope digest mismatch"):
        verify_delivery_attestation(
            canonical(envelope), artifact=ARTIFACT, acceptance_evidence=ACCEPTANCE, scope=SCOPE + b" altered",
            trusted_signers=pins, expected_delivery_id="D-001",
            expected_recipient_id="buyer:fixture-001", now=NOW,
        )


def test_unknown_or_replaced_trust_pin_rejected(signed_fixture):
    envelope, pins = signed_fixture
    with pytest.raises(DeliveryAttestationError, match="out-of-band trust pins"):
        verify(envelope, {})


def test_wrong_delivery_id_rejected(signed_fixture):
    envelope, pins = signed_fixture
    with pytest.raises(DeliveryAttestationError, match="delivery_id"):
        verify_delivery_attestation(
            canonical(envelope), artifact=ARTIFACT, acceptance_evidence=ACCEPTANCE, scope=SCOPE,
            trusted_signers=pins, expected_delivery_id="D-OTHER",
            expected_recipient_id="buyer:fixture-001", now=NOW,
        )


def test_wrong_recipient_id_rejected(signed_fixture):
    envelope, pins = signed_fixture
    with pytest.raises(DeliveryAttestationError, match="recipient_id"):
        verify_delivery_attestation(
            canonical(envelope), artifact=ARTIFACT, acceptance_evidence=ACCEPTANCE, scope=SCOPE,
            trusted_signers=pins, expected_delivery_id="D-001",
            expected_recipient_id="buyer:OTHER", now=NOW,
        )


@pytest.mark.parametrize("signer", [
    "https://authichain.com",
    "https://sub.authichain.com",
    "https://user@authichain.com",
])
def test_authichain_domain_and_deceptive_hosts_rejected(signed_fixture, signer):
    envelope, pins = signed_fixture
    envelope["attestation"]["signer_id"] = signer
    with pytest.raises(DeliveryAttestationError, match="AuthiChain|canonical HTTPS"):
        verify(envelope, pins)


def test_modified_claim_invalidates_signature(signed_fixture):
    envelope, pins = signed_fixture
    envelope["attestation"]["attestation_id"] = "attest-D-TAMPERED"
    with pytest.raises(DeliveryAttestationError, match="signature is invalid"):
        verify(envelope, pins)


def test_key_id_is_covered_by_signature(signed_fixture):
    envelope, pins = signed_fixture
    envelope["attestation"]["key_id"] = "substituted-key"
    with pytest.raises(DeliveryAttestationError, match="out-of-band trust pins"):
        verify(envelope, pins)
    envelope["attestation"]["key_id"] = "evaluator-key-02"
    pins["https://independent-evaluator.example"]["key_id"] = "evaluator-key-02"
    with pytest.raises(DeliveryAttestationError, match="signature is invalid"):
        verify(envelope, pins)


def test_expired_receipt_rejected(signed_fixture):
    envelope, pins = signed_fixture
    envelope["attestation"]["expires_at"] = "2026-12-14T17:45:00Z"
    resign(envelope)
    with pytest.raises(DeliveryAttestationError, match="expired"):
        verify(envelope, pins)


def test_acceptance_before_delivery_rejected(signed_fixture):
    envelope, pins = signed_fixture
    envelope["attestation"]["accepted_at"] = "2026-12-14T16:59:00Z"
    resign(envelope)
    with pytest.raises(DeliveryAttestationError, match="cannot precede"):
        verify(envelope, pins)


def test_future_delivery_rejected(signed_fixture):
    envelope, pins = signed_fixture
    envelope["attestation"]["delivered_at"] = "2026-12-14T19:00:00Z"
    resign(envelope)
    with pytest.raises(DeliveryAttestationError, match="delivery timestamp is in the future"):
        verify(envelope, pins)


def test_naive_timestamp_rejected(signed_fixture):
    envelope, pins = signed_fixture
    envelope["attestation"]["accepted_at"] = "2026-12-14T17:30:00"
    resign(envelope)
    with pytest.raises(DeliveryAttestationError, match="must include a timezone"):
        verify(envelope, pins)


def test_malformed_timestamp_rejected(signed_fixture):
    envelope, pins = signed_fixture
    envelope["attestation"]["accepted_at"] = "not-a-time"
    resign(envelope)
    with pytest.raises(DeliveryAttestationError, match="ISO-8601"):
        verify(envelope, pins)


def test_revoked_key_rejected_for_delivery_after_revocation(signed_fixture):
    envelope, pins = signed_fixture
    pins["https://independent-evaluator.example"]["revoked_at"] = "2026-12-14T16:59:59Z"
    with pytest.raises(DeliveryAttestationError, match="revoked"):
        verify(envelope, pins)


def test_key_revoked_before_verification_rejected_even_for_prior_delivery(signed_fixture):
    envelope, pins = signed_fixture
    pins["https://independent-evaluator.example"]["revoked_at"] = "2026-12-14T17:45:00Z"
    with pytest.raises(DeliveryAttestationError, match="key is revoked"):
        verify(envelope, pins)


def test_key_not_yet_valid_rejected(signed_fixture):
    envelope, pins = signed_fixture
    pins["https://independent-evaluator.example"]["valid_from"] = "2026-12-14T17:00:01Z"
    with pytest.raises(DeliveryAttestationError, match="not yet valid"):
        verify(envelope, pins)


def test_invalid_public_key_length_rejected(signed_fixture):
    envelope, pins = signed_fixture
    pins["https://independent-evaluator.example"]["public_key_b64url"] = b64url(b"short")
    with pytest.raises(DeliveryAttestationError, match="must be 32 bytes"):
        verify(envelope, pins)


def test_invalid_signature_length_rejected(signed_fixture):
    envelope, pins = signed_fixture
    envelope["signature"]["value"] = b64url(b"short")
    with pytest.raises(DeliveryAttestationError, match="signature must be unpadded|signature encoding|Ed25519 signature must be 64 bytes"):
        verify(envelope, pins)


@pytest.mark.parametrize("signer", [
    "https://independent-evaluator.example/",
    "https://independent-evaluator.example/path",
    "https://independent-evaluator.example:443",
    "https://INDEPENDENT-EVALUATOR.EXAMPLE",
    "https://independent-evaluator.example.",
])
def test_noncanonical_signer_origins_rejected(signed_fixture, signer):
    envelope, pins = signed_fixture
    envelope["attestation"]["signer_id"] = signer
    with pytest.raises(DeliveryAttestationError, match="canonical HTTPS"):
        verify(envelope, pins)


def test_lookalike_external_hostname_is_not_misclassified_as_authichain(signed_fixture):
    envelope, pins = signed_fixture
    envelope["attestation"]["signer_id"] = "https://authichain.com.attacker.example"
    with pytest.raises(DeliveryAttestationError, match="out-of-band trust pins"):
        verify(envelope, pins)


def test_duplicate_json_keys_rejected():
    with pytest.raises(DeliveryAttestationError, match="duplicate JSON object key"):
        parse_delivery_attestation(b'{"attestation":{},"attestation":{},"signature":{}}')


def test_non_finite_json_constant_rejected():
    with pytest.raises(DeliveryAttestationError, match="invalid JSON numeric constant"):
        parse_delivery_attestation(b'{"attestation":{"x":NaN},"signature":{}}')


def test_replay_is_explicitly_a_stateful_caller_responsibility(signed_fixture):
    # The offline verifier is intentionally stateless; it cannot assert that
    # an attestation_id or delivery_id has not already been consumed.
    envelope, pins = signed_fixture
    assert verify(envelope, pins)["valid"] is True
    assert verify(envelope, pins)["valid"] is True



def test_verifier_requires_raw_bytes_and_rejects_duplicate_keys_at_entrypoint(signed_fixture):
    envelope, pins = signed_fixture
    raw = canonical(envelope)
    assert verify_delivery_attestation(
        raw, artifact=ARTIFACT, acceptance_evidence=ACCEPTANCE, scope=SCOPE,
        trusted_signers=pins, expected_delivery_id="D-001",
        expected_recipient_id="buyer:fixture-001", now=NOW,
    )["valid"] is True
    duplicate = b'{"attestation":{},"attestation":{},"signature":{}}'
    with pytest.raises(DeliveryAttestationError, match="duplicate JSON object key"):
        verify_delivery_attestation(
            duplicate, artifact=ARTIFACT, acceptance_evidence=ACCEPTANCE, scope=SCOPE,
            trusted_signers=pins, expected_delivery_id="D-001",
            expected_recipient_id="buyer:fixture-001", now=NOW,
        )


def test_durable_replay_rpc_consumes_once_and_binds_receipt(signed_fixture):
    envelope, pins = signed_fixture
    calls = []
    def rpc(name, params):
        calls.append((name, params))
        return True
    result = verify_and_consume_delivery_attestation(
        canonical(envelope), artifact=ARTIFACT, acceptance_evidence=ACCEPTANCE,
        scope=SCOPE, trusted_signers=pins, expected_delivery_id="D-001",
        expected_recipient_id="buyer:fixture-001", replay_rpc=rpc, now=NOW,
    )
    assert result["replay_status"] == "first_use_durably_consumed"
    assert len(calls) == 1
    assert calls[0][0] == "consume_delivery_attestation"
    assert calls[0][1]["p_attestation_id"] == "attest-D-001"
    assert calls[0][1]["p_delivery_id"] == "D-001"
    assert calls[0][1]["p_receipt_sha256"] == hashlib.sha256(canonical(envelope)).hexdigest()


def test_duplicate_durable_replay_fails_closed(signed_fixture):
    envelope, pins = signed_fixture
    with pytest.raises(DeliveryAttestationReplayError, match="already consumed"):
        verify_and_consume_delivery_attestation(
            canonical(envelope), artifact=ARTIFACT, acceptance_evidence=ACCEPTANCE,
            scope=SCOPE, trusted_signers=pins, expected_delivery_id="D-001",
            expected_recipient_id="buyer:fixture-001", replay_rpc=lambda _name, _params: False,
            now=NOW,
        )


def test_durable_replay_store_unavailable_fails_closed(signed_fixture):
    envelope, pins = signed_fixture
    def unavailable(_name, _params):
        raise ConnectionError("database down")
    with pytest.raises(DeliveryAttestationReplayError, match="store unavailable"):
        verify_and_consume_delivery_attestation(
            canonical(envelope), artifact=ARTIFACT, acceptance_evidence=ACCEPTANCE,
            scope=SCOPE, trusted_signers=pins, expected_delivery_id="D-001",
            expected_recipient_id="buyer:fixture-001", replay_rpc=unavailable, now=NOW,
        )


def test_invalid_receipt_never_calls_durable_replay_rpc(signed_fixture):
    envelope, pins = signed_fixture
    calls = []
    def rpc(name, params):
        calls.append((name, params))
        return True
    with pytest.raises(DeliveryAttestationError, match="artifact digest mismatch"):
        verify_and_consume_delivery_attestation(
            canonical(envelope), artifact=ARTIFACT + b"tamper",
            acceptance_evidence=ACCEPTANCE, scope=SCOPE, trusted_signers=pins,
            expected_delivery_id="D-001", expected_recipient_id="buyer:fixture-001",
            replay_rpc=rpc, now=NOW,
        )
    assert calls == []
