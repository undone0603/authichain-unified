# Base Read-Only Evidence API — Security Review Record

**Review type:** internal adversarial design/code review  
**Initial review baseline:** `260f56de132ebac41f98cb64a4ac251ef5fe6f91`  
**Subsequent hardening:** receipt consistency, strict status validation, transfer-log validation, CI test inclusion, and retention/comparison of both providers' full raw transaction/receipt objects were added after that baseline; the exact final head still requires fresh independent review.  
**Status:** preliminary; NOT an independent security audit or acceptance  
**Production status:** HOLD; no deployment or credentials configured

## Scope

Reviewed the Base read-only evidence handler, Worker route placement, Wrangler route, tests, and Coinbase demonstration boundaries. The initial review focused on RPC response integrity, chain identity, transaction/receipt binding, log provenance, request authority, and claims made by the evidence digest. Later code changes expanded the response to retain both raw provider evidence sets and compare complete normalized transaction/receipt objects; those changes have not yet received independent review.

## Findings and remediation

| Finding | Severity | Disposition |
|---|---|---|
| Transaction and receipt could disagree on block number/hash while both hashes matched the requested transaction | High | Fixed in branch: require transaction/receipt block identity equality before accepting receipt evidence |
| Unknown receipt status values could be treated as a failed transaction | Medium | Fixed in branch: accept only canonical EVM receipt status `0x0` or `0x1` |
| Transfer logs returned by an RPC were not checked for expected contract, Transfer topic, three topics, valid transaction hash, block/index fields, or indexed addresses | High | Fixed in branch: validate the log envelope and decoded address topics; ignore removed logs |
| Focused Vitest file was not included in the worker package test script | Medium | Fixed in branch: include `src/base-readonly-api.test.ts` in the worker test script |
| Handler source comment and product documentation contradicted the actual Worker mount | Low | Fixed in branch: document the existing route mount and preserve production HOLD |
| Two distinct hostnames could be misrepresented as proof of two independent operators | High | Partially mitigated: result and docs describe hostname comparison only; demo manifest requires distinct operator labels and explicitly states operator independence must be independently checked |

## Current security controls

- Server-configured HTTPS RPC endpoints only; no caller-supplied RPC URL or arbitrary JSON-RPC method.
- Base chain ID 8453 checked before chain reads.
- JSON-RPC envelope ID/version checked.
- Transaction hash and receipt transaction hash bound to requested hash.
- Transaction/receipt block number and block hash must agree.
- Receipt status restricted to success/failure values.
- Receipt block hash checked against the block fetched by height.
- Bounded block ranges and bounded transfer result count.
- Transfer log contract/topic/address/hash/index fields validated.
- GET-only API; bearer token required; token length floor 32; constant-time comparison helper.
- Private/no-store response headers.
- No signing, wallet keys, transaction construction, send, or broadcast capability.

## Residual risks / acceptance blockers

1. **Provider independence is not self-proving.** Different hostnames do not establish different legal operators, upstream nodes, cloud regions, or data dependencies. The response now retains both providers' raw transaction and receipt objects and includes both in the evidence digest, but operator independence still requires external verification. The live demo must identify providers and an independent reviewer must validate their operation/provenance.
2. **No production rate limiter, tenant isolation, usage metering, key rotation workflow, abuse monitoring, or operational SLA.** The API must remain disabled until these are reviewed and configured.
3. **The SHA-256 digest is a deterministic integrity fingerprint, not a signature, timestamp authority, or proof of who collected the evidence.** A signed receipt requires separate key custody and verifier acceptance.
4. **A successful chain receipt does not establish payer identity, customer independence, application-level x402 settlement, service delivery, or buyer acceptance.** Those require separate AgentZ/checkout/delivery records.
5. **Address history is bounded ERC-20 Transfer-event retrieval only.** Native ETH transactions, arbitrary all-token discovery, and complete wallet history require a separately reviewed indexer.
6. **The API has no deployed route-level production test, no production secret, and no live mainnet evidence package yet.**
7. **Exact-head required CI and independent review/acceptance remain outstanding.** Mocked tests and local smoke checks are not substitutes.

## Independent reviewer checklist

The reviewer must be outside the implementation author and must record identity, organization/affiliation, review date, exact commit SHA, test environment, raw command output, findings, remediation references, and a signed acceptance or explicit rejection.

Required adversarial cases:

- wrong chain ID; malformed JSON-RPC envelope; mismatched request ID; RPC timeout/HTTP error;
- transaction/receipt hash mismatch; transaction/receipt block mismatch; unknown receipt status;
- null transaction with non-null receipt; receipt block missing or noncanonical;
- cross-provider mismatch, outage, same hostname, and two hostnames controlled by one operator;
- malformed/wrong-contract Transfer logs, removed logs, duplicate logs, invalid topics, excessive ranges/results;
- missing/short/incorrect bearer token; non-GET method; malformed paths and query parameters;
- proof that no caller input can select an arbitrary upstream URL or invoke write/sign/send RPC methods;
- route precedence and regression tests on the actual Worker entry point.

## Acceptance rule

No self-approval. No production secret, deployment, merge, or commercial claim of independent acceptance until exact-head CI passes, an independent reviewer signs the report, and the owner separately approves the release.
