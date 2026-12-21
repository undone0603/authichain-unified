#!/usr/bin/env python3
"""Sign an AgentZ spend-mandate JSON payload with the owner's offline Ed25519 key."""
from __future__ import annotations

import argparse
import base64
import json
import sys
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from agentz.core.spend_mandate import canonical_payload, validate_mandate


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--payload", required=True, type=Path)
    parser.add_argument("--private-key", required=True, type=Path)
    args = parser.parse_args()

    try:
        payload = json.loads(args.payload.read_text(encoding="utf-8"))
        validate_mandate(payload)
        key = serialization.load_pem_private_key(
            args.private_key.read_bytes(), password=None
        )
        if not isinstance(key, Ed25519PrivateKey):
            parser.error("--private-key must contain an Ed25519 private key")
        signature = base64.b64encode(key.sign(canonical_payload(payload))).decode("ascii")
    except (OSError, ValueError, TypeError) as exc:
        parser.error(str(exc))

    print(json.dumps(
        {"mandate": payload, "signature_b64": signature},
        sort_keys=True,
        indent=2,
    ))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
