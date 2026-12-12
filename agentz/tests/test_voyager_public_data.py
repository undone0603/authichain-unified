"""Offline tests for the read-only Voyager public-data evidence collector."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from agentz import voyager_public_data as voyager


SAMPLE = (
    b"NASA/JPL Horizons\nTarget body name: Voyager 1\n"
    b"$$SOE\n 2026-Nov-28 00:00 173.2 21.4 1440.9\n$$EOE\n"
)


class VoyagerPublicDataTests(unittest.TestCase):
    def test_collect_writes_hash_bound_bundle_and_verify_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(voyager, "_fetch", return_value=(SAMPLE, 200, voyager.API_URL)) as fetch:
                result = voyager.collect(Path(tmp), "2026-11-28", days=1)
            self.assertTrue(result["collection_complete"])
            self.assertEqual(fetch.call_count, 2)
            bundle = Path(result["bundle_path"])
            self.assertTrue((bundle / "manifest.json").is_file())
            self.assertTrue((bundle / "SHA256SUMS").is_file())
            self.assertTrue((bundle / "voyager_public_data.py").is_file())
            receipt = json.loads((bundle / "review-receipt.template.json").read_text())
            self.assertEqual(receipt["status"], "uncompleted_template")
            self.assertIsNone(receipt["reviewer"])
            manifest = json.loads((bundle / "manifest.json").read_text())
            self.assertFalse(manifest["collection"]["spacecraft_contact_attempted"])
            self.assertFalse(manifest["collection"]["spacecraft_commands_sent"])
            self.assertEqual({x["target"] for x in manifest["results"]}, {"voyager1", "voyager2"})
            checked = voyager.verify(bundle)
            self.assertTrue(checked["verified"])
            self.assertTrue(checked["collection_complete"])
            self.assertEqual(checked["raw_responses_verified"], 2)

    def test_verify_detects_tampered_raw_response(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(voyager, "_fetch", return_value=(SAMPLE, 200, voyager.API_URL)):
                result = voyager.collect(Path(tmp), "2026-11-28")
            bundle = Path(result["bundle_path"])
            (bundle / "voyager1.horizons.txt").write_bytes(SAMPLE + b"tampered")
            with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                voyager.verify(bundle)

    def test_partial_collection_is_integrity_verifiable_but_not_complete(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(
                voyager, "_fetch",
                side_effect=[(SAMPLE, 200, voyager.API_URL), TimeoutError("offline")],
            ):
                result = voyager.collect(Path(tmp), "2026-11-28")
            self.assertFalse(result["collection_complete"])
            checked = voyager.verify(Path(result["bundle_path"]))
            self.assertTrue(checked["verified"])
            self.assertFalse(checked["collection_complete"])
            self.assertEqual(checked["raw_responses_verified"], 1)

    def test_rejects_invalid_date_range_and_timeout(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                voyager.collect(Path(tmp), "not-a-date")
            with self.assertRaises(ValueError):
                voyager.collect(Path(tmp), "2026-11-28", days=31)
            with self.assertRaises(ValueError):
                voyager.collect(Path(tmp), "2026-11-28", timeout=0)

    def test_checksum_manifest_rejects_path_traversal(self):
        with tempfile.TemporaryDirectory() as tmp:
            bundle = Path(tmp)
            (bundle / "manifest.json").write_text('{"schema":"authichain.space-evidence.v1","results":[]}')
            (bundle / "SHA256SUMS").write_text("0" * 64 + "  ../outside\n")
            with self.assertRaisesRegex(ValueError, "invalid SHA256SUMS"):
                voyager.verify(bundle)


if __name__ == "__main__":
    unittest.main()
