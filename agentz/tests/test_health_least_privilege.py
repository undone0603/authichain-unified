"""Unit tests for least-privilege Supabase check and read-only AuthiChain interop probe."""
from __future__ import annotations

import asyncio
import os
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from agentz.core.health import (
    DEFAULT_HTTP_TIMEOUT_SECONDS,
    check_authichain_interop,
    check_supabase_connectivity,
)


class _FakeAsyncClient:
    def __init__(self, response: MagicMock, recorder: dict, timeout: float | None = None):
        self._response = response
        self._recorder = recorder
        self._recorder["timeout"] = timeout

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def get(self, url: str, headers=None, params=None):
        self._recorder["url"] = url
        self._recorder["headers"] = headers
        self._recorder["params"] = params
        return self._response


class TestHealthLeastPrivilegeAndInterop(unittest.TestCase):
    def test_supabase_fails_closed_when_only_service_role_key_present(self):
        env = {
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_SERVICE_ROLE_KEY": "should-never-be-read",
        }
        with patch.dict(os.environ, env, clear=True):
            result = asyncio.run(check_supabase_connectivity())
        self.assertEqual(result["status"], "error")
        self.assertFalse(result["service_role_used"])
        self.assertIn("anon", result["message"].lower())

    def test_supabase_uses_anon_key_with_bounded_timeout(self):
        env = {
            "SUPABASE_URL": "https://example.supabase.co/",
            "SUPABASE_ANON_KEY": "anon-test-key",
            "SUPABASE_SERVICE_ROLE_KEY": "service-role-must-not-be-used",
        }
        fake_response = MagicMock(status_code=200)
        recorder: dict = {}

        def _factory(*, timeout=None):
            return _FakeAsyncClient(fake_response, recorder, timeout=timeout)

        with (
            patch.dict(os.environ, env, clear=True),
            patch("agentz.core.health.httpx.AsyncClient", side_effect=_factory),
        ):
            result = asyncio.run(check_supabase_connectivity())

        self.assertEqual(result, {"status": "ok", "service_role_used": False})
        self.assertEqual(recorder["timeout"], DEFAULT_HTTP_TIMEOUT_SECONDS)
        self.assertEqual(recorder["url"], "https://example.supabase.co/rest/v1/")
        self.assertEqual(recorder["headers"], {"apikey": "anon-test-key"})

    def test_authichain_interop_valid_l0_handshake_never_self_certifies(self):
        fake_response = MagicMock(status_code=200)
        fake_response.json.return_value = {
            "hello": "l0/1.0",
            "read_only": True,
            "nonce_echo": "probe-123",
        }
        recorder: dict = {}

        def _factory(*, timeout=None):
            return _FakeAsyncClient(fake_response, recorder, timeout=timeout)

        with patch("agentz.core.health.httpx.AsyncClient", side_effect=_factory):
            result = asyncio.run(
                check_authichain_interop("https://authichain.com/", echo="probe-123")
            )

        self.assertEqual(result["status"], "ok")
        self.assertTrue(result["nonce_matched"])
        self.assertFalse(result["independent_verification"])
        self.assertEqual(recorder["timeout"], DEFAULT_HTTP_TIMEOUT_SECONDS)
        self.assertEqual(
            recorder["url"], "https://authichain.com/.well-known/agent-hello"
        )
        self.assertEqual(recorder["params"], {"echo": "probe-123"})

    def test_authichain_interop_fails_closed_on_nonce_mismatch_and_non_200(self):
        mismatch_response = MagicMock(status_code=200)
        mismatch_response.json.return_value = {
            "hello": "l0/1.0",
            "read_only": True,
            "nonce_echo": "wrong-nonce",
        }
        with patch(
            "agentz.core.health.httpx.AsyncClient",
            side_effect=lambda *, timeout=None: _FakeAsyncClient(
                mismatch_response, {}, timeout=timeout
            ),
        ):
            mismatch = asyncio.run(check_authichain_interop(echo="expected-nonce"))
        self.assertEqual(mismatch["status"], "error")
        self.assertFalse(mismatch["nonce_matched"])
        self.assertFalse(mismatch["independent_verification"])

        err_response = MagicMock(status_code=503)
        with patch(
            "agentz.core.health.httpx.AsyncClient",
            side_effect=lambda *, timeout=None: _FakeAsyncClient(
                err_response, {}, timeout=timeout
            ),
        ):
            non200 = asyncio.run(check_authichain_interop(echo="expected-nonce"))
        self.assertEqual(non200["status"], "error")
        self.assertEqual(non200["code"], 503)
        self.assertFalse(non200["nonce_matched"])
        self.assertFalse(non200["independent_verification"])


if __name__ == "__main__":
    unittest.main()
