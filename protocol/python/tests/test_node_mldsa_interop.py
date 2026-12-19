# SPDX-License-Identifier: Apache-2.0
"""Cross-runtime ML-DSA known-answer verification with Node/OpenSSL."""
from __future__ import annotations

import shutil
import subprocess
import unittest
from pathlib import Path

HERE = Path(__file__).resolve()
PROTOCOL_ROOT = HERE.parents[2]
VECTOR_FILE = HERE.parent / "vectors" / "wycheproof_mldsa_verify_subset.json"
NODE_RUNNER = PROTOCOL_ROOT / "conformance" / "mldsa-vectors.mjs"


class NodeMLDSAInteropTests(unittest.TestCase):
    def test_c2sp_wycheproof_vectors_verify_in_node_crypto(self):
        node = shutil.which("node")
        if node is None:
            self.skipTest("Node.js is required for cross-runtime ML-DSA checks")
        result = subprocess.run(
            [node, str(NODE_RUNNER), str(VECTOR_FILE)],
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        if result.stdout.startswith("SKIP "):
            self.skipTest(result.stdout.strip())
        self.assertIn("15/15 C2SP/Wycheproof ML-DSA vectors passed in Node", result.stdout)


if __name__ == "__main__":
    unittest.main()
