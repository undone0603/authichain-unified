import json
from pathlib import Path
import tempfile
import unittest
from urllib.error import HTTPError
from io import BytesIO
from unittest.mock import patch

from PIL import Image

from agentz.visuals import authichain_sealed_sticky_v2 as sticky
from agentz.visuals import qron_hybrid_squinthint as hybrid


class StickyTests(unittest.TestCase):
    def test_http_200_is_live_but_5200_is_not(self):
        result = sticky.build_sticky(
            "authichain.com",
            {
                "/jwks": "HTTP 200",
                "/health": "HTTP 5200",
                "/invalid": "HTTP 200 invalid JWKS",
            },
            observed_at="2027-01-01T00:00:00Z",
        )
        self.assertIn("jwks (200)", result["text_card"])
        self.assertIn("health (5200)", result["text_card"])
        self.assertIn("invalid (200 invalid JWKS)", result["text_card"])
        lines = result["text_card"].splitlines()
        self.assertTrue(any("Live" in line and "jwks" in line for line in lines))
        self.assertTrue(any("Catch" in line and "health" in line for line in lines))
        self.assertTrue(any("Catch" in line and "invalid" in line for line in lines))

    def test_canonical_payload_is_deterministic(self):
        result = sticky.build_sticky(
            "authichain.com",
            {"/jwks": "HTTP 200"},
            observed_at="2027-01-01T00:00:00Z",
        )
        canonical = sticky.canonical_json(result["payload"])
        self.assertEqual(canonical, result["canonical_json"])
        self.assertEqual(len(result["sha256"]), 64)
        self.assertNotIn("artifact_metadata", result)

    def test_jwks_probe_requires_json_key_set_and_does_not_follow_redirects(self):
        class FakeResponse:
            status = 200
            headers = {"Content-Type": "application/json"}

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return None

            def geturl(self):
                return sticky.JWKS_URL

            def read(self, limit):
                return json.dumps({"keys": [{"kty": "OKP", "kid": "issuer-1"}]}).encode()

        class FakeOpener:
            def open(self, request, timeout):
                self.request = request
                self.timeout = timeout
                return FakeResponse()

        opener = FakeOpener()
        with patch.object(sticky, "build_opener", return_value=opener):
            probe = sticky.probe_live_jwks()
        self.assertEqual(probe["status"], "HTTP 200")
        self.assertTrue(probe["valid_jwks"])
        self.assertEqual(opener.request.full_url, sticky.JWKS_URL)
        self.assertEqual(opener.timeout, 8.0)

    def test_jwks_probe_reports_redirect_without_following_it(self):
        class RedirectOpener:
            def open(self, request, timeout):
                raise HTTPError(
                    request.full_url,
                    302,
                    "Found",
                    {"Location": "https://example.net/redirect"},
                    BytesIO(b""),
                )

        with patch.object(sticky, "build_opener", return_value=RedirectOpener()):
            probe = sticky.probe_live_jwks()
        self.assertEqual(probe, {"status": "HTTP 302", "valid_jwks": False})

    def test_sticky_target_must_be_a_dns_hostname(self):
        with self.assertRaisesRegex(ValueError, "DNS hostname"):
            sticky.build_sticky("https://example.com/path", {})

    def test_signed_sticky_requires_explicit_timestamp_and_has_deterministic_metadata(self):
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

        private_key = Ed25519PrivateKey.generate()
        pem = private_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        with tempfile.TemporaryDirectory() as temp:
            key_path = Path(temp) / "signing-key.pem"
            key_path.write_bytes(pem)
            with self.assertRaisesRegex(ValueError, "explicit observed_at"):
                sticky.build_sticky("authichain.com", {}, key_pem_path=str(key_path))

            first = sticky.build_sticky(
                "authichain.com",
                {},
                key_pem_path=str(key_path),
                observed_at="2027-01-01T00:00:00Z",
            )
            second = sticky.build_sticky(
                "authichain.com",
                {},
                key_pem_path=str(key_path),
                observed_at="2027-01-01T00:00:00Z",
            )
        self.assertEqual(first["sha256"], second["sha256"])
        self.assertEqual(first["signature"], second["signature"])
        self.assertEqual(first["artifact_metadata"], second["artifact_metadata"])
        self.assertEqual(first["artifact_metadata"]["created_at"], "2027-01-01T00:00:00Z")


class HybridTests(unittest.TestCase):
    def test_invalid_url_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaisesRegex(ValueError, "absolute HTTP"):
                hybrid.generate_qron_hybrid_seal(
                    url="not-a-url",
                    out_path=str(Path(temp) / "seal.png"),
                )

    def test_valid_url_creates_png(self):
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp) / "seal.png"
            result = hybrid.generate_qron_hybrid_seal(
                url="https://authichain.com/.well-known/jwks.json",
                out_path=str(out),
                canvas_size=840,
            )
            self.assertTrue(out.exists())
            self.assertEqual(result["url"], "https://authichain.com/.well-known/jwks.json")
            self.assertEqual(
                result["decoder_results"],
                {
                    "opencv.QRCodeDetector": result["url"],
                    "zxing-cpp": result["url"],
                },
            )
            self.assertTrue(result["verified_match"])
            self.assertGreaterEqual(result["module_pixels"], hybrid.MIN_MODULE_PX)
            self.assertGreaterEqual(result["contrast_ratio"], hybrid.MIN_QR_CONTRAST_RATIO)

    def test_independent_decoders_handle_camera_like_rotation_and_crop(self):
        target = "https://authichain.com/.well-known/jwks.json"
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "seal.png"
            result = hybrid.generate_qron_hybrid_seal(target, str(path))
            image = Image.open(path).convert("RGB")
            left, top, right, bottom = result["qr_bounds"]

            qr_crop = image.crop((left + 36, top + 36, right - 36, bottom - 36))
            rotated_crop = qr_crop.rotate(
                4,
                resample=Image.Resampling.BICUBIC,
                expand=True,
                fillcolor=(255, 255, 255),
            )
            for label, candidate in (("cropped", qr_crop), ("rotated", rotated_crop)):
                with self.subTest(condition=label):
                    self.assertEqual(
                        hybrid.decode_qr_independently(candidate),
                        {
                            "opencv.QRCodeDetector": target,
                            "zxing-cpp": target,
                        },
                    )

    def test_rejects_insufficient_module_size_before_saving(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "too-small.png"
            long_url = "https://authichain.com/" + ("x" * 1000)
            with self.assertRaisesRegex(ValueError, "modules would be too small"):
                hybrid.generate_qron_hybrid_seal(long_url, str(output))
            self.assertFalse(output.exists())

    def test_decoder_disagreement_prevents_saving_artifact(self):
        target = "https://authichain.com/.well-known/jwks.json"
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "unverified.png"
            with patch.object(
                hybrid,
                "decode_qr_independently",
                return_value={
                    "opencv.QRCodeDetector": target,
                    "zxing-cpp": None,
                },
            ):
                with self.assertRaisesRegex(RuntimeError, "decoders did not agree"):
                    hybrid.generate_qron_hybrid_seal(target, str(output))
            self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
