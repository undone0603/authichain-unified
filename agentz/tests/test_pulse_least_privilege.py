"""Unit tests for PulseAgent least-privilege Supabase check and live Cloudflare health URL."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from agentz.core.pulse import (
    DEFAULT_HEALTH_URL,
    DEFAULT_TIMEOUT_SECONDS,
    PulseAgent,
)


def _mock_response(status_code: int, content_type: str = "application/json", json_body=None):
    resp = MagicMock(status_code=status_code)
    resp.headers = {"Content-Type": content_type}
    if json_body is not None:
        resp.json.return_value = json_body
    return resp


class TestPulseLeastPrivilege(unittest.TestCase):
    def test_supabase_missing_when_only_service_role_key_present(self):
        def _fake_get(key, required=False):
            return {
                "supabase_url": "https://example.supabase.co",
                "supabase_service_key": "must-never-be-used",
            }.get(key)

        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("agentz.core.credentials.get", side_effect=_fake_get),
            patch("agentz.core.pulse.httpx.get", return_value=_mock_response(200, json_body={"ok": True})) as mock_http,
        ):
            health = PulseAgent(log_dir=tmp).check_deep_health()

        self.assertEqual(health["supabase"], "missing_keys")
        self.assertEqual(health["infrastructure"], "ok")
        self.assertEqual(mock_http.call_count, 1)
        self.assertEqual(mock_http.call_args.args[0], DEFAULT_HEALTH_URL)

    def test_supabase_uses_anon_key_with_bounded_timeout(self):
        def _fake_get(key, required=False):
            return {
                "supabase_url": "https://example.supabase.co/",
                "supabase_anon": "anon-test-key",
                "supabase_service_key": "must-never-be-used",
            }.get(key)

        calls = []

        def _fake_http(url, headers=None, timeout=None):
            calls.append((url, headers, timeout))
            if "supabase.co" in url:
                return _mock_response(200)
            return _mock_response(200, json_body={"ok": True})

        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("agentz.core.credentials.get", side_effect=_fake_get),
            patch("agentz.core.pulse.httpx.get", side_effect=_fake_http),
        ):
            health = PulseAgent(log_dir=tmp).check_deep_health()

        self.assertEqual(health["supabase"], "ok")
        self.assertEqual(health["infrastructure"], "ok")
        self.assertEqual(
            calls[0],
            ("https://example.supabase.co/rest/v1/", {"apikey": "anon-test-key"}, DEFAULT_TIMEOUT_SECONDS),
        )
        self.assertEqual(calls[1][0], DEFAULT_HEALTH_URL)
        self.assertEqual(calls[1][2], DEFAULT_TIMEOUT_SECONDS)

    def test_infrastructure_health_cases_and_no_obsolete_vercel_css(self):
        self.assertNotIn("index-BRxg5LyC.css", DEFAULT_HEALTH_URL)
        self.assertEqual(DEFAULT_HEALTH_URL, "https://authichain.com/api/x402/health")

        cases = [
            (_mock_response(200, "application/json", {"ok": True}), "ok"),
            (_mock_response(200, "text/html; charset=utf-8"), "error_framework_preset"),
            (_mock_response(404, "application/json"), "error_http_404"),
            (_mock_response(200, "application/json", {"ok": False}), "error_unhealthy_payload"),
        ]
        for resp, expected in cases:
            with (
                tempfile.TemporaryDirectory() as tmp,
                patch("agentz.core.credentials.get", return_value=None),
                patch("agentz.core.pulse.httpx.get", return_value=resp),
            ):
                health = PulseAgent(log_dir=tmp).check_deep_health()
            self.assertEqual(health["infrastructure"], expected)

    def test_emit_records_least_privilege_and_non_self_certification(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("agentz.core.credentials.get", return_value=None),
            patch("agentz.core.pulse.httpx.get", return_value=_mock_response(200, json_body={"ok": True})),
        ):
            ok = PulseAgent(log_dir=tmp).emit()
            data = json.loads((Path(tmp) / "heartbeat.json").read_text(encoding="utf-8"))

        self.assertTrue(ok)
        self.assertIs(data["service_role_used"], False)
        self.assertIs(data["independent_verification"], False)
        self.assertEqual(data["deep_health"]["infrastructure"], "ok")


if __name__ == "__main__":
    unittest.main()
