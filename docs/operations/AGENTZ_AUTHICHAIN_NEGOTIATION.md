# AgentZ → AuthiChain zero-budget quote negotiation

Status: **implemented in source and covered by deterministic offline tests; not deployed or live-executed**.

## Tool contract

The AgentZ MCP gateway exposes `authichain_negotiate` as a no-argument tool. It performs exactly one read-only MCP `tools/call` against the fixed public endpoint:

```text
https://authichain.com/mcp
```

The only permitted upstream arguments are fixed in source:

```json
{
  "service": "verify_record",
  "mode": "quote_only",
  "max_budget_usd": 0
}
```

The caller cannot select another endpoint, service, mode, budget, currency, credential, or payment rail. The gateway sends no bearer token to AuthiChain. The AgentZ caller must still authenticate to AgentZ using its existing `AGENTZ_MCP_TOKEN`.

## Fail-closed response checks

AgentZ accepts a quote only when all of the following hold:

- HTTP response is successful.
- JSON-RPC version is `2.0` and response ID exactly matches the fixed request ID.
- The MCP tool call did not return an error.
- The decoded quote identifies `verify_record` and `quote_only`.
- Status is `non_binding_quote`, price is `0`, and price status is `free`.
- `binding`, `accepted`, `payment_authorized`, `settled`, and `side_effects` are all exactly `false`.

HTTP failures, malformed JSON/SSE, mismatched IDs, tool errors, and any changed quote invariant return a bounded error result. The gateway does not retry, enqueue work, write D1, or call a payment endpoint. Upstream response bodies are not copied wholesale into the AgentZ response.

## Deterministic tests

`node --test agentz/cloudflare-mcp/worker-runtime.test.mjs` covers the fixed request and endpoint, no upstream credential, JSON and SSE response handling, response-ID correlation, quote invariants, HTTP failures, authenticated MCP access, tool registration, and rejection of caller-controlled arguments before network access.

All upstream interactions in these tests are mocked. The tests make no production network request.

## Trust boundary and limits

This proves only that AgentZ can act as a separately authenticated MCP client and obtain a constrained non-binding quote. It does **not** establish an independent issuer trust store, cryptographic Portable Intent validation, actor-signed execution evidence, independent execution verification, peer acceptance, or third-party organizational independence.

No Worker deployment, secret change, D1 write, payment, or external outreach is part of this change. A successful CI run validates the source and mocks only; the live call remains a separate operational acceptance step after an approved deployment and authenticated AgentZ invocation.

## Independent issuer trust store

A dedicated Cloudflare KV namespace named `authichain-agentz-independent-trust-store` has been provisioned for public issuer verification anchors. The Worker binding is `AUTHICHAIN_TRUST_STORE`; it is not a Worker secret and is not the MCP or dispatch access-token store. The namespace is currently empty.

The read-only resolver in `agentz/cloudflare-mcp/trust-store.mjs` accepts records under:

```text
authichain:issuer:<URL-encoded-issuer>:key:<URL-encoded-key-id>
```

Each record must be version 1 and include the exact issuer and key ID, algorithm, active/revoked status, public JWK, and provenance. Private JWK parameters are rejected. Only verification key operations are accepted. Unknown, revoked, expired, malformed, or unavailable trust records fail closed.

**No issuer key has been pinned yet.** Do not populate the namespace from an unverified source or infer an issuer key from an application secret. Before adding a key, independently authenticate its publication, issuer identity, key ID, algorithm, validity period, and revocation procedure; retain the source and review evidence in provenance. The current change supplies the separate store and resolver, not a completed cryptographic signature verifier.

## Current operational state

- The Cloudflare workers.dev subdomain for `authichain-agentz-mcp-edge` is already enabled; preview URLs remain disabled.
- The dedicated trust-store namespace exists and currently contains zero issuer-key records.
- The branch config binds the namespace to `AUTHICHAIN_TRUST_STORE`.
- No Worker deployment or secret modification has occurred.

## Acceptance-run evidence capture

The gateway now preserves the exact outbound JSON-RPC request string and exact upstream response body (JSON or SSE) in a dedicated Cloudflare KV namespace bound as `AUTHICHAIN_NEGOTIATION_EVIDENCE`. It does not put these artifacts in the issuer trust store or in the D1 task database.

Each record includes:
- UTC request-start and response-received timestamps.
- Exact raw JSON-RPC request and response strings.
- Request and response IDs, plus upstream HTTP status.
- SHA-256 digests computed over the exact UTF-8 request and response strings.
- A deterministic trust-configuration snapshot version (`sha256:<digest>`) and record count.
- Separate negotiation and cryptographic-verification statuses.
- The evidence object key and a SHA-256 digest of the stored record returned by the tool.

The Worker verifies persistence by reading the just-written artifact back and comparing the serialized bytes. If the evidence binding is unavailable or readback differs, the tool returns `evidence_persistence_failed`; it does not report acceptance success.

**Trust status is deliberately HOLD.** The trust namespace is empty today. The recorded snapshot version fingerprints its contents; it does not authenticate the namespace administrator or an issuer key. Even if a syntactically valid public JWK is later added, the resolver currently reports it as untrusted until its provenance is cryptographically authenticated through a separately established trust root. No cryptographic intent/evidence signature verification is claimed by this quote-only acceptance run.

The evidence KV archive uses unique object keys and is separate from access credentials, but KV is not an immutable/WORM ledger. The SHA-256 digests detect accidental or later payload changes when compared with a separately retained copy; they are not a producer signature or proof against an administrator who can rewrite both the object and its digest.
