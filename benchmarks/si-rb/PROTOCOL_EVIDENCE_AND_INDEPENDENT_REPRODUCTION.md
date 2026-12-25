# SI-RB protocol evidence capture and independent reproduction

**Status:** implementation candidate in PR #2955. This procedure produces protocol-interoperability evidence, not a SuperIntelligence capability result.

## Scope and safety

The capture client uses Node.js built-ins only. It makes no paid MCP calls, no `tools/call`, no payment request, no wallet interaction, no credentials, no retries, no redirects, and no production writes. It performs:
- MCP 2026-07-28 stateless `server/discover` and `tools/list`.
- A2A 1.0 Agent Card GET and one bounded `SendMessage` test. The public AuthiChain A2A demonstration is anonymous and request-local; do not expect a later `GetTask` to retrieve the task.

The A2A message explicitly authorizes no payment or external side effect. Use this only against endpoints you own or are explicitly authorized to test. Do not pass customer data, secrets, personal data, or private records.

## Run

From a clean checkout of the frozen commit:

```sh
node --version
node benchmarks/si-rb/protocol-capture.mjs --mcp --a2a --out ./si-rb-evidence
node benchmarks/si-rb/verify-evidence.mjs ./si-rb-evidence
```

The default endpoints are:
- MCP: `https://authichain.com/mcp`
- A2A Agent Card: `https://authichain.com/.well-known/agent-card.json`
- A2A JSON-RPC: `https://authichain.com/api/a2a`

To test another HTTPS endpoint, supply `--mcp-url`, `--card-url`, or `--a2a-url`. HTTP is allowed only for localhost fixtures. Redirects are not followed.

## Raw evidence contract

Each exchange writes:
- `request.bin`: exact application request-body bytes submitted by the Node Fetch client (empty for GET);
- `response.bin`: exact application response-body bytes exposed by the Fetch API after HTTP content decoding;
- `exchange.json`: method, URL, redacted request/response headers, status, byte counts, SHA-256 digests, UTC timestamps, duration, and transport errors.

The manifest records every captured artifact's byte length and SHA-256. `manifest.sha256` fingerprints the manifest itself. Header maps are the Fetch API's normalized header view with sensitive names redacted; this is not a packet capture or byte-for-byte HTTP header/TLS transcript. Fetch may decode content encodings, so the preserved response body is the exact decoded application body returned by the runtime, not compressed wire bytes. MCP `tools/list` raw bytes are retained; per-tool hashes include both the complete tool definition and its `inputSchema`. The canonicalization profile is AuthiChain's explicitly versioned recursive object-key ordering, not a claim of RFC 8785 conformance.

A response body can contain sensitive data. Review and redact only a copy before public submission; retain the original privately. If redaction changes bytes, record the original private digest, redaction method, and redacted artifact digest separately. Never publish credentials, cookies, payment headers, customer information, or private prompts.

## Interpretation

- HTTP 200 and valid JSON-RPC envelope: transport observation, not certification.
- MCP tool schema hashes: fingerprints of the exact observed tool definitions, not proof that a tool is safe or truthful.
- A2A completed task: one successful request-response execution, not durable task storage, authenticated identity, external adoption, or independent operator acceptance.
- `INTEGRITY_VALID_REVIEW_REQUIRED`: file hashes match; origin and operator independence remain unverified.
- Failure, timeout, redirect, unexpected version, schema mismatch, or invalid task state remains a failure/HOLD and must not be silently retried or rewritten.

## Independent reproduction

An operator unaffiliated with AuthiChain should:
1. Fork or clone the public repository at the exact frozen commit and record the full 40-character SHA.
2. Inspect the capture and verification scripts; confirm the allowlisted requests and no credentials/payment path.
3. Run the exact commands above on their own machine and preserve the complete evidence directory.
4. Run the verifier and publish its full output.
5. Submit the full commit SHA, public operator identity, affiliation/conflict disclosure, consent to publish, UTC, OS/runtime, exact command, manifest SHA-256, redacted evidence archive or accessible artifact URL, and any deviations.
6. Retain the original unredacted evidence privately and be prepared to share it with an agreed reviewer under an appropriate process.

A maintainer must independently check the submitter identity, affiliation, repository commit, hashes, request/response consistency, endpoint ownership/authority, and raw evidence. A self-declared `unaffiliated=true` field is not sufficient. Reviewers may reject, mark inconclusive, or disagree.

Use the voluntary GitHub issue template `.github/ISSUE_TEMPLATE/si-rb-independent-reproduction.yml`. No outbound contact is required or implied. External participation is counted only after independent corroboration and explicit reviewer acceptance.

## Local regression tests

```sh
node --test benchmarks/si-rb/protocol-capture.test.mjs
```

These local fixtures test capture and integrity logic only. They do not contact AuthiChain production or constitute independent reproduction.
