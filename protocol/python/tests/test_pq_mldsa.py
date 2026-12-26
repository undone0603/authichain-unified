# SPDX-License-Identifier: Apache-2.0
"""Experimental AuthiChain ML-DSA verifier tests and independent KAT subset."""
from __future__ import annotations

import json
import unittest
from pathlib import Path

from authichain_verify.pq_mldsa import (
    AUTHICHAIN_MLDSA_CONTEXT,
    AUTHICHAIN_MLDSA_PROOF_TYPE,
    SUPPORTED_ML_DSA_ALGORITHMS,
    UnsupportedMLDSAAlgorithm,
    _mldsa,
    verify_ml_dsa_signature,
    verify_mldsa_record,
)

VECTORS = Path(__file__).parent / "vectors" / "wycheproof_mldsa_verify_subset.json"
NOW = "2026-06-01T00:00:00Z"


class UnsupportedAlgorithmTests(unittest.TestCase):
    def test_legacy_and_unknown_algorithms_are_rejected_before_any_fallback(self):
        for algorithm in ("EdDSA", "ES256", "ML-DSA-1024", "ml-dsa-44", "", None):
            with self.subTest(algorithm=algorithm):
                with self.assertRaises(UnsupportedMLDSAAlgorithm):
                    verify_ml_dsa_signature(algorithm, b"", b"", b"")

    def test_recognized_suite_with_missing_provider_fails_closed(self):
        if _mldsa is None:
            with self.assertRaises(UnsupportedMLDSAAlgorithm):
                verify_ml_dsa_signature("ML-DSA-44", b"", b"", b"")

    def test_only_three_fips_204_sets_are_advertised(self):
        self.assertEqual(SUPPORTED_ML_DSA_ALGORITHMS, ("ML-DSA-44", "ML-DSA-65", "ML-DSA-87"))

    def test_record_with_legacy_eddsa_label_is_rejected(self):
        record = {
            "@context": [],
            "type": ["VerifiableCredential", "ProvenanceRecord"],
            "issuer": "did:example:issuer",
            "validFrom": "2026-01-01T00:00:00Z",
            "credentialSubject": {"id": "urn:example:item"},
            "proof": {
                "type": AUTHICHAIN_MLDSA_PROOF_TYPE,
                "cryptosuite": "EdDSA",
                "created": "2026-01-01T00:00:00Z",
                "verificationMethod": "urn:authichain:key:issuer",
                "proofPurpose": "assertionMethod",
                "context": AUTHICHAIN_MLDSA_CONTEXT,
                "proofValue": "z1",
            },
        }
        result = verify_mldsa_record(record, {}, now=NOW)
        self.assertEqual(result["verdict"], "invalid")
        self.assertIn("unsupported_algorithm:'EdDSA'", result["reasons"])
        self.assertIs(result["checks"]["algorithmSupported"], False)


@unittest.skipUnless(_mldsa is not None, "requires cryptography>=48 with ML-DSA support")
class WycheproofKnownAnswerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.vectors = json.loads(VECTORS.read_text(encoding="utf-8"))

    def test_pinned_independent_vectors(self):
        self.assertEqual(self.vectors["source"], "C2SP/Wycheproof")
        self.assertEqual(len(self.vectors["vectors"]), 15)
        for vector in self.vectors["vectors"]:
            with self.subTest(algorithm=vector["algorithm"], tcId=vector["tcId"]):
                pk = bytes.fromhex(vector["publicKeyHex"])
                sig = bytes.fromhex(vector["signatureHex"])
                msg = bytes.fromhex(vector["messageHex"])
                ctx = bytes.fromhex(vector["contextHex"])
                if "InvalidContext" in vector["flags"] or "IncorrectSignatureLength" in vector["flags"]:
                    with self.assertRaises(ValueError):
                        verify_ml_dsa_signature(vector["algorithm"], pk, sig, msg, context=ctx)
                else:
                    actual = verify_ml_dsa_signature(vector["algorithm"], pk, sig, msg, context=ctx)
                    self.assertEqual(actual, vector["expected"] == "valid", vector["comment"])

    def test_overlong_context_is_rejected(self):
        vector = next(v for v in self.vectors["vectors"] if "InvalidContext" in v["flags"])
        with self.assertRaisesRegex(ValueError, "255 bytes"):
            verify_ml_dsa_signature(
                vector["algorithm"], bytes.fromhex(vector["publicKeyHex"]),
                bytes.fromhex(vector["signatureHex"]), bytes.fromhex(vector["messageHex"]),
                context=bytes.fromhex(vector["contextHex"]),
            )


