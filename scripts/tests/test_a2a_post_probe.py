import contextlib
import io
import json
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from scripts import a2a_post_probe as probe


CARD = {
    "name": "Mock Agent",
    "version": "1.0.0",
    "supportedInterfaces": [{
        "protocolBinding": "JSONRPC",
        "protocolVersion": "1.0",
        "url": "https://agent.example/a2a",
    }],
}


class FakeResponse:
    def __init__(self, body, status=200, headers=None):
        self._body = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.status = status
        self.headers = headers or {"Content-Type": "application/json"}

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class A2AProbeTests(unittest.TestCase):
    def run_probe(self, responses, *flags, token=None):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        out = Path(temp.name) / "evidence"
        argv = [
            "a2a_post_probe.py",
            "--agent-card", "https://agent.example/.well-known/agent-card.json",
            "--out", str(out),
            *flags,
        ]
        ids = iter(uuid.UUID(int=n) for n in range(1, 10))
        calls = []

        def fake_urlopen(request, **kwargs):
            calls.append(request)
            if not responses:
                raise AssertionError("Unexpected outbound request")
            response = responses.pop(0)
            return response

        stdout = io.StringIO()
        env = {"A2A_BEARER_TOKEN": token} if token else {}
        with patch("sys.argv", argv), patch.object(probe.uuid, "uuid4", side_effect=lambda: next(ids)), \
             patch.object(probe.urllib.request, "urlopen", side_effect=fake_urlopen), \
             patch.dict("os.environ", env, clear=True), contextlib.redirect_stdout(stdout):
            code = probe.main()

        run_dirs = list(out.iterdir())
        self.assertEqual(len(run_dirs), 1)
        run_dir = run_dirs[0]
        metadata = json.loads((run_dir / "metadata.json").read_text())
        return code, metadata, run_dir, calls, stdout.getvalue()

    def card_response(self, card=None):
        return FakeResponse(CARD if card is None else card)

    def test_task_response_and_get_task_are_correlated_and_hashed(self):
        send = {
            "jsonrpc": "2.0", "id": str(uuid.UUID(int=2)),
            "result": {"task": {"id": "task-123", "status": {"state": "TASK_STATE_WORKING"}}},
        }
        get_task = {
            "jsonrpc": "2.0", "id": str(uuid.UUID(int=4)),
            "result": {"id": "task-123", "status": {"state": "TASK_STATE_COMPLETED"}},
        }
        code, meta, run_dir, calls, _ = self.run_probe(
            [self.card_response(), FakeResponse(send), FakeResponse(get_task)],
            "--send", "--get-task",
        )
        self.assertEqual(code, 0)
        self.assertEqual(meta["response_kind"], "TASK")
        self.assertEqual(meta["task_id"], "task-123")
        self.assertTrue(meta["response_jsonrpc_id_matches"])
        self.assertEqual(meta["get_task"]["result"], "GET_TASK_OBSERVED")
        self.assertTrue(meta["get_task"]["task_id_matches"])
        self.assertEqual(len(meta["response_sha256"]), 64)
        self.assertEqual(len(meta["get_task"]["response_sha256"]), 64)
        self.assertEqual(len(calls), 3)
        first = json.loads((run_dir / "request.raw.json").read_text())
        second = json.loads((run_dir / "get-task.request.raw.json").read_text())
        self.assertEqual(first["method"], "SendMessage")
        self.assertEqual(first["params"]["message"]["parts"], [{"text": probe.INQUIRY}])
        self.assertEqual(second["method"], "GetTask")
        self.assertEqual(second["params"]["id"], "task-123")

    def test_message_response_uses_v1_message_wrapper(self):
        message = {"messageId": "reply-1", "role": "agent", "parts": [{"text": "ack"}]}
        response = {"jsonrpc": "2.0", "id": str(uuid.UUID(int=2)), "result": {"message": message}}
        code, meta, _, calls, _ = self.run_probe(
            [self.card_response(), FakeResponse(response)], "--send",
        )
        self.assertEqual(code, 0)
        self.assertEqual(meta["response_kind"], "MESSAGE")
        self.assertIsNone(meta["task_id"])
        self.assertEqual(len(calls), 2)

    def test_mismatched_jsonrpc_id_is_protocol_error(self):
        response = {"jsonrpc": "2.0", "id": "wrong-id", "result": {
            "message": {"messageId": "reply-1", "role": "agent", "parts": [{"text": "ack"}]}
        }}
        code, meta, _, _, _ = self.run_probe(
            [self.card_response(), FakeResponse(response)], "--send",
        )
        self.assertEqual(code, 3)
        self.assertFalse(meta["protocol_valid"])
        self.assertEqual(meta["result"], "POST_PROTOCOL_ERROR")

    def test_send_message_rejects_ambiguous_task_and_message_union(self):
        response = {"jsonrpc": "2.0", "id": str(uuid.UUID(int=2)), "result": {
            "task": {"id": "task-1", "status": {"state": "TASK_STATE_WORKING"}},
            "message": {"messageId": "reply-1"},
        }}
        code, meta, _, _, _ = self.run_probe(
            [self.card_response(), FakeResponse(response)], "--send",
        )
        self.assertEqual(code, 3)
        self.assertEqual(meta["response_kind"], "INVALID_JSONRPC")

    def test_declared_security_requires_explicit_operator_token(self):
        card = dict(CARD)
        card["securityRequirements"] = [{"bearerAuth": []}]
        code, meta, _, calls, _ = self.run_probe(
            [self.card_response(card)], "--send",
        )
        self.assertEqual(code, 1)
        self.assertEqual(meta["result"], "ABORTED")
        self.assertEqual(len(calls), 1)

    def test_authorization_header_is_redacted_in_evidence(self):
        response = {"jsonrpc": "2.0", "id": str(uuid.UUID(int=2)), "result": {
            "message": {"messageId": "reply-1", "role": "agent", "parts": [{"text": "ack"}]}
        }}
        code, _, run_dir, calls, _ = self.run_probe(
            [self.card_response(), FakeResponse(response)], "--send", token="test-secret",
        )
        self.assertEqual(code, 0)
        headers = json.loads((run_dir / "request.headers.json").read_text())
        self.assertEqual(headers["Authorization"], "Bearer [REDACTED]")
        self.assertNotIn("test-secret", (run_dir / "request.headers.json").read_text())
        self.assertEqual(calls[1].get_header("Authorization"), "Bearer test-secret")

    def test_discovery_only_never_posts(self):
        code, meta, _, calls, _ = self.run_probe([self.card_response()])
        self.assertEqual(code, 0)
        self.assertEqual(meta["result"], "DISCOVERY_ONLY")
        self.assertEqual(len(calls), 1)


if __name__ == "__main__":
    unittest.main()
