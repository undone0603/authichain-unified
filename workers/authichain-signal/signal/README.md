# agentz-dex-terminal

Laptop-local Signal shop (`signal.authichain.com`). This file documents how a buyer who already paid for the tape pass proves they control that wallet. It does not change any price or add a new product.

## Using a pass you already bought

A settled pass payment is stored against the payer's address. That record stays yours for the pass window. Two things no longer grant access:

- A settled transaction hash by itself, including via `X-Payment-Tx` or `?tx=`. Those hashes are public on Base, so they cannot be bearer tokens.
- An unsigned `authorization.from` field claiming to be the pass holder.

To use the pass you already paid for:

1. `GET /api/x402/pass-challenge?payer=<your 0x address>&resource=<the URL you want>`. `resource` may be a path (`/api/x402/signal`, `/api/x402/discovery`, or `/api/x402/pass`) or the full URL of this shop. A URL on another origin is refused.
2. Sign the `message` field with the same wallet, using EIP-191 `personal_sign`. The message names the payer, the resource URL, a one-time nonce, and an expiry (five minutes). Only an ordinary externally owned account (EOA) signature is accepted. Smart-contract wallets that prove control with ERC-1271 are not supported yet.
3. Retry that resource with header `PAYMENT-PASS-PROOF` set to JSON (or base64 JSON) `{ "payer", "resource", "nonce", "expiresAt", "signature" }`, using the challenge values plus your signature.

Each nonce works once, including when the proof fails, and is bound to that payer and the full resource origin plus path. A reused nonce, an expired challenge, a forged signature, a different wallet, a missing pass, or a resource on another site is refused. The shop caps how many outstanding challenges it will keep and rate-limits issue and verify per IP, with per-holder caps keyed on the holder plus the client IP so one address cannot lock another caller out.

A facilitator-settled pass is stored against the payer's address, and its `proof` field is a payment-payload fingerprint rather than a public transaction hash. That holder keeps the pass by requesting a challenge as the same address, signing it, and sending the proof header. No second payment is required. Replaying a public settled transaction hash does not unlock the pass.

Buying a new pass or a live print is unchanged: pay the amount on the 402 card with `PAYMENT-SIGNATURE`, or (where that URL still books a raw transfer) a confirmed Base USDC transfer with `X-Payment-Tx`.

## Machine discovery

The canonical payable URLs are `/api/x402/signal`, `/api/x402/discovery`, and `/api/x402/pass`. `GET` or `HEAD` `/signal`, `/discovery`, and `/pass` redirect with 301 to those API paths (308 for other methods) and keep the query string. Prefer the `/api/x402/*` paths in new catalogs and docs.

An A2A Agent Card is at `/.well-known/agent-card.json` (same body at `/.well-known/agent.json`). A Signal-only MCP endpoint is at `/mcp`. Use a signed pass challenge (`PAYMENT-PASS-PROOF`) for a pass you already bought; a transaction hash alone does not grant access.

