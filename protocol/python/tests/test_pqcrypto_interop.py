# SPDX-License-Identifier: Apache-2.0
"""Cross-provider ML-DSA checks using the independent pqcrypto implementation.

Install the optional test extra with: pip install -e ".[interop]"
"""
from __future__ import annotations

import json
import unittest
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import mldsa

from authichain_verify.pq_mldsa import (
    AUTHICHAIN_MLDSA_CONTEXT,
    SUPPORTED_ML_DSA_ALGORITHMS,
    verify_ml_dsa_signature,
)

try:
    from pqcrypto.sign import ml_dsa_44, ml_dsa_65, ml_dsa_87
except ImportError:  # optional test-only provider
    ml_dsa_44 = ml_dsa_65 = ml_dsa_87 = None

PROVIDERS = {
    "ML-DSA-44": (ml_dsa_44, mldsa.MLDSA44PrivateKey),
    "ML-DSA-65": (ml_dsa_65, mldsa.MLDSA65PrivateKey),
    "ML-DSA-87": (ml_dsa_87, mldsa.MLDSA87PrivateKey),
}
VECTORS = Path(__file__).parent / "vectors" / "wycheproof_mldsa_verify_subset.json"
CONTEXT = AUTHICHAIN_MLDSA_CONTEXT.encode("ascii")


@unittest.skipUnless(ml_dsa_44 is not None, "install protocol/python[interop] for pqcrypto")
class PQCryptoSecondProviderTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.vectors = json.loads(VECTORS.read_text(encoding="utf-8"))["vectors"]

    def test_c2sp_wycheproof_vectors_verify_with_second_provider(self):
        for vector in self.vectors:
            provider, _ = PROVIDERS[vector["algorithm"]]
            public_key = bytes.fromhex(vector["publicKeyHex"])
            signature = bytes.fromhex(vector["signatureHex"])
            message = bytes.fromhex(vector["messageHex"])
            context = bytes.fromhex(vector["contextHex"])
            try:
                provider.verify(public_key, message, signature, context)
                actual = True
            except Exception:
                actual = False
            self.assertEqual(
                actual,
                vector["expected"] == "valid",
                f"{vector['algorithm']} tcId={vector['tcId']} {vector['comment']}",
            )

    def test_cryptography_signatures_verify_with_pqcrypto(self):
        for algorithm in SUPPORTED_ML_DSA_ALGORITHMS:
            provider, private_class = PROVIDERS[algorithm]
            with self.subTest(algorithm=algorithm):
                private_key = private_class.generate()
                public_key = private_key.public_key().public_bytes(
                    serialization.Encoding.Raw,
                    serialization.PublicFormat.Raw,
                )
                message = b"AuthiChain cross-provider signature test"
                signature = private_key.sign(message, context=CONTEXT)
                self.assertIsNone(provider.verify(public_key, message, signature, CONTEXT))
                with self.assertRaises(Exception):
                    provider.verify(public_key, message + b"!", signature, CONTEXT)

    def test_pqcrypto_signatures_verify_with_cryptography(self):
        for algorithm in SUPPORTED_ML_DSA_ALGORITHMS:
            provider, _ = PROVIDERS[algorithm]
            with self.subTest(algorithm=algorithm):
                public_key, secret_key = provider.keygen()
                message = b"AuthiChain reverse cross-provider signature test"
                signature = provider.sign(secret_key, message, CONTEXT)
                self.assertTrue(
                    verify_ml_dsa_signature(
                        algorithm, public_key, signature, message, context=CONTEXT
                    )
                )
                self.assertFalse(
                    verify_ml_dsa_signature(
                        algorithm, public_key, signature, message + b"!", context=CONTEXT
                    )
                )


if __name__ == "__main__":
    unittest.main()
