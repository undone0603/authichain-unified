#!/usr/bin/env python3
"""Read-only live edge sentinel probes for AuthiChain production endpoints."""

import base64
import json
import urllib.error
import urllib.request

PROHIBITED = {"till", "live", "tape", "portfolioId", "usdcAccountId", "action"}
EXPECTED_PAY_TO = "0xC0D26735fd9e868eacc60400ef3171Fa4161177f"
REQUIRED_TOOLS = {"get_signal", "get_discovery", "get_pass", "get_signal_quote"}


def find_prohibited(obj, path=""):
    hits = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            cur = f"{path}.{k}" if path else k
            if k in PROHIBITED:
                hits.append(cur)
            hits.extend(find_prohibited(v, cur))
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            hits.extend(find_prohibited(v, f"{path}[{i}]"))
    return hits


def fetch(url, method="GET", body=None, headers=None):
    req_headers = {"User-Agent": "authichain-live-edge-sentinel/1.0"}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, data=body, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, resp.headers, resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read().decode("utf-8", errors="replace")


def decode_payment_required(headers):
    raw = headers.get("PAYMENT-REQUIRED")
    if not raw:
        raise AssertionError("Missing PAYMENT-REQUIRED header")
    padded = raw + "=" * (-len(raw) % 4)
    return json.loads(base64.b64decode(padded).decode("utf-8"))


def check_no_prohibited(label, body_obj, hdr_obj):
    hits = find_prohibited(body_obj, "body") + find_prohibited(hdr_obj, "PAYMENT-REQUIRED")
    if hits:
        raise AssertionError(f"{label}: prohibited keys found: {hits}")


def main():
    # 1. GET /api/x402/signal
    status, headers, text = fetch("https://signal.authichain.com/api/x402/signal")
    assert status == 402, f"signal expected 402, got {status}"
    body = json.loads(text)
    hdr = decode_payment_required(headers)
    accepts = body.get("accepts") or hdr.get("accepts") or []
    assert accepts and accepts[0].get("payTo") == EXPECTED_PAY_TO, (
        f"signal accepts[0].payTo mismatch: {accepts[:1]}"
    )
    check_no_prohibited("signal", body, hdr)

    # 2. GET /api/x402/discovery
    status, headers, text = fetch("https://signal.authichain.com/api/x402/discovery")
    assert status == 402, f"discovery expected 402, got {status}"
    body = json.loads(text)
    hdr = decode_payment_required(headers)
    repeat = (
        body.get("extensions", {})
        .get("bazaar", {})
        .get("info", {})
        .get("output", {})
        .get("example", {})
        .get("repeat", {})
    )
    assert repeat.get("pay") == "/api/x402/discovery", (
        f"discovery extensions.bazaar.info.output.example.repeat.pay mismatch: {repeat}"
    )
    check_no_prohibited("discovery", body, hdr)

    # 3. GET /.well-known/jwks.json
    status, headers, text = fetch("https://authichain.com/.well-known/jwks.json")
    assert status == 200, f"jwks expected 200, got {status}"
    json.loads(text)
    cc = headers.get("Cache-Control", "")
    assert "stale-while-revalidate=300" in cc, (
        f"jwks Cache-Control missing stale-while-revalidate=300: {cc!r}"
    )
    assert headers.get("Strict-Transport-Security"), (
        "jwks missing Strict-Transport-Security header"
    )
    assert headers.get("X-Content-Type-Options", "").lower() == "nosniff", (
        f"jwks X-Content-Type-Options mismatch: {headers.get('X-Content-Type-Options')!r}"
    )
    assert headers.get("X-Frame-Options") == "DENY", (
        f"jwks X-Frame-Options mismatch: {headers.get('X-Frame-Options')!r}"
    )
    csp = headers.get("Content-Security-Policy", "")
    assert "default-src 'none'; frame-ancestors 'none'" in csp, (
        f"jwks CSP mismatch: {csp!r}"
    )

    # 4. POST /mcp tools/list
    payload = json.dumps(
        {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}
    ).encode("utf-8")
    status, headers, text = fetch(
        "https://signal.authichain.com/mcp",
        method="POST",
        body=payload,
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    assert status == 200, f"mcp expected 200, got {status}"
    mcp = json.loads(text)
    tools = {
        t.get("name")
        for t in mcp.get("result", {}).get("tools", [])
        if isinstance(t, dict)
    }
    missing = REQUIRED_TOOLS - tools
    assert not missing, f"mcp tools/list missing required tools: {sorted(missing)}"

    print("live-edge-sentinel: all 4 read-only probes passed")


if __name__ == "__main__":
    main()
