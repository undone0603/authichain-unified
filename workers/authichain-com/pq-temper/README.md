# pq-temper: EXPERIMENTAL post-quantum receipt co-signatures

**Status: experimental, off by default, not authoritative.** The Ed25519 JWS
(`alg: EdDSA`, keys at `/.well-known/jwks.json`) remains the only
authoritative signature on AuthiChain x402 receipts. Nothing here changes the
JWS, its payload, the price, or the verdict.

## What it does

When the Worker secret `RECEIPT_PQ_SIGNING_KEY` is bound, a paid
`POST /api/x402/receipt` response gains one extra field next to `jws`:

```json
"receipt": {
  "format": "JWS", "alg": "EdDSA", "kid": "...", "jwks_url": "...",
  "jws": "<header>.<payload>.<sig>",
  "pq_signatures": [{
    "alg": "ML-DSA-65", "kid": "<blake3(pk) hex>", "key_set": "<blake3(mldsa_pk||slhdsa_pk) hex>",
    "keys_url": "https://authichain.com/.well-known/pq-keys.json",
    "covers": "jws", "domain": "authichain-pq-receipt/v1",
    "status": "experimental", "authoritative": false,
    "sig": "<base64url, 3309 bytes>"
  }],
  "payload": { ... }
}
```

* Signed message: `UTF-8("authichain-pq-receipt/v1\n" + <compact JWS>)`.
  Covering the whole compact JWS binds the PQ signature to the exact payload
  and to the Ed25519 signature it accompanies.
* Algorithms: pure ML-DSA-65 (FIPS 204) by default. Setting
  `RECEIPT_PQ_ALGS="ML-DSA-65,SLH-DSA-SHA2-128f"` adds a hash-based
  SLH-DSA-SHA2-128f (FIPS 205) signature, Temper's dual-seal pairing
  (about 17 KB more per receipt and about 45 ms more CPU; see Risks).
* Both are standard pure signatures with an empty context, so any
  FIPS 204/205 implementation can verify them; Temper is not required to
  verify.
* `GET /.well-known/pq-keys.json` publishes the public keys (derived from the
  secret at request time). With the secret unset it returns an empty `keys`
  list.
* Fail-quiet: unset, malformed, or failing PQ config omits `pq_signatures`;
  the receipt is otherwise byte-for-byte what it would have been.

## Files

| Path | What |
|---|---|
| `pq-temper/src/lib.rs` | Raw C-ABI wasm wrapper over Temper's CPU provider (no wasm-bindgen, zero host imports) |
| `pq-temper/build.sh` | Rebuilds `src/pq/temper_pq.wasm` and its pin file (`--locked`) |
| `src/pq/temper_pq.wasm` + `.json` | Committed build and its sha256/size pin (checked by a test) |
| `src/pq/pq-temper.ts` | Binding, signer, key document, verify path |
| `src/pq/pq-runtime.ts` | Lazy loader; does nothing unless the secret is bound |
| `src/pq/pq-keys-route.ts` | `/.well-known/pq-keys.json` |
| `scripts/pq-receipts-keygen.mjs` | Key generation; never writes into the repo |

## Enabling (not done; needs a separate decision)

```sh
node workers/authichain-com/scripts/pq-receipts-keygen.mjs \
  | npx wrangler secret put RECEIPT_PQ_SIGNING_KEY   # from workers/authichain-com
```

No key has been generated or uploaded. Rollback: `wrangler secret delete
RECEIPT_PQ_SIGNING_KEY` (the field disappears), or revert the PR.

## Randomness

`wasm32-unknown-unknown` has no OS RNG and Temper's alloc-only
`TemperEntropy::new()` falls back to a zero-fill `getrandom` there (Temper's
README warns about exactly this). This module never calls it: key generation
seeds Temper's BLAKE3 pool + ChaCha20 DRBG via `TemperEntropy::from_sources`
with 64 bytes from `crypto.getRandomValues`. Temper's CPU signers are
deterministic, so signing needs no randomness.

## Risks

* Unaudited stack: Temper 0.7.0 is pre-1.0 and has no published third-party
  audit; it wraps RustCrypto `ml-dsa 0.1.0-rc.7` and `slh-dsa 0.2.0-rc.5`,
  both pre-release.
* CPU: measured in Node 22 on aarch64, ML-DSA-65 signing p50 6.8 ms, p90
  14.6 ms, max 39 ms (rejection sampling varies per message); SLH-DSA-128f
  about 45 ms. The Workers Free plan allows 10 ms CPU per request, so the PQ
  co-signature can push a receipt request over that limit. Measure on the
  real plan before enabling; keep SLH-DSA off unless on a paid plan.
* Size: +149 KB uncompressed (+50 KB gzip) to the Worker upload;
  +~4.7 KB per receipt with ML-DSA-65, +~23 KB with both.
* Not yet in `receiptOutputSchema()` or the x402 discovery documents, so
  listings do not advertise it; the schema does not forbid extra properties.

## Attribution

Temper, Copyright 2026 Sing-Security, Apache-2.0 —
https://github.com/Sing-Security/temper. See `NOTICE`, `LICENSE-APACHE-2.0`
and `THIRD_PARTY_LICENSES.md`. Use of Temper does not imply review or
endorsement of AuthiChain by Sing-Security or L&F Asset Management LLC.
