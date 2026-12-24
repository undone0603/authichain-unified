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
