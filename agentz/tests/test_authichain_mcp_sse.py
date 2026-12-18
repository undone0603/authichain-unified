"""Regression tests for AgentZ's bounded Streamable HTTP JSON/SSE response reader.

All responses are synthetic; tests require no network, credentials, or external services.
"""
import json

import pytest

from agentz.integrations import authichain_mcp as m


class FakeStreamingResponse:
    def __init__(self, content_type, chunks, status_code=200):
        self.status_code = status_code
        self.headers = {"content-type": content_type}
        self.chunks = chunks
        self.closed = False

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        self.closed = True

    def iter_bytes(self):
        yield from self.chunks


def _rpc(request_id, result):
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def _frame(message, event="message"):
    data = json.dumps(message, ensure_ascii=False)
    return f"event: {event}\r\ndata: {data}\r\n\r\n".encode("utf-8")


def _split_at_utf8_and_crlf_boundaries(wire):
    points = []
    for marker in ("🌍", "\u2028", "\u2029", "\u0085"):
        offset = wire.index(marker.encode("utf-8"))
        points.extend((offset + 1, offset + 2))
    crlf = wire.index(b"\r\n")
    points.append(crlf + 1)
    points = sorted(set(p for p in points if 0 < p < len(wire)))
    chunks = []
    start = 0
    for end in points:
        chunks.append(wire[start:end])
        start = end
    chunks.append(wire[start:])
    return chunks


def test_httpx_transport_keeps_json_response_compatibility(monkeypatch):
    import httpx

    expected = _rpc("json-1", {"tools": [{"name": "read"}]})
    response = FakeStreamingResponse(
        "application/json; charset=utf-8",
        [json.dumps(expected).encode("utf-8")],
    )
    seen = {}

    def fake_stream(method, url, **kwargs):
        seen.update(method=method, url=url, **kwargs)
        return response

    monkeypatch.setattr(httpx, "stream", fake_stream)
    status, body = m.httpx_transport("https://example.invalid/mcp")(
        {"jsonrpc": "2.0", "id": "json-1", "method": "tools/list", "params": {}}
    )

    assert status == 200
    assert body == expected
    assert seen["method"] == "POST"
    assert seen["headers"]["accept"] == "application/json, text/event-stream"
    assert response.closed is True


def test_httpx_transport_returns_matching_sse_response_and_closes_stream(monkeypatch):
    import httpx

    request_id = "sse-42"
    expected = _rpc(request_id, {"text": "works"})
    response = FakeStreamingResponse("text/event-stream; charset=utf-8", [
        b": keepalive\r\n\r\n",
        _frame({"jsonrpc": "2.0", "method": "notifications/progress", "params": {"progress": 1}}),
        _frame(_rpc("another-request", {"wrong": True})),
        _frame(expected),
    ])
    monkeypatch.setattr(httpx, "stream", lambda *_args, **_kwargs: response)

    status, body = m.httpx_transport("https://example.invalid/mcp")(
        {"jsonrpc": "2.0", "id": request_id, "method": "tools/list", "params": {}}
    )

    assert status == 200
    assert body == expected
    assert response.closed is True


def test_sse_parser_preserves_unicode_and_crlf_across_arbitrary_byte_chunks():
    request_id = "unicode-1"
    expected = _rpc(request_id, {
        "text": "café € 🌍 U+2028:\u2028 U+2029:\u2029 U+0085:\u0085 end"
    })
    wire = (
        b": comment\r\n\r\n"
        + _frame({"jsonrpc": "2.0", "method": "notifications/progress", "params": {}})
        + _frame(expected)
    )
    chunks = _split_at_utf8_and_crlf_boundaries(wire)

    assert m._parse_sse_jsonrpc(chunks, request_id) == expected


def test_sse_parser_joins_multiple_data_fields_with_newlines():
    wire = (
        b"event: message\r\n"
        b'data: {"jsonrpc":"2.0",\r\n'
        b'data: "id":"multi-1","result":{"ok":true}}\r\n'
        b"\r\n"
    )

    assert m._parse_sse_jsonrpc([wire], "multi-1") == _rpc("multi-1", {"ok": True})


def test_sse_parser_rejects_stream_without_matching_request_id():
    with pytest.raises(m.CapabilityError) as exc:
        m._parse_sse_jsonrpc([_frame(_rpc("not-this-request", {}))], "wanted")
    assert exc.value.code == "upstream_invalid_response"


def test_sse_parser_rejects_malformed_utf8():
    wire = b"event: message\ndata: \xff\n\n"
    with pytest.raises(m.CapabilityError) as exc:
        m._parse_sse_jsonrpc([wire], "bad-utf8")
    assert exc.value.code == "upstream_invalid_response"


def test_sse_parser_enforces_total_response_size_limit():
    with pytest.raises(m.CapabilityError) as exc:
        m._parse_sse_jsonrpc([b"data: " + b"x" * 128], "large", max_response_bytes=32)
    assert exc.value.code == "upstream_invalid_response"


def test_json_reader_enforces_response_size_limit():
    with pytest.raises(m.CapabilityError) as exc:
        m._read_bounded_body([b"x" * 33], max_bytes=32)
    assert exc.value.code == "upstream_invalid_response"


def test_rpc_does_not_retry_deterministic_protocol_parse_errors():
    calls = []

    def broken_transport(_payload):
        calls.append(1)
        raise m.CapabilityError("upstream_invalid_response", "bad SSE")

    client = m.HostedMCPClient(m.load_registry(), transport=broken_transport,
                               sleep=lambda _seconds: None)
    with pytest.raises(m.CapabilityError) as exc:
        client.discover()
    assert exc.value.code == "upstream_invalid_response"
    assert len(calls) == 1

def test_http_server_errors_are_returned_without_parsing_the_body(monkeypatch):
    import httpx

    response = FakeStreamingResponse(
        "text/event-stream", [b"not a complete SSE response"], status_code=503
    )
    monkeypatch.setattr(httpx, "stream", lambda *_args, **_kwargs: response)

    status, body = m.httpx_transport("https://example.invalid/mcp")(
        {"jsonrpc": "2.0", "id": "retry-1", "method": "tools/list", "params": {}}
    )

    assert status == 503
    assert body is None
    assert response.closed is True


def test_sse_parser_discards_event_without_final_blank_line():
    request_id = "unterminated-event"
    message = _rpc(request_id, {"ok": True})
    wire = (
        b"event: message\\r\\n"
        + b"data: "
        + json.dumps(message).encode("utf-8")
        + b"\\r\\n"
    )

    with pytest.raises(m.CapabilityError) as exc:
        m._parse_sse_jsonrpc([wire], request_id)
    assert exc.value.code == "upstream_invalid_response"
    assert "without this request's JSON-RPC response" in str(exc.value)


def test_sse_parser_discards_truncated_final_data_line():
    request_id = "truncated-final-line"
    message = _rpc(request_id, {"ok": True})
    wire = (
        b"event: message\\r\\n"
        + b"data: "
        + json.dumps(message).encode("utf-8")
    )

    with pytest.raises(m.CapabilityError) as exc:
        m._parse_sse_jsonrpc([wire], request_id)
    assert exc.value.code == "upstream_invalid_response"
    assert "without this request's JSON-RPC response" in str(exc.value)
