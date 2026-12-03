from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from evidence_manifest import SCHEMA, create_manifest, verify_manifest


class EvidenceManifestTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.base = Path(self.temporary.name)
        self.evidence = self.base / "evidence"
        self.evidence.mkdir()
        (self.evidence / "01-source.md").write_text("manufacturer source capture\n", encoding="utf-8")
        (self.evidence / "sources.json").write_text(
            json.dumps([{"source_url": "https://example.org/spec", "evidence_file": "01-source.md"}]),
            encoding="utf-8",
        )
        self.manifest = self.base / "evidence-manifest.json"

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def test_create_and_verify_round_trip(self) -> None:
        manifest = create_manifest(self.evidence, self.manifest)
        self.assertEqual(manifest["schema"], SCHEMA)
        self.assertEqual(len(manifest["files"]), 2)
        result = verify_manifest(self.evidence, self.manifest)
        self.assertEqual(result["status"], "verified")
        self.assertEqual(result["checked_files"], 2)

    def test_detects_tampered_capture(self) -> None:
        create_manifest(self.evidence, self.manifest)
        (self.evidence / "01-source.md").write_text("altered after capture\n", encoding="utf-8")
        result = verify_manifest(self.evidence, self.manifest)
        self.assertEqual(result["status"], "failed")
        self.assertEqual([row["path"] for row in result["mismatched"]], ["01-source.md"])

    def test_detects_unlisted_file(self) -> None:
        create_manifest(self.evidence, self.manifest)
        (self.evidence / "late-added.md").write_text("not in manifest\n", encoding="utf-8")
        result = verify_manifest(self.evidence, self.manifest)
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["unexpected"], ["late-added.md"])

    def test_rejects_path_traversal(self) -> None:
        self.manifest.write_text(json.dumps({
            "schema": SCHEMA,
            "files": [{"path": "../outside.txt", "bytes": 1, "sha256": "0" * 64}],
        }), encoding="utf-8")
        result = verify_manifest(self.evidence, self.manifest)
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["unsafe_paths"], ["../outside.txt"])

    def test_create_rejects_symlink(self) -> None:
        outside = self.base / "outside.txt"
        outside.write_text("private boundary\n", encoding="utf-8")
        link = self.evidence / "linked.txt"
        try:
            link.symlink_to(outside)
        except (OSError, NotImplementedError):
            self.skipTest("symlink creation is not supported in this environment")
        with self.assertRaises(ValueError):
            create_manifest(self.evidence, self.manifest)


if __name__ == "__main__":
    unittest.main()
