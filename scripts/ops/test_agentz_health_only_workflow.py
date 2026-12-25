#!/usr/bin/env python3
"""Offline contract tests for the self-hosted AgentZ health workflow.

No network, repository secrets, external services, or third-party packages are
used. The test extracts and executes the exact Python probe embedded in the
workflow while replacing only urllib's opener with a deterministic fake.
"""

from __future__ import annotations

import io
import os
import re
import sys
import textwrap
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github" / "workflows" / "agentz-health-only-self-hosted.yml"
EXPECTED_URL = "https://claw.authichain.com/health/agentz"
TEST_BEARER = "offline-test-bearer-do-not-use"


def embedded_python() -> str:
    """Return the actual Python heredoc from the Actions workflow."""
    source = WORKFLOW.read_text(encoding="utf-8")
    match = re.search(
        r"(?m)^ {10}python3 - <<'PY'\n(?P<body>.*?)^ {10}PY\s*$",
        source,
        flags=re.DOTALL,
    )
    if not match:
        raise AssertionError("Could not locate workflow Python heredoc")
    return textwrap.dedent(match.group("body"))


class FakeResponse:
    def __init__(self, status: int, body: bytes):
        self.status = status
        self._body = body

    def __enter__(self) -> "FakeResponse":
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def read(self, limit: int = -1) -> bytes:
        return self._body[:limit]


class FakeOpener:
    def __init__(self, response: FakeResponse | None = None, error: Exception | None = None):
        self.response = response
        self.error = error
        self.calls: list[tuple[object, int]] = []

    def open(self, request: object, timeout: int) -> FakeResponse:
        self.calls.append((request, timeout))
        if self.error is not None:
            raise self.error
        assert self.response is not None
        return self.response


class WorkflowProbeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.code = embedded_python()

    def execute_probe(
        self,
        *,
        status: int = 200,
        body: bytes | None = None,
        transport_error: Exception | None = None,
    ) -> tuple[int, str, FakeOpener, tuple[object, ...]]:
        if body is None:
            body = b'{"service":"agentz","state":"healthy","upstream_status":200}'

        response = FakeResponse(status, body)
        error: Exception | None = transport_error
        if status != 200 and error is None:
            error = urllib.error.HTTPError(
                EXPECTED_URL,
                status,
                "simulated offline HTTP response",
                {"Location": "https://login.example.invalid/"} if 300 <= status < 400 else {},
                io.BytesIO(body),
            )
        opener = FakeOpener(response=response, error=error)
        built_with: list[object] = []

        def fake_build_opener(*handlers: object) -> FakeOpener:
            built_with.extend(handlers)
            return opener

        stdout = io.StringIO()
        exit_code = 0
        with patch.dict(os.environ, {"CLAW_HEALTH_BEARER": TEST_BEARER}), patch(
            "urllib.request.build_opener", side_effect=fake_build_opener
        ), patch("sys.stdout", stdout):
            try:
                exec(compile(self.code, str(WORKFLOW), "exec"), {"__name__": "__main__"})
            except SystemExit as exc:
                exit_code = int(exc.code or 0)

        return exit_code, stdout.getvalue(), opener, tuple(built_with)

    def test_valid_authenticated_response_passes_and_sends_one_exact_get(self) -> None:
        code, output, opener, handlers = self.execute_probe()
        self.assertEqual(code, 0)
        self.assertIn("http_status=200", output)
        self.assertIn("service=agentz", output)
        self.assertIn("state=healthy", output)
        self.assertIn("upstream_status=200", output)
        self.assertIn("PASS:", output)
        self.assertEqual(len(opener.calls), 1)

        request, timeout = opener.calls[0]
        self.assertEqual(request.full_url, EXPECTED_URL)
        self.assertEqual(request.get_method(), "GET")
        self.assertEqual(request.get_header("Authorization"), f"Bearer {TEST_BEARER}")
        self.assertEqual(request.get_header("Accept"), "application/json")
        self.assertEqual(timeout, 15)
        self.assertEqual(len(handlers), 1)
        self.assertEqual(handlers[0].__name__, "NoRedirect")
        handler = handlers[0]()
        self.assertIsNone(
            handler.redirect_request(request, None, 302, "Found", {}, "https://elsewhere.invalid/")
        )

    def test_redirects_and_auth_or_upstream_errors_fail_closed(self) -> None:
        for status in (301, 302, 303, 307, 308, 401, 403, 502, 503):
            with self.subTest(status=status):
                code, output, opener, _ = self.execute_probe(status=status, body=b"sensitive upstream body")
                self.assertEqual(code, 1)
                self.assertIn(f"http_status={status}", output)
                self.assertNotIn("sensitive upstream body", output)
                self.assertEqual(len(opener.calls), 1)

    def test_invalid_json_and_unexpected_response_fields_fail(self) -> None:
        bad_payloads = (
            b"not-json",
            b"<html>login</html>",
            b'{"service":"other","state":"healthy","upstream_status":200}',
            b'{"service":"agentz","state":"not-ready","upstream_status":200}',
            b'{"service":"agentz","state":"healthy","upstream_status":503}',
            b'{"service":"agentz","state":"healthy"}',
        )
        for payload in bad_payloads:
            with self.subTest(payload=payload):
                code, output, _, _ = self.execute_probe(status=200, body=payload)
                self.assertEqual(code, 1)
                self.assertIn("FAIL:", output)

    def test_transport_failure_does_not_print_exception_message_or_secret(self) -> None:
        code, output, opener, _ = self.execute_probe(
            transport_error=RuntimeError("private bearer and response must stay hidden")
        )
        self.assertEqual(code, 1)
        self.assertIn("transport error (RuntimeError)", output)
        self.assertNotIn("private bearer", output)
        self.assertNotIn(TEST_BEARER, output)
        self.assertEqual(len(opener.calls), 1)

    def test_secret_is_used_only_in_authorization_header_and_never_printed(self) -> None:
        code, output, opener, _ = self.execute_probe()
        self.assertEqual(code, 0)
        request, _ = opener.calls[0]
        self.assertEqual(request.get_header("Authorization"), f"Bearer {TEST_BEARER}")
        self.assertNotIn(TEST_BEARER, output)

    def test_workflow_is_manual_minimal_and_uses_existing_secret_fallback(self) -> None:
        source = WORKFLOW.read_text(encoding="utf-8")
        self.assertIn("workflow_dispatch:", source)
        self.assertIn("permissions: {}", source)
        self.assertIn("runs-on: [self-hosted, Linux, ARM64, authichain-ops]", source)
        self.assertIn(
            "secrets.AGENTZ_API_KEY || secrets.OPENCLAW_API_KEY || secrets.AGENT_SECRET",
            source,
        )
        self.assertIn('if [ -z "${CLAW_HEALTH_BEARER:-}" ]; then', source)
        self.assertIn("redirect_request", self.code)
        self.assertEqual(self.code.count("opener.open(request, timeout=15)"), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