@unittest.skipUnless(_mldsa is not None, "requires cryptography>=48 with ML-DSA support")
class AuthiChainRecordTests(unittest.TestCase):
    def _signed_record(self, algorithm, created="2026-01-01T00:00:00Z", valid_from="2026-01-01T00:00:00Z", valid_until=None):
        classes = {
            "ML-DSA-44": _mldsa.MLDSA44PrivateKey,
            "ML-DSA-65": _mldsa.MLDSA65PrivateKey,
            "ML-DSA-87": _mldsa.MLDSA87PrivateKey,
        }
        from cryptography.hazmat.primitives import serialization
        from authichain_verify.verifier import base58_encode, signing_bytes

        private = classes[algorithm].generate()
        public = private.public_key().public_bytes(
            serialization.Encoding.Raw, serialization.PublicFormat.Raw
        )
        issuer = "did:example:authichain-issuer"
        key_id = "urn:authichain:key:prototype-issuer:" + algorithm.lower()
        record = {
            "@context": ["https://www.w3.org/ns/credentials/v2", "https://authichain.com/protocol/v1"],
            "type": ["VerifiableCredential", "ProvenanceRecord"],
            "issuer": issuer,
            "validFrom": valid_from,
            "credentialSubject": {"id": "urn:authichain:asset:prototype-001"},
            "proof": {
                "type": AUTHICHAIN_MLDSA_PROOF_TYPE,
                "cryptosuite": algorithm,
                "created": created,
                "verificationMethod": key_id,
                "proofPurpose": "assertionMethod",
                "context": AUTHICHAIN_MLDSA_CONTEXT,
            },
        }
        if valid_until is not None:
            record["validUntil"] = valid_until
        signature = private.sign(signing_bytes(record), context=AUTHICHAIN_MLDSA_CONTEXT.encode("ascii"))
        record["proof"]["proofValue"] = "z" + base58_encode(signature)
        trusted = {key_id: {"issuer": issuer, "cryptosuite": algorithm, "publicKeyHex": public.hex()}}
        return record, trusted

    def test_all_parameter_sets_verify(self):
        for algorithm in SUPPORTED_ML_DSA_ALGORITHMS:
            with self.subTest(algorithm=algorithm):
                record, trusted = self._signed_record(algorithm)
                result = verify_mldsa_record(record, trusted, now=NOW)
                self.assertEqual(result["verdict"], "valid-unanchored")
                self.assertIs(result["checks"]["signature"], True)

    def test_tampered_record_is_rejected(self):
        record, trusted = self._signed_record("ML-DSA-44")
        record["credentialSubject"]["id"] = "urn:authichain:asset:tampered"
        result = verify_mldsa_record(record, trusted, now=NOW)
        self.assertEqual(result["verdict"], "invalid")
        self.assertIn("signature_invalid", result["reasons"])

    def test_trusted_key_is_bound_to_issuer_and_suite(self):
        record, trusted = self._signed_record("ML-DSA-44")
        trusted[record["proof"]["verificationMethod"]]["issuer"] = "did:example:other"
        result = verify_mldsa_record(record, trusted, now=NOW)
        self.assertIn("trusted_key_issuer_mismatch", result["reasons"])

    def test_future_proof_created_is_rejected(self):
        record, trusted = self._signed_record(
            "ML-DSA-44", created="2099-01-01T00:00:00Z"
        )
        result = verify_mldsa_record(record, trusted, now=NOW)
        self.assertIn("proof_created_in_future", result["reasons"])

    def test_proof_created_allows_only_five_minutes_future_skew(self):
        accepted, trusted = self._signed_record(
            "ML-DSA-44", created="2026-06-01T00:04:59Z"
        )
        self.assertEqual(
            verify_mldsa_record(accepted, trusted, now=NOW)["verdict"],
            "valid-unanchored",
        )
        rejected, trusted = self._signed_record(
            "ML-DSA-44", created="2026-06-01T00:05:01Z"
        )
        result = verify_mldsa_record(rejected, trusted, now=NOW)
        self.assertIn("proof_created_in_future", result["reasons"])

    def test_signed_timestamps_require_explicit_rfc3339_offset(self):
        record, trusted = self._signed_record(
            "ML-DSA-44", created="2026-01-01T00:00:00"
        )
        result = verify_mldsa_record(record, trusted, now=NOW)
        self.assertIn("proof_created_malformed", result["reasons"])

    def test_validity_fields_require_explicit_rfc3339_offsets(self):
        bad_from, trusted = self._signed_record(
            "ML-DSA-44", valid_from="2026-01-01T00:00:00"
        )
        self.assertIn(
            "validFrom_malformed",
            verify_mldsa_record(bad_from, trusted, now=NOW)["reasons"],
        )
        bad_until, trusted = self._signed_record(
            "ML-DSA-44", valid_until="2026-06-01T00:00:00"
        )
        self.assertIn(
            "validUntil_malformed",
            verify_mldsa_record(bad_until, trusted, now=NOW)["reasons"],
        )

    def test_hour_24_and_out_of_range_fields_are_rejected_not_rolled_over(self):
        for field, kwargs, reason in (
            ("validUntil", {"valid_until": "2026-06-01T24:00:00Z"}, "validUntil_malformed"),
            ("validFrom", {"valid_from": "2026-01-01T23:60:00Z"}, "validFrom_malformed"),
            ("created", {"created": "2026-01-01T00:00:00+24:00"}, "proof_created_malformed"),
        ):
            with self.subTest(field=field):
                record, trusted = self._signed_record("ML-DSA-44", **kwargs)
                result = verify_mldsa_record(record, trusted, now=NOW)
                self.assertEqual(result["verdict"], "invalid")
                self.assertIn(reason, result["reasons"])

    def test_utc_conversion_overflow_is_an_invalid_verdict_not_an_exception(self):
        record, trusted = self._signed_record(
            "ML-DSA-44", valid_until="9999-12-31T23:59:59-23:59"
        )
        result = verify_mldsa_record(record, trusted, now=NOW)
        self.assertEqual(result["verdict"], "invalid")
        self.assertIn("validUntil_malformed", result["reasons"])

    def test_validity_window_end_is_inclusive(self):
        at_end, trusted = self._signed_record(
            "ML-DSA-44",
            valid_from="2026-06-01T00:00:00Z",
            valid_until="2026-06-01T00:00:00Z",
        )
        self.assertEqual(
            verify_mldsa_record(at_end, trusted, now=NOW)["verdict"],
            "valid-unanchored",
        )
        expired, trusted = self._signed_record(
            "ML-DSA-44",
            valid_from="2026-01-01T00:00:00Z",
            valid_until="2026-05-31T23:59:59.999999Z",
        )
        self.assertIn(
            "expired",
            verify_mldsa_record(expired, trusted, now=NOW)["reasons"],
        )

    def test_presigning_before_valid_from_is_permitted(self):
        record, trusted = self._signed_record(
            "ML-DSA-44",
            created="2026-01-01T00:00:00Z",
            valid_from="2026-06-01T00:00:00Z",
        )
        self.assertEqual(
            verify_mldsa_record(record, trusted, now=NOW)["verdict"],
            "valid-unanchored",
        )

    def test_extra_proof_fields_are_rejected(self):
        record, trusted = self._signed_record("ML-DSA-44")
        record["proof"]["alg"] = "EdDSA"
        result = verify_mldsa_record(record, trusted, now=NOW)
        self.assertIn("proof_schema_invalid", result["reasons"])


if __name__ == "__main__":
    unittest.main()
