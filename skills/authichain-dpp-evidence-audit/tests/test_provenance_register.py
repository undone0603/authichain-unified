from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts" / "evidence_provenance"))
from provenance_register import SCHEMA, append_event, validate_register


class ProvenanceRegisterTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.register_path = self.root / "register.json"
        self.event_path = self.root / "event.json"
        self.register = {
            "schema": SCHEMA,
            "case_id": "CASE-1",
            "artifacts": [{
                "artifact_id": "A-1", "artifact_type": "physical_original",
                "original_or_derivative": "original", "capture_status": "not_captured", "sha256": None
            }],
            "sources": [{
                "source_id": "S-1", "title": "Letter", "source_type": "correspondence",
                "uri": "https://example.org/letter", "capture_status": "metadata_only", "sha256": None
            }],
            "claims": [{
                "claim_id": "CL-1", "statement": "The letter reports possession.",
                "claim_type": "source_assertion", "status": "supported",
                "source_ids": ["S-1"], "artifact_ids": ["A-1"], "asserted_by": "researcher"
            }],
            "custody_events": []
        }
        self.register_path.write_text(json.dumps(self.register), encoding="utf-8")
        self.event = {
            "event_id": "E-1", "artifact_ids": ["A-1"], "event_time": None,
            "from_custodian": None, "to_custodian": "Archive",
            "event_type": "custody_reported", "basis_source_ids": ["S-1"],
            "recorded_at": "2026-12-23T00:00:00Z", "recorded_by": "researcher"
        }
        self.event_path.write_text(json.dumps(self.event), encoding="utf-8")

    def tearDown(self):
        self.temp.cleanup()

    def test_valid_register(self):
        self.assertEqual(validate_register(self.register), [])

    def test_unknown_source_reference_fails(self):
        bad = json.loads(json.dumps(self.register))
        bad["claims"][0]["source_ids"] = ["missing"]
        self.assertTrue(any("unknown source_id" in x for x in validate_register(bad)))

    def test_independent_review_cannot_self_certify(self):
        bad = json.loads(json.dumps(self.register))
        bad["claims"][0].update(status="independently_verified", independent_reviewer="researcher")
        self.assertTrue(any("reviewer must differ" in x for x in validate_register(bad)))

    def test_append_event_and_reject_duplicate(self):
        result = append_event(self.register_path, self.event_path)
        self.assertEqual(result["status"], "appended")
        with self.assertRaisesRegex(ValueError, "duplicate rejected"):
            append_event(self.register_path, self.event_path)

    def test_append_rejects_unknown_artifact(self):
        bad = dict(self.event)
        bad["event_id"] = "E-2"
        bad["artifact_ids"] = ["missing"]
        self.event_path.write_text(json.dumps(bad), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "unknown artifact_id"):
            append_event(self.register_path, self.event_path)


if __name__ == "__main__":
    unittest.main()
