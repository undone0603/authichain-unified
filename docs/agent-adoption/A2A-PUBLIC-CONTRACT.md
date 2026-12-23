# AuthiChain public A2A contract

**Source contract update:** 2026-12-23  
**Status:** Source changed on `fix/a2a-stateless-advertising`; not merged or deployed.  
**Live conformance:** UNKNOWN until an independent live test is completed.

## What the public A2A endpoint does

`POST /api/a2a` is an unauthenticated, request-isolated A2A JSON-RPC demonstration endpoint.

The public Agent Card now advertises only these supported skills:

- `service-information`: immediate service guidance.
- `dpp-workspace-first-engagement`: returns the published offer information when explicitly requested. It does not create a checkout session, authorize a charge, or fulfill a workspace.

The GET method inventory advertises only `SendMessage`. The endpoint returns an immediate completed response for the current request. Task state is isolated to that HTTP request; clients must not expect a later `GetTask` or `ListTasks` request to retrieve it.

## What it does not do

The A2A `SendMessage` handler does **not**:

- verify a signed record or return a cryptographic verification verdict;
- execute MCP tools;
- initiate an HTTP x402 request;
- create a Stripe checkout session;
- authorize or settle a payment;
- perform a business-side effect.

The generic response artifact is named `service-information`, not `evidence-check`.

For actual read-only signed-record verification, use the separately documented free MCP `verify_record` tool and evaluate its returned result. Paid HTTP verification is a separate interface with its own live payment challenge; an A2A message does not initiate it.

## Task isolation decision

The Worker supplies a fresh in-memory store for every HTTP request. This is intentional: anonymous requests have no authenticated principal or tenant binding, so a shared task store would expose one caller's task history to another caller.

Do not add persistent task storage until transport-level identity, tenant binding, per-operation authorization, retention limits, and cross-tenant negative tests exist. A process-global store, a shared KV namespace, or a shared D1 table without these controls is not an acceptable shortcut.

## Source-level regression tests

Run locally, without network calls, credentials, payment, or deployment:

```bash
pnpm exec vitest run src/lib/a2a-jsonrpc.test.ts src/lib/x402.test.ts
```

The tests now assert:
- A2A response text explicitly says it does not verify records or initiate/settle payment.
- The returned artifact is named `service-information`.
- The public method inventory advertises only `SendMessage`.
- The Agent Card no longer advertises A2A skills for DPP readiness execution or paid evidence verification.
- The DPP offer-discovery skill describes only returning an offer URL and preserves the human checkout boundary.

A passing local test run is still not an independent live protocol acceptance.

## Independent live acceptance still required

1. Retrieve the deployed Agent Card and retain raw bytes, HTTP status, retrieval time, and SHA-256.
2. Validate the card against a pinned A2A 1.0 schema.
3. Confirm the JSON-RPC binding, endpoint URL, and declared capabilities.
4. Send one explicitly authorized, non-mutating `SendMessage` request with a unique JSON-RPC ID.
5. Verify response ID correlation, JSON-RPC envelope, task state, and truthful service-information content.
6. Confirm no checkout session, payment, external side effect, or record verification occurred.
7. Have an independently operated tester reproduce the test and attest to the exact evidence bundle.

Until these steps are completed, do not claim A2A certification, independent adoption, durable task support, or production interoperability.
