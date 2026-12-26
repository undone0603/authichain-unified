from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts" / "evidence_provenance"))
from shadow_pilot import SCHEMA, compare, load_input


class ShadowPilotTests(unittest.TestCase):
    def setUp(self):
        self.base = {
            "schema": SCHEMA, "run_id": "baseline-1", "case_id": "CASE-1",
            "decision": "HOLD", "evidence_manifest_sha256": None,
            "provenance_register_sha256": None, "findings": ["missing primary source"]
        }
        self.shadow = {**self.base, "run_id": "shadow-1", "findings": ["missing primary source", "custody gap"]}

    def test_comparison_reports_differences_without_promotion(self):
        result = compare(self.base, self.shadow)
        self.assertEqual(result["status"], "SHADOW_ONLY")
        self.assertEqual(result["difference_count"], 1)
        self.assertFalse(result["live_decision_changed"])
        self.assertEqual(result["promotion"], "PROHIBITED_BY_SHADOW_RUNNER")
        self.assertEqual(result["independent_review"], "REQUIRED")

    def test_same_run_id_rejected(self):
        same = {**self.shadow, "run_id": self.base["run_id"]}
        with self.assertRaisesRegex(ValueError, "run_id values must differ"):
            compare(self.base, same)

    def test_case_mismatch_rejected(self):
        other = {**self.shadow, "case_id": "OTHER"}
        with self.assertRaisesRegex(ValueError, "case_id"):
            compare(self.base, other)

    def test_invalid_digest_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "input.json"
            import json
            bad = {**self.base, "evidence_manifest_sha256": "not-a-hash"}
            path.write_text(json.dumps(bad), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                load_input(path, "baseline")


if __name__ == "__main__":
    unittest.main()
