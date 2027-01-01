# Independent Buyer Verification (10-Second Offline & Live Runbook)

Buyers, auditors, and evaluators can verify AuthiChain & Signal public keys, signed receipts, `did:key` issuer headers, and GiftProof D1 audit bundles using a **single pure Python 3 stdlib script** with zero repository imports and zero third-party packages:

[`scripts/verification/buyer_verify_standalone.py`](../../scripts/verification/buyer_verify_standalone.py)

## 1. Zero-Network Offline Demo

```powershell
python scripts/verification/buyer_verify_standalone.py --offline-demo --json
```

Verifies RFC 8032 Ed25519 JWS + JWKS positive validation, tampered payload rejection, wrong-`kid` rejection, GiftProof SHA-256 hash-chain validity, and tampered-event rejection with zero network calls.

## 2. Live Public Surface Verification

```powershell
python scripts/verification/buyer_verify_standalone.py --live --json
```

Verifies:
- `https://authichain.com/.well-known/jwks.json` publishes Ed25519 `OKP` public keys.
- `https://signal.authichain.com/.well-known/jwks.json` matches the active `signing.kid` reported by `https://signal.authichain.com/track-record`.
- `https://authichain.com/protocol/examples/polygon-anchor-1` decodes a valid Ed25519 multicodec (`0xed01`) `did:key` issuer header.

## 3. Live GiftProof D1 Audit Bundle Verification

```powershell
python scripts/verification/buyer_verify_standalone.py --live --bundle-url https://authichain.com/api/giftproof/audit-bundles/<BUNDLE_ID> --json
```

Recomputes every event SHA-256 hash, previous-hash link, `chain_head_hash`, and canonical `payload_sha256` independently against the persisted bundle JSON.

## Important Limitations

- Running this script inside AuthiChain's own repo/host reports `"independent_verification": false` (`execution_mode: "self_executed_standalone_check"`). True independent verification requires downloading and executing the script on a third-party host outside AuthiChain's control.
- A valid cryptographic signature or matching SHA-256 chain proves integrity relative to a key/reference — **not** physical product condition, regulatory approval, or real-world truth.

Required Notice: Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com
