"""Unit tests for a2a_mcp_x402_bridge.py (100% offline deterministic tests)."""

import json
import unittest

import a2a_mcp_x402_bridge as bridge


class TestA2AMcpX402Bridge(unittest.TestCase):
    def test_agent_hello_url_and_validation(self):
        url = bridge.build_agent_hello_url("https://authichain.com/", "nonce-123")
        self.assertEqual(url, "https://authichain.com/.well-known/agent-hello?echo=nonce-123")
        sample = {
            "hello": "l0/1.0",
            "read_only": True,
            "nonce_echo": "nonce-123",
            "protocols": {"a2a": "1.0", "mcp": "2025-06-18", "x402": "2"},
            "price_usd": 0.05,
        }
        result = bridge.validate_agent_hello_response(sample, "nonce-123")
        self.assertTrue(result["valid"])
        self.assertTrue(result["a2a_v1_ready"])
        self.assertTrue(result["x402_v2_ready"])

    def test_agent_hello_mismatch_fails(self):
        sample = {
            "read_only": True,
            "nonce_echo": "other",
            "protocols": {"a2a": "1.0", "x402": "2"},
        }
        result = bridge.validate_agent_hello_response(sample, "expected")
        self.assertFalse(result["valid"])
        self.assertFalse(result["nonce_matched"])

    def test_a2a_v1_headers(self):
        headers = bridge.a2a_v1_headers({"X-Dry-Run": "true"})
        self.assertEqual(headers["A2A-Version"], "1.0")
        self.assertEqual(headers["X-Dry-Run"], "true")

    def test_mcp_to_a2a_v1_to_v03_roundtrip(self):
        v1 = bridge.mcp_to_a2a_v1(
            tool_name="verify_receipt",
            arguments={"sha256": "a" * 64, "dry_run": True},
            summary_text="Fixed-scope receipt check (dry run)",
            request_id="req-42",
            message_id="msg-42",
        )
        self.assertEqual(v1["method"], "SendMessage")
        self.assertEqual(v1["params"]["message"]["role"], "ROLE_USER")

        v03 = bridge.a2a_v1_to_v03(v1)
        self.assertEqual(v03["method"], "message/send")
        self.assertEqual(v03["params"]["message"]["role"], "user")
        self.assertEqual(v03["params"]["message"]["parts"][0]["kind"], "text")
        self.assertEqual(v03["params"]["message"]["parts"][1]["kind"], "data")

        v1_back = bridge.a2a_v03_to_v1(v03)
        self.assertEqual(v1_back["method"], "SendMessage")
        self.assertEqual(v1_back["params"]["message"]["role"], "ROLE_USER")
        self.assertNotIn("kind", v1_back["params"]["message"]["parts"][0])

        mcp_call = bridge.a2a_to_mcp_tool_call(v03)
        self.assertEqual(mcp_call["method"], "tools/call")
        self.assertEqual(mcp_call["params"]["name"], "verify_receipt")
        self.assertTrue(mcp_call["params"]["arguments"]["dry_run"])

    def test_capability_gating_404_route_pending_deploy(self):
        def fake_fetcher(url: str, timeout: int):
            if "agent-hello" in url:
                return 200, json.dumps(
                    {
                        "read_only": True,
                        "nonce_echo": "test-echo",
                        "protocols": {"a2a": "1.0", "x402": "2"},
                    }
                )
            if "spam-to-a2a-board-draft" in url:
                return 404, '{"error":"Not found"}'
            return 200, '{"ok":true}'

        report = bridge.check_capabilities(echo="test-echo", fetcher=fake_fetcher)
        self.assertTrue(report["runtime_hold"])
        self.assertEqual(report["spend_usd"], 0)
        self.assertEqual(report["capabilities"]["agent_card"]["state"], "live")
        self.assertEqual(report["capabilities"]["agent_hello"]["state"], "live")
        self.assertEqual(report["capabilities"]["spam_to_a2a_board_draft"]["state"], "route_pending_deploy")

        decision = bridge.route_with_fallback(report)
        self.assertTrue(decision["fallback_used"])
        self.assertEqual(decision["selected_route"], "x402_dry_run")
        self.assertEqual(decision["state"], "route_pending_deploy")

    def test_invalid_inputs_raise(self):
        with self.assertRaises(ValueError):
            bridge.build_agent_hello_url(echo="   ")
        with self.assertRaises(ValueError):
            bridge.a2a_v1_to_v03({"method": "invalid"})
        with self.assertRaises(ValueError):
            bridge.a2a_to_mcp_tool_call({"params": {"message": {"parts": [{"text": "only"}]}}})


if __name__ == "__main__":
    unittest.main()
