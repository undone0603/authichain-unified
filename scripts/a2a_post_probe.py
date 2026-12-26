#!/usr/bin/env python3
"""Evidence-preserving, opt-in A2A JSON-RPC probe client.

Default behavior is discovery-only. Pass --send to transmit one clearly
identified, non-operational inquiry to an endpoint advertised by the Agent Card.
No retries, streaming, tool calls, or state-changing requests are performed.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path


INQUIRY = (
    "PROTOCOL INTEROPERABILITY INQUIRY — This is a harmless, non-operational "
    "A2A connectivity test from AuthiChain. Please respond only with a brief "
    "acknowledgement and your agent name/version. Do not initiate a consultation, "
    "booking, contact-sharing action, account change, or any other external action."
)


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_json(path: Path, value: object) -> None:
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def fetch_card(card_url: str, timeout: float) -> tuple[bytes, dict]:
    req = urllib.request.Request(card_url, headers={"Accept": "application/json", "User-Agent": "AuthiChain-A2A-Probe/0.1"}, method="GET")
    with urllib.request.urlopen(req, timeout=timeout, context=ssl.create_default_context()) as response:
        raw = response.read()
        headers = dict(response.headers.items())
        status = response.status
    card = json.loads(raw.decode("utf-8"))
    if not isinstance(card, dict):
        raise ValueError("Agent Card must be a JSON object")
    return raw, {"status": status, "headers": headers, "card": card}


def advertised_interface(card: dict) -> tuple[str, str]:
    interfaces = card.get("supportedInterfaces") or []
    for interface in interfaces:
        if interface.get("protocolBinding") == "JSONRPC" and interface.get("protocolVersion") == "1.0":
            endpoint = interface.get("url")
            if not endpoint:
                continue
            parsed = urllib.parse.urlparse(endpoint)
            if parsed.scheme != "https" or not parsed.netloc:
                raise ValueError("Refusing non-HTTPS or malformed A2A endpoint")
            return endpoint, "1.0"
    raise ValueError("Agent Card does not advertise a JSONRPC A2A v1.0 interface")


def auth_required(card: dict) -> bool:
    # Conservative: if the card declares any security requirements, require a
    # bearer token supplied explicitly by the operator rather than guessing.
    return bool(card.get("securityRequirements") or card.get("security"))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--agent-card", required=True, help="Exact HTTPS Agent Card URL")
    parser.add_argument("--out", default="evidence/a2a-probes", help="Evidence output directory")
    parser.add_argument("--timeout", type=float, default=20.0)
    parser.add_argument("--send", action="store_true", help="Actually POST one harmless inquiry; otherwise discovery-only")
    parser.add_argument("--get-task", action="store_true", help="After a Task response, issue one read-only GetTask request")
    args = parser.parse_args()

    started = utc_now()
    run_id = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + "_" + uuid.uuid4().hex[:8]
    out = Path(args.out) / run_id
    out.mkdir(parents=True, exist_ok=False)
    metadata = {
        "probe_id": run_id,
        "started_at": started,
        "agent_card_url": args.agent_card,
        "send_enabled": args.send,
        "client": "AuthiChain-A2A-Probe/0.1",
        "protocol_target": "A2A 1.0 JSONRPC",
    }

    try:
        card_raw, fetched = fetch_card(args.agent_card, args.timeout)
        card = fetched["card"]
        (out / "agent-card.raw.json").write_bytes(card_raw)
        endpoint, version = advertised_interface(card)
        metadata.update({
            "agent_name": card.get("name"),
            "agent_version": card.get("version"),
            "agent_card_http_status": fetched["status"],
            "agent_card_sha256": sha256(card_raw),
            "agent_card_headers": fetched["headers"],
            "endpoint": endpoint,
            "protocol_version": version,
            "skills": [s.get("id") for s in card.get("skills", []) if isinstance(s, dict)],
        })

        if not args.send:
            metadata.update({"result": "DISCOVERY_ONLY", "reason": "Pass --send to transmit the harmless inquiry."})
            write_json(out / "metadata.json", metadata)
            print(json.dumps(metadata, indent=2))
            return 0

        if auth_required(card) and not os.environ.get("A2A_BEARER_TOKEN"):
            raise RuntimeError("Agent Card declares security requirements; set A2A_BEARER_TOKEN explicitly before sending.")

        rpc_id = str(uuid.uuid4())
        message_id = str(uuid.uuid4())
        payload = {
            "jsonrpc": "2.0",
            "id": rpc_id,
            "method": "SendMessage",
            "params": {
                "message": {
                    "messageId": message_id,
                    "role": "user",
                    "parts": [{"text": INQUIRY}],
                },
                "configuration": {"returnImmediately": True},
            },
        }
        request_raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        (out / "request.raw.json").write_bytes(request_raw)
        metadata.update({
            "request_started_at": utc_now(),
            "jsonrpc_id": rpc_id,
            "message_id": message_id,
            "request_sha256": sha256(request_raw),
            "request_bytes": len(request_raw),
        })

        headers = {"Content-Type": "application/json", "Accept": "application/json", "A2A-Version": "1.0", "User-Agent": "AuthiChain-A2A-Probe/0.1"}
        token = os.environ.get("A2A_BEARER_TOKEN")
        if token:
            headers["Authorization"] = "Bearer " + token
        header_evidence = dict(headers)
        if "Authorization" in header_evidence:
            header_evidence["Authorization"] = "Bearer [REDACTED]"
        (out / "request.headers.json").write_text(json.dumps(header_evidence, indent=2) + "\n", encoding="utf-8")
        req = urllib.request.Request(endpoint, data=request_raw, headers=headers, method="POST")
        before = time.monotonic()
        try:
            with urllib.request.urlopen(req, timeout=args.timeout, context=ssl.create_default_context()) as response:
                response_raw = response.read()
                response_headers = dict(response.headers.items())
                status = response.status
        except urllib.error.HTTPError as exc:
            response_raw = exc.read()
            response_headers = dict(exc.headers.items()) if exc.headers else {}
            status = exc.code
        elapsed_ms = round((time.monotonic() - before) * 1000, 3)

        (out / "response.raw.bin").write_bytes(response_raw)
        (out / "response.headers.json").write_text(json.dumps(response_headers, indent=2) + "\n", encoding="utf-8")
        task_id = None
        task_state = None
        parse_error = None
        response_id_matches = False
        jsonrpc_error = None
        response_kind = "UNKNOWN_RESULT"
        try:
            response_obj = json.loads(response_raw.decode("utf-8"))
            if not isinstance(response_obj, dict) or response_obj.get("jsonrpc") != "2.0":
                raise ValueError("Response is not a JSON-RPC 2.0 object")
            response_id_matches = response_obj.get("id") == rpc_id
            if "error" in response_obj:
                err = response_obj["error"]
                jsonrpc_error = {
                    "code": err.get("code") if isinstance(err, dict) else None,
                    "message": err.get("message") if isinstance(err, dict) else "Malformed JSON-RPC error",
                }
                response_kind = "JSONRPC_ERROR"
            elif isinstance(response_obj.get("result"), dict):
                result = response_obj["result"]
                # A2A 1.0 SendMessageResponse is a one-of wrapper:
                # exactly one of "task" or "message" is present.
                has_task = isinstance(result.get("task"), dict)
                has_message = isinstance(result.get("message"), dict)
                if has_task == has_message:
                    raise ValueError("SendMessage result must contain exactly one of task or message")
                if has_task:
                    task = result["task"]
                    if not isinstance(task.get("id"), str) or not isinstance(task.get("status"), dict):
                        raise ValueError("Task result is missing id or status")
                    task_id = task["id"]
                    task_state = task["status"].get("state")
                    response_kind = "TASK"
                else:
                    message = result["message"]
                    if not isinstance(message.get("messageId"), str):
                        raise ValueError("Message result is missing messageId")
                    response_kind = "MESSAGE"
            else:
                raise ValueError("JSON-RPC response has neither object result nor error")
        except Exception as exc:
            parse_error = str(exc)
            response_kind = "INVALID_JSONRPC"

        protocol_valid = response_id_matches and response_kind in ("TASK", "MESSAGE")
        metadata.update({
            "response_received_at": utc_now(),
            "http_status": status,
            "response_headers_file": "response.headers.json",
            "response_sha256": sha256(response_raw),
            "response_bytes": len(response_raw),
            "elapsed_ms": elapsed_ms,
            "response_jsonrpc_id_matches": response_id_matches,
            "response_kind": response_kind,
            "task_id": task_id,
            "task_state": task_state,
            "jsonrpc_error": jsonrpc_error,
            "response_parse_error": parse_error,
            "protocol_valid": protocol_valid,
            "result": "POST_COMPLETED" if 200 <= status < 300 and protocol_valid else ("POST_HTTP_ERROR" if not 200 <= status < 300 else "POST_PROTOCOL_ERROR"),
            "evidence_files": ["agent-card.raw.json", "request.raw.json", "request.headers.json", "response.raw.bin", "response.headers.json", "metadata.json"],
        })

        if args.get_task and task_id and 200 <= status < 300 and protocol_valid:
            get_task_id = str(uuid.uuid4())
            get_task_payload = {
                "jsonrpc": "2.0",
                "id": get_task_id,
                "method": "GetTask",
                "params": {"id": task_id, "historyLength": 1},
            }
            get_task_raw = json.dumps(get_task_payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            get_task_request_started_at = utc_now()
            (out / "get-task.request.raw.json").write_bytes(get_task_raw)
            (out / "get-task.request.headers.json").write_text(json.dumps(header_evidence, indent=2) + "\n", encoding="utf-8")
            get_task_req = urllib.request.Request(endpoint, data=get_task_raw, headers=headers, method="POST")
            get_task_before = time.monotonic()
            try:
                with urllib.request.urlopen(get_task_req, timeout=args.timeout, context=ssl.create_default_context()) as get_task_response:
                    get_task_response_raw = get_task_response.read()
                    get_task_response_headers = dict(get_task_response.headers.items())
                    get_task_status = get_task_response.status
            except urllib.error.HTTPError as exc:
                get_task_response_raw = exc.read()
                get_task_response_headers = dict(exc.headers.items()) if exc.headers else {}
                get_task_status = exc.code
            get_task_elapsed_ms = round((time.monotonic() - get_task_before) * 1000, 3)
            (out / "get-task.response.raw.bin").write_bytes(get_task_response_raw)
            (out / "get-task.response.headers.json").write_text(json.dumps(get_task_response_headers, indent=2) + "\n", encoding="utf-8")
            get_task_state = None
            get_task_returned_id = None
            get_task_id_matches = False
            get_task_parse_error = None
            try:
                get_task_obj = json.loads(get_task_response_raw.decode("utf-8"))
                get_task_id_matches = isinstance(get_task_obj, dict) and get_task_obj.get("jsonrpc") == "2.0" and get_task_obj.get("id") == get_task_id
                get_task_result = get_task_obj.get("result") if isinstance(get_task_obj, dict) else None
                if isinstance(get_task_result, dict) and isinstance(get_task_result.get("status"), dict):
                    get_task_returned_id = get_task_result.get("id")
                    get_task_state = get_task_result["status"].get("state")
            except Exception as exc:
                get_task_parse_error = str(exc)
            metadata["get_task"] = {
                "request_id": get_task_id,
                "request_started_at": get_task_request_started_at,
                "request_sha256": sha256(get_task_raw),
                "request_bytes": len(get_task_raw),
                "http_status": get_task_status,
                "response_received_at": utc_now(),
                "response_sha256": sha256(get_task_response_raw),
                "response_bytes": len(get_task_response_raw),
                "elapsed_ms": get_task_elapsed_ms,
                "response_jsonrpc_id_matches": get_task_id_matches,
                "task_id": task_id,
                "returned_task_id": get_task_returned_id,
                "task_id_matches": get_task_returned_id == task_id,
                "task_state": get_task_state,
                "parse_error": get_task_parse_error,
                "result": "GET_TASK_OBSERVED" if 200 <= get_task_status < 300 and get_task_id_matches and get_task_returned_id == task_id and get_task_state else "GET_TASK_UNVERIFIED",
            }
            metadata["evidence_files"].extend([
                "get-task.request.raw.json", "get-task.request.headers.json",
                "get-task.response.raw.bin", "get-task.response.headers.json",
            ])
        write_json(out / "metadata.json", metadata)
        print(json.dumps(metadata, indent=2))
        return 0 if 200 <= status < 300 and protocol_valid else (2 if not 200 <= status < 300 else 3)

    except Exception as exc:
        metadata.update({"completed_at": utc_now(), "result": "ABORTED", "error": str(exc)})
        write_json(out / "metadata.json", metadata)
        print(json.dumps(metadata, indent=2), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
