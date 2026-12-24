# AuthiChain 2.0 — Product and A2A Interoperability Foundation

**Status:** proposal / implementation roadmap. This document does not assert production readiness, independent acceptance, or a completed protocol upgrade.

## 1. Product definition

AuthiChain 2.0 is the trust and evidence layer for autonomous software interactions. It should let an organization answer, with verifiable records:

1. **Who is the agent?** Resolve its identity and inspect the provenance and integrity of its Agent Card and advertised capabilities.
2. **What may it do?** Evaluate explicit, scoped authorization before an operation is attempted.
3. **What happened?** Preserve the exact request, response, timestamps, correlation identifiers, task lifecycle, and cryptographic digests.
4. **Can the result be trusted?** Verify signatures, policy decisions, evidence integrity, and provenance independently of the component that produced the result.
5. **What may settle?** Bind any payment or commercial settlement to an authorized scope and a verifiable execution result; never infer payment or acceptance from a successful transport response.

The product is not a generic agent marketplace, an unrestricted autonomous executor, or a claim that a transport-level response proves the underlying work was correct.

## 2. Product architecture

Keep the trust model consistent across MCP, A2A, HTTP APIs, and vertical applications:

- **Identity and discovery:** canonical Agent Cards, versioned descriptors, domain and key provenance, and explicit protocol/interface negotiation.
- **Authorization:** policy evaluation with least privilege, audience and scope binding, expiry, replay controls, and explicit human approval for sensitive operations.
- **Execution boundary:** adapters for MCP and A2A that enforce the same authorization and evidence rules; default to read-only or harmless operations.
- **Evidence ledger:** append-only event records that preserve raw exchanges, normalized interpretation, timestamps, correlation/task IDs, source/runtime identity, and SHA-256 digests.
- **Verification:** independent verification of signatures, hashes, policy decisions, and protocol conformance; producer self-tests remain distinct from independent acceptance.
- **Settlement:** optional x402 / Stripe / other settlement adapters gated by an authorized commercial scope, verified execution evidence, and reconciled payment records.
- **Operator control:** clear HOLD / PASS / FAIL / UNKNOWN states, reviewable evidence bundles, and explicit approval gates for irreversible or externally consequential actions.

## 3. A2A interoperability capability track

The standards target is the released **A2A 1.0** specification. “A2A 2.0” in this roadmap means AuthiChain's next-generation A2A capability set, not a claim that a formal A2A 2.0 release exists.

### Required capabilities

1. Discover Agent Cards from explicitly supplied or trusted registry URLs; preserve raw bytes, HTTP status/headers, retrieval time, and SHA-256.
2. Select only an interface and protocol version actually advertised by the card. Do not guess endpoints or silently downgrade.
3. Support A2A 1.0 JSON-RPC methods with schema-validated request/response envelopes, request-ID matching, bounded timeouts, and explicit authentication.
4. Send a clearly labeled, harmless inquiry only when the operator explicitly enables transmission.
5. Capture every exchange as a separate evidence event: raw request/response bytes, redacted request headers, response headers, timestamps, elapsed time, JSON-RPC ID, message ID, context ID, task ID, HTTP status, parse/validation outcome, and SHA-256 digests.
6. Track tasks using the protocol's task retrieval/update mechanisms, with bounded polling, cancellation only when explicitly authorized, and no unbounded retries.
7. Validate task state transitions and correlate all updates to the initiating message and task.
8. Verify signed Agent Cards and declared security requirements; never invent credentials or bypass an authentication challenge.
9. Add negative tests for malformed cards, unadvertised bindings, HTTP errors, JSON-RPC errors, mismatched IDs, missing task IDs, timeouts, redaction, and hash reproducibility.
10. Run independent interoperability checks against agents on distinct platforms. Multiple agents hosted by one platform count as multiple endpoints, not independent platform diversity.

### Current A2A status

- A prototype POST-capable client exists on `feat/a2a-post-probe`.
- It is opt-in and advertises A2A 1.0 JSON-RPC; its initial implementation records the Agent Card and one request/response exchange.
- The prototype has not been runtime-tested in this environment. No real A2A POST has been transmitted, and no remote task ID or response hash has been established.
- The immediate engineering work is to validate the client, add task lifecycle retrieval and per-exchange evidence, and run it from a free, authorized environment with outbound HTTPS. Do not represent GET discovery as an A2A conversation.

### Existing repository assets to reuse

The repository already contains useful A2A acceptance groundwork that this roadmap extends rather than replaces:

