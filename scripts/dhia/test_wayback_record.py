import json, tempfile, unittest
from pathlib import Path
from wayback_record import evaluate

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / "record.json"

class WaybackRecordTests(unittest.TestCase):
    def load(self):
        return json.loads(FIXTURE.read_text(encoding="utf-8"))

    def run_record(self, record):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "record.json"
            path.write_text(json.dumps(record), encoding="utf-8")
            return evaluate(path)

    def test_real_packet_passes_integrity_but_not_acceptance(self):
        result = evaluate(FIXTURE)
        self.assertEqual(result["status"], "evidence_packet_valid")
        self.assertEqual(result["outcome"], "supported_by_publisher_reports")
        self.assertEqual(result["author_attribution"], "publisher_attributed_only")
        self.assertEqual(result["independent_custody"], "not_established")
        self.assertEqual(result["independent_reproduction"], "not_established")
        self.assertEqual(result["acceptance"], "blocked")

    def test_current_day_archive_is_not_overclaimed(self):
        self.assertEqual(evaluate(FIXTURE)["current_day_archive"], "nearest_capture_only")

    def test_archive_url_timestamp_mismatch_fails(self):
        record = self.load()
        record["archive_capture"]["archive_url"] = record["archive_capture"]["archive_url"].replace("20161206185500","20161206185501")
        self.assertIn("archive_url_timestamp_mismatch", self.run_record(record)["errors"])

    def test_capture_before_publication_fails(self):
        record = self.load()
        record["archive_capture"]["timestamp"] = "20161205185500"
        record["archive_capture"]["archive_url"] = record["archive_capture"]["archive_url"].replace("20161206185500","20161205185500")
        self.assertIn("capture_precedes_publication", self.run_record(record)["errors"])

    def test_future_capture_fails(self):
        record = self.load()
        record["archive_capture"]["timestamp"] = "20271206185500"
        record["archive_capture"]["archive_url"] = record["archive_capture"]["archive_url"].replace("20161206185500","20271206185500")
        self.assertIn("capture_after_observation_date", self.run_record(record)["errors"])

    def test_non_200_capture_fails(self):
        record = self.load(); record["archive_capture"]["status"] = 503
        self.assertIn("capture_not_http_200", self.run_record(record)["errors"])

    def test_non_exact_timestamp_fails(self):
        record = self.load(); record["archive_capture"]["exact_timestamp_match"] = False
        self.assertIn("capture_timestamp_not_exact", self.run_record(record)["errors"])

    def test_excerpt_tampering_fails(self):
        record = self.load(); record["sources"][0]["excerpt"] += " forged"
        self.assertTrue(any("excerpt_hash_mismatch" in e for e in self.run_record(record)["errors"]))

    def test_original_url_mismatch_fails(self):
        record = self.load(); record["archive_capture"]["original_url"] = "https://example.org/forged"
        self.assertIn("original_url_mismatch", self.run_record(record)["errors"])

    def test_empty_source_inventory_fails_closed(self):
        record = self.load(); record["sources"] = []
        result = self.run_record(record)
        self.assertIn("source_inventory_empty", result["errors"])
        self.assertEqual(result["outcome"], "unverified_or_scope_mismatch")

    def test_metric_scope_mismatch_does_not_support_outcome(self):
        record = self.load()
        record["outcome_sources"] = [{"source_id":"S2","metric_scope":"hourly_24_7_carbon_free_energy","published_date":"2021-04-20"}]
        self.assertEqual(self.run_record(record)["outcome"], "unverified_or_scope_mismatch")

    def test_missing_outcome_evidence_is_unverified(self):
        record = self.load(); record["outcome_sources"] = []
        self.assertEqual(self.run_record(record)["outcome"], "unverified_or_scope_mismatch")

    def test_outcome_source_before_deadline_does_not_support(self):
        record = self.load()
        record["outcome_sources"] = [{"source_id":"S2","metric_scope":"global_annual_renewable_energy_matching","published_date":"2016-12-01"}]
        self.assertEqual(self.run_record(record)["outcome"], "unverified_or_scope_mismatch")

    def test_unreferenced_outcome_source_fails(self):
        record = self.load()
        record["outcome_sources"] = [record["outcome_sources"][0]]
        record["outcome_sources"][0]["source_id"] = "UNKNOWN"
        result = self.run_record(record)
        self.assertIn("outcome_source_reference_missing", result["errors"])
        self.assertEqual(result["outcome"], "unverified_or_scope_mismatch")

    def test_current_archive_metadata_timestamp_mismatch_fails(self):
        record = self.load(); record["sources"][3]["archive_timestamp"] = "20261130015711"
        self.assertIn("source_3:archive_metadata_mismatch", self.run_record(record)["errors"])

    def test_boolean_independence_claims_cannot_self_certify(self):
        record = self.load()
        record["independence"]["independent_custody_receipt"] = True
        record["independence"]["independent_verifier_receipt"] = True
        result = self.run_record(record)
        self.assertEqual(result["independent_custody"], "not_established")
        self.assertEqual(result["independent_reproduction"], "not_established")
        self.assertEqual(result["acceptance"], "blocked")

if __name__ == "__main__":
    unittest.main()
