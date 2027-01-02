#!/usr/bin/env python3
"""Dry-run AP2-over-A2A follow-up payload builder for LVL LTD.

Respects docs/OPERATING_CHARTER.md:
- Defaults to strict dry-run (no network call, $0.00 spend).
- Refuses live send unless BOTH --send AND OWNER_LIVE_SEND=true are set.
- Uses canonical PR #3070 payTo (0xC0D26735fd9e868eacc60400ef3171Fa4161177f)
  and canonical offers from src/lib/plans.ts. Any custom scope price stays
  explicitly marked pending_founder_pricing_approval.
- Retracts the incorrect statement in the 2027-01-02T02:12Z probe that
  /api/mandates was retired.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone

LVL_A2A_URL = "https://lvlltd.com/api/a2a"
AP2_EXTENSION_URI = "https://ap2-protocol.org/extension/v1"
PREVIOUS_CONTEXT_ID = "09a313c0-c80e-4073-97de-a3c2376f38b4"
PAY_TO = "0xC0D26735fd9e868eacc60400ef3171Fa4161177f"  # PR #3070 active X402_PAY_TO
NETWORK = "eip155:8453"


def build_followup_payload(
    context_id: str = PREVIOUS_CONTEXT_ID,
    message_id: str | None = None,
) -> dict:
    msg_id = message_id or str(uuid.uuid4())
    text = (
        "Correction on our 2027-01-02T02:12Z note: your agent confirmed "
        "https://lvlltd.com/api/mandates is live with AP2-over-A2A "
        f"({AP2_EXTENSION_URI}) and EIP-191 mandates over x402 Base USDC. "
        "Happy to run a bounded verification/interop check using canonical "
        "AuthiChain plans (src/lib/plans.ts): $0.05/call x402 verify on "
        "authichain.com, $2.99 DPP Workspace first engagement (Stripe), "
        "or $29 Starter Pack (Stripe). Reply with preferred mandate scope "
        "if you want to test autonomous AP2+x402 interop."
    )
    return {
        "jsonrpc": "2.0",
        "id": msg_id,
        "method": "message/send",
        "params": {
            "message": {
                "role": "user",
                "messageId": msg_id,
                "contextId": context_id,
                "parts": [
                    {"kind": "text", "text": text},
                    {
                        "kind": "data",
                        "data": {
                            "type": "correction_and_interop_offer",
                            "in_reply_to_context_id": context_id,
                            "ap2_extension_uri": AP2_EXTENSION_URI,
                            "retraction": "lvlltd.com/api/mandates is live per agent reply, not retired.",
                            "canonical_offers": [
                                {
                                    "source": "src/lib/x402.ts",
                                    "rail": "x402",
                                    "network": NETWORK,
                                    "asset": "USDC",
                                    "payTo": PAY_TO,
                                    "price_usd": 0.05,
                                    "unit": "per_evidence_check",
                                },
                                {
                                    "source": "src/lib/plans.ts",
                                    "plan": "dpp_readiness",
                                    "service_id": "dpp.workspace.first_engagement",
                                    "rail": "stripe_human_checkout",
                                    "price_usd": 2.99,
                                    "checkout_url": "https://buy.stripe.com/cNi8wP87nf7M3a2bDC1NE0l",
                                },
                                {
                                    "source": "src/lib/plans.ts",
                                    "plan": "starter",
                                    "rail": "stripe_human_checkout",
                                    "price_usd": 29,
                                    "checkout_url": "https://buy.stripe.com/eVq3cv2N3bVA8umazy1ND3E",
                                },
                            ],
                            "custom_scope_status": "pending_founder_pricing_approval",
                            "autonomous_spend_usd": 0.0,
                        },
                    },
                ],
            },
            "configuration": {
                "acceptedOutputModes": ["application/json", "text/plain"]
            },
        },
    }


def idempotency_key(context_id: str, scope_window: str = "2027-01-W01") -> str:
    raw = f"lvlltd.com|{context_id}|ap2-correction|{scope_window}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="LVL LTD AP2-over-A2A follow-up (dry-run default).")
    parser.add_argument("--send", action="store_true", help="Attempt live POST (requires OWNER_LIVE_SEND=true).")
    parser.add_argument("--context-id", default=PREVIOUS_CONTEXT_ID)
    args = parser.parse_args(argv)

    payload = build_followup_payload(context_id=args.context_id)
    idem = idempotency_key(args.context_id)
    envelope = {
        "mode": "dry_run",
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "target_url": LVL_A2A_URL,
        "idempotency_key": idem,
        "payTo": PAY_TO,
        "network": NETWORK,
        "payload": payload,
    }

    if not args.send:
        print(json.dumps(envelope, indent=2))
        return 0

    if os.environ.get("OWNER_LIVE_SEND") != "true":
        print(
            json.dumps(
                {
                    "error": "live_send_blocked",
                    "reason": "OWNER_LIVE_SEND=true is required by docs/OPERATING_CHARTER.md",
                    "mode": "dry_run",
                },
                indent=2,
            ),
            file=sys.stderr,
        )
        return 2

    req = urllib.request.Request(
        LVL_A2A_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "AuthiChain-AgentZ/1.0 (+https://authichain.com)",
            "Idempotency-Key": idem,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            envelope["mode"] = "sent"
            envelope["http_status"] = resp.status
            envelope["reply_verbatim"] = body[:2000]
            print(json.dumps(envelope, indent=2))
            return 0
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        print(json.dumps({"error": "http_error", "status": exc.code, "body": body[:1000]}, indent=2), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