- `docs/agent-adoption/A2A-INDEPENDENT-ACCEPTANCE.md` — offline acceptance matrix separating discovery, protocol exchange, task semantics, security, and independent adoption. Its stated review date and source baseline are historical; refresh them before relying on it as current evidence.
- `scripts/alliances/a2a-card-evidence-audit.mjs` and `scripts/alliances/a2a-card-evidence-audit.test.mjs` — descriptor-only card checks with negative cases; these do not establish live task acceptance.
- `scripts/alliances/a2a-card-offline-audit.mjs` — local raw-card hash and shape audit; explicitly not official schema/TCK conformance or live transport.
- `scripts/a2a_post_probe.py` on `feat/a2a-post-probe` — opt-in POST client under review in draft PR #2976.

The current main-branch README describes AuthiChain's physical-world verification core. The 2.0 program should connect that same trust model to autonomous software interactions without weakening the original identity, attestation, and independent-verification boundaries.

## 4. Delivery phases and acceptance gates

### Phase 0 — Baseline and inventory
- Inventory current public endpoints, Agent Cards, MCP descriptors, signing keys, authorization policies, data stores, deployment surfaces, and existing evidence formats.
- Identify source/deployment drift and classify each claim as source assertion, self-test, external observation, independent verification, or customer acceptance.
- Output: versioned architecture map and a list of unresolved risks. No production mutations.

### Phase 1 — A2A client conformance
- Harden the POST probe and task lifecycle client.
- Add deterministic tests and machine-readable evidence schema.
- Obtain real POST evidence from at least two endpoints; separately identify platform diversity.
- Output: reproducible evidence bundles with independent review. No claim of interoperability acceptance until an external verifier reproduces the result.

### Phase 2 — Unified authorization and evidence
- Make MCP and A2A adapters use the same policy decision contract and evidence envelope.
- Ensure deny-by-default behavior for unapproved actions and prevent secrets from entering evidence artifacts.
- Add replay, expiry, correlation, and tamper-detection tests.
- Output: test-backed adapter parity and a reviewable security boundary.

### Phase 3 — Independent verification and operator workflow
- Provide a verifier that can validate evidence without trusting the producing adapter.
- Define stable PASS / FAIL / HOLD / UNKNOWN semantics and preserve raw evidence alongside derived conclusions.
- Output: independently reproducible verification report and documented limitations.

### Phase 4 — Commercially bounded settlement
- Bind a paid verification or execution to a named buyer, written scope, explicit authorization, settled payment, delivery, and buyer acceptance.
- Keep settlement adapters disabled unless the exact payment path and authority are approved.
- Output: reconciled payment and acceptance evidence. Outreach, contract signature, spending, and binding commitments remain separately authorized.

## 5. Release gates

AuthiChain 2.0 must not be described as production-ready until all applicable gates pass:

- Architecture and threat model reviewed.
- Protocol conformance tests pass for every advertised binding.
- Authorization tests prove default-deny and scope enforcement.
- Raw evidence is complete, redacted correctly, hash-verifiable, and independently reproducible.
- Agent identity and signed metadata are verified where supported.
- Task lifecycle and failure handling are tested, including partial and ambiguous outcomes.
- Source and deployed runtime identities are reconciled.
- No unresolved critical security findings.
- Production rollout has explicit owner approval and a tested rollback path.
- Commercial claims are backed by written buyer acceptance and reconciled settlement evidence.

## 6. Operating constraints

- Prefer existing free tiers and repository-hosted CI; no paid VM, paid credits, or new discretionary spend.
- No production deployment, merge, signing, payment, irreversible mutation, or external outreach without the required explicit approval.
- Keep credentials out of Git and redact them from evidence.
- A passing self-test is not independent verification; an HTTP 2xx is not task success; task completion is not buyer acceptance; a proposal is not revenue.
- Keep existing buyer opportunities open without duplicate follow-ups into silence.

## 7. Immediate next actions

1. Review the existing `feat/a2a-post-probe` implementation and add protocol-conformant task retrieval plus per-exchange evidence.
2. Add deterministic tests and obtain CI results on the exact proposed commit.
3. Identify a free, authorized POST execution route; if none is available, keep the live-exchange gate explicitly blocked rather than fabricate evidence.
4. Complete a read-only product/runtime inventory and map current MCP, A2A, authorization, verification, and settlement surfaces to this architecture.
5. Publish a bounded, evidence-backed pilot only after the product and external verification gates are satisfied.
