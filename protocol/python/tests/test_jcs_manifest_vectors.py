# SPDX-License-Identifier: Apache-2.0
"""Cross-language verification of protocol/conformance/jcs-manifest-vectors.json."""

import json
import unittest
from pathlib import Path

from authichain_verify import canonicalize, sha256_hex

VECTORS_PATH = Path(__file__).resolve().parents[2] / "conformance" / "jcs-manifest-vectors.json"
PACKET = json.loads(VECTORS_PATH.read_text(encoding="utf-8"))


class JcsManifestVectors(unittest.TestCase):
    def test_all_13_normative_vectors_match(self):
        results = {}
        self.assertEqual(len(PACKET["vectors"]), 13)
        for vector in PACKET["vectors"]:
            with self.subTest(vector=vector["id"]):
                parsed = json.loads(vector["rawJson"])
                canon = canonicalize(parsed)
                self.assertEqual(canon, vector["canonicalUtf8"])
                raw_bytes = canon.encode("utf-8")
                self.assertEqual(len(raw_bytes), vector["bytes"])
                digest = "sha256:" + sha256_hex(raw_bytes)
                self.assertEqual(digest, vector["digest"])
                results[vector["id"]] = (raw_bytes, digest)

        for a, b in PACKET["semanticPairs"]["equal"]:
            self.assertEqual(results[a][1], results[b][1])
            self.assertEqual(results[a][0], results[b][0])
        for a, b in PACKET["semanticPairs"]["notEqual"]:
            self.assertNotEqual(results[a][1], results[b][1])
            self.assertNotEqual(results[a][0], results[b][0])

    def test_es6_number_serialization_edge_cases(self):
        cases = [
            (-0.0, "0"),
            (0.0, "0"),
            (1.0, "1"),
            (1e20, "100000000000000000000"),
            (1e21, "1e+21"),
            (1e-5, "0.00001"),
            (1e-6, "0.000001"),
            (1e-7, "1e-7"),
            (1.5e-7, "1.5e-7"),
            (-1e-6, "-0.000001"),
        ]
        for value, expected in cases:
            with self.subTest(value=value):
                self.assertEqual(canonicalize(value), expected)


if __name__ == "__main__":
    unittest.main()
