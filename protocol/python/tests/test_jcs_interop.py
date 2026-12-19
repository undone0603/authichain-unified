# SPDX-License-Identifier: Apache-2.0
"""Shared RFC 8785 golden vectors for the Python and Node verifiers."""
from __future__ import annotations

import json
import shutil
import subprocess
import unittest
from pathlib import Path

from authichain_verify.verifier import canonicalize

HERE = Path(__file__).resolve()
PROTOCOL_ROOT = HERE.parents[2]
VECTOR_FILE = HERE.parent / "vectors" / "jcs-cross-runtime.json"
NODE_RUNNER = PROTOCOL_ROOT / "conformance" / "jcs-vectors.mjs"


class JCSInteropTests(unittest.TestCase):
    def test_python_matches_shared_rfc8785_vectors_and_node(self):
        corpus = json.loads(VECTOR_FILE.read_text(encoding="utf-8"))
        for vector in corpus["vectors"]:
            with self.subTest(vector=vector["id"]):
                if vector.get("error"):
                    with self.assertRaises(ValueError):
                        canonicalize(vector["input"])
                else:
                    self.assertEqual(canonicalize(vector["input"]), vector["expected"])

        node = shutil.which("node")
        if node is None:
            self.skipTest("Node.js is required for cross-runtime canonicalization checks")
        result = subprocess.run(
            [node, str(NODE_RUNNER), str(VECTOR_FILE)],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("RFC 8785 vectors passed in Node", result.stdout)


if __name__ == "__main__":
    unittest.main()
