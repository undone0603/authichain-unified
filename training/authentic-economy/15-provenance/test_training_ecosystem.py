"""Tests verifying training/authentic-economy/ structure, 21-field schema, paths, hashes, and secret hygiene."""
from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import validate_training_ecosystem as val  # noqa: E402


class TestAuthenticEconomyTrainingPlatform(unittest.TestCase):
    def test_validator_passes_with_zero_errors(self):
        result = val.validate_all(check_report_exists=True)
        self.assertTrue(result["ok"], f"validation errors: {result['errors']}")
        self.assertEqual(result["records"], 15)
        self.assertGreaterEqual(result["checksummed_files"], 18)

    def test_curriculum_json_lists_ten_tracks_and_fifteen_labs(self):
        data = json.loads((val.TRAINING_ROOT / "00-foundations" / "curriculum.json").read_text(encoding="utf-8"))
        self.assertEqual(len(data["tracks"]), 10)
        self.assertEqual(data["practical_lab_scenarios"], 15)
        self.assertFalse(data["capstone"]["real_spend_required"])
        self.assertFalse(data["independent_verification"])

    def test_manifest_notices_and_unsigned_status(self):
        manifest = json.loads(val.MANIFEST_PATH.read_text(encoding="utf-8"))
        self.assertIn("Zachary Kietzman", manifest["required_notice"])
        self.assertIn("do NOT prove ownership", manifest["integrity_vs_rights_notice"])
        self.assertFalse(manifest["independent_verification"])
        self.assertIsNone(manifest["author_signature"])

    def test_all_seven_lab_guides_exist(self):
        labs = sorted(p.name for p in (val.TRAINING_ROOT / "REPRODUCIBLE-LABS").glob("LAB-*.md"))
        self.assertEqual(len(labs), 7, f"expected 7 lab guides covering 15 scenarios, got {labs}")


if __name__ == "__main__":
    unittest.main()
