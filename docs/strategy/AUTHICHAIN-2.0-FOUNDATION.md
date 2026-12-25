# AuthiChain 2.0 — Product and A2A Interoperability Foundation


## MCP negotiation and tooling

The provider-neutral MCP negotiation sequence, proposed capability-exchange profile, peer agenda, tooling boundaries, and independent-adoption scorecard are maintained in [`MCP-NEGOTIATION-AND-TOOLING-STRATEGY.md`](./MCP-NEGOTIATION-AND-TOOLING-STRATEGY.md). The existing production `negotiate` call remains quote-only; the proposed intent/evidence capability-exchange mode is not yet implemented.

**Status:** proposal / implementation roadmap. This document does not assert production readiness, independent acceptance, or a completed protocol upgrade.

## 1. Product definition

AuthiChain 2.0 is the **authenticated portable-intent and independently verifiable execution-evidence layer** for autonomous software interactions. Its primary differentiation is not another payment rail. It is the trust boundary that lets a principal authorize an agent in a portable, bounded form, then lets a party independent of the executing agent verify what was actually attempted, what happened, and whether the result satisfied that authorization.

The product should let an organization answer, with verifiable records:

1. **Who is acting, for whom?** Resolve agent identity, operator/principal binding, key provenance, and the provenance and integrity of its Agent Card and advertised capabilities.
2. **What was authorized?** Capture authenticated, portable intent: principal, agent/delegate, permitted action, target/merchant, scope, constraints, budget/currency where relevant, expiry, nonce, delegation chain, and approval evidence.
3. **Was the action within that intent?** Verify the proposed execution against the approved intent and policy before allowing an external side effect; fail closed on missing, invalid, expired, replayed, or out-of-scope authorization.
4. **What actually happened?** Preserve raw protocol exchanges, timestamps, correlation identifiers, task lifecycle, runtime provenance, and cryptographic digests as a tamper-evident evidence bundle.
5. **Can an independent party verify it?** Validate intent signatures and scope, evidence integrity, protocol semantics, execution outcome, and fulfillment claims without trusting the producing agent or adapter.
6. **What may settle?** Treat payment as an optional downstream adapter. Where used, bind payment authorization and settlement records to the approved intent and independently verifiable execution evidence; never infer fulfillment, correctness, or buyer acceptance from a payment or transport response.

The core product is the portable intent record, the policy decision, and the independently verifiable execution evidence connecting them. Payment authorization, credential issuance, tokenization, payment-network risk decisions, and settlement belong to payment providers. AuthiChain is not a generic agent marketplace, an unrestricted autonomous executor, or a replacement payment network.

## 2. Product architecture

Keep the trust model consistent across MCP, A2A, HTTP APIs, and vertical applications. The architecture is organized around two first-class artifacts—**Portable Intent** and **Execution Evidence**—with identity, policy, and independent verification binding them together:

- **Agent identity and provenance:** canonical Agent Cards, stable agent identifiers, operator/principal binding, versioned descriptors, domain and key provenance, registration/revocation state, and explicit protocol/interface negotiation.
- **Portable Intent:** a canonical, signed, versioned authorization object that can travel across agent platforms and execution protocols. It binds principal, agent/delegate, permitted action, audience/target, constraints, amount/currency or budget where relevant, expiry, nonce, delegation, and authenticated approval evidence. Provider-specific proof tokens may be referenced opaquely; proprietary credentials are not assumed.
- **Policy decision point:** verify the intent signature, issuer/trust chain, freshness, audience, scope, limits, revocation, and replay/idempotency controls. Produce a reason-coded decision tied to the exact intent version and policy version. Default deny.
- **Execution boundary:** MCP and A2A adapters enforce the same authorization decision before side effects and bind every invocation and task update to the intent ID/version.
- **Execution Evidence:** append-only, tamper-evident event records preserving raw exchanges, normalized interpretation, timestamps, correlation/task IDs, source/runtime identity, policy decision, and cryptographic digests. Preserve raw evidence alongside derived claims.
- **Independent verification:** a separately operable verifier validates signatures, intent-to-action scope, hashes, protocol semantics, task lifecycle, and fulfillment evidence without trusting the producing agent or adapter. Producer self-tests remain distinct from independent acceptance.
- **Optional settlement adapters:** x402 / Stripe / other payment integrations are downstream and replaceable. They consume an already authorized intent and reference independently verifiable execution evidence; they do not define AuthiChain's core product or substitute for execution/fulfillment verification.
- **Operator control:** clear HOLD / PASS / FAIL / UNKNOWN states, reviewable portable evidence bundles, and explicit approval gates for irreversible or externally consequential actions.

## 2.2 Initial provider-neutral schema artifacts

The first schema milestone is now represented by experimental v0.1.0 artifacts on this branch:

- `schemas/portable-intent/0.1.0/schema.json` — signed, versioned authorization object.
- `schemas/execution-evidence/0.1.0/schema.json` — ordered event envelope bound to the exact intent digest.
- `docs/specs/PORTABLE-INTENT-AND-EXECUTION-EVIDENCE-0.1.0.md` — canonicalization, signing, digest chaining, cross-field verification, privacy, outcome semantics, and conformance requirements.

These are schema and specification artifacts only. They do not implement signature verification, nonce consumption, policy enforcement, adapters, storage, or a production verifier. The schemas use JSON Schema Draft 2020-12; semantic and cryptographic validation remains mandatory outside JSON Schema. Version 0.1.0 is experimental and rejects unknown fields; compatibility, extension rules, and independent multi-implementation conformance remain open gates.

## 2.1 Strategic differentiation and product boundary

**AuthiChain's category:** portable authorization plus independent execution assurance for autonomous software.

The product's core transaction is not a payment. It is:

1. A principal authenticates and approves a bounded intent.
2. The intent is bound to an identified agent/delegate and can be presented across supported agent platforms and protocols.
3. A policy decision validates the exact action against that intent before execution.
4. MCP/A2A execution produces a tamper-evident evidence trail linked to the intent.
5. An independent verifier checks whether the observed execution and result conform to the authorized intent.
6. A relying party receives a portable verification record. Payment, if any, remains an optional provider-owned process that can reference this record.

**Non-goals:** issuing payment credentials, operating a card network, replacing issuer/acquirer authorization, creating a proprietary wallet as the central product, or claiming that tokenization alone proves an agent acted within intent or fulfilled the requested work.

**Differentiation test:** if all payment adapters were removed, AuthiChain must still deliver its primary value: a portable authenticated intent, enforceable policy decision, complete execution evidence, and independently verifiable result. If those capabilities depend on a specific payment provider, the architecture has failed this product principle.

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

### Phase 2 — Portable intent and execution evidence
- Define a canonical, signed, versioned Portable Intent schema with principal/agent binding, delegation, audience, action scope, limits, expiry, nonce, and approval evidence.
- Define an interoperable evidence envelope that binds each MCP/A2A invocation, task transition, policy decision, and result to the exact intent ID/version.
- Make adapters enforce the same intent verification and policy decision contract before any side effect.
- Ensure deny-by-default behavior and prevent secrets from entering evidence artifacts.
- Add replay, expiry, revocation, scope-drift, correlation, and tamper-detection tests.
- Output: portable intent and evidence schemas, test-backed adapter parity, and a reviewable security boundary.

### Phase 3 — Independent verification and operator workflow
- Provide a separately operable verifier that can validate the intent signature and authority chain, exact authorized scope, evidence integrity, protocol semantics, task lifecycle, and fulfillment claims without trusting the producing adapter.
- Define stable PASS / FAIL / HOLD / UNKNOWN semantics and preserve raw evidence alongside derived conclusions.
- Make the portable verification receipt usable by a relying party that did not operate the agent or execution adapter.
- Output: independently reproducible verification report and documented limitations.

### Phase 4 — Optional payment and commercial reconciliation
- Treat payment rails as replaceable integrations, not the product's strategic center.
- Where a buyer workflow requires payment, bind provider authorization, voucher/token references, redemption, and settlement records to the same Portable Intent and independently verifiable Execution Evidence.
- Keep settlement adapters disabled unless the exact payment path and authority are approved.
- Output: reconciled payment evidence alongside, but distinct from, intent authorization, execution verification, delivery, and buyer acceptance. Outreach, contract signature, spending, and binding commitments remain separately authorized.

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


## 8. External agentic-commerce benchmarks: Mastercard and American Express

This section records a requirements benchmark, not a partnership, certification, integration, or claim of equivalence. Public product descriptions can change; re-check the linked specifications before implementation.

### 8.1 Mastercard Agent Pay / Agent Connect

Mastercard's published Agent Pay trust framework describes five pillars: **identity, intent, controls, trusted execution, and intelligence**. Its Agent Pay materials describe registered agents, network-tokenized credentials, verifiable intent and consent. Agent Connect adds merchant/catalog discovery and commerce orchestration. Mastercard's Agent Pay for Machines materials describe bounded machine payments, including budgets/limits and digitally signed payment vouchers in its early-access model.

AuthiChain alignment requirements:

1. **Agent identity and provenance**
   - Maintain a stable agent identifier, verified operator/controller relationship, key provenance, registration status, descriptor version history, and revocation state.
   - Bind each execution evidence bundle to the agent identity and the identity-verification method/version.
   - Treat a public Agent Card or domain association as a discovery signal, not proof of operator identity by itself.

2. **Verifiable intent and consent**
   - Represent the authorizing principal, intended action/product/service, merchant or recipient constraints, maximum amount/currency, quantity or other material limits, expiry, delegation chain, and approval event in a canonical intent object.
   - Preserve the human-authenticated approval evidence and a stable intent identifier.
   - Bind any payment credential or voucher to the authorized intent and reject changed merchant, amount, scope, or expired intent unless a fresh authorization is obtained.

3. **Policy controls**
   - Enforce default-deny, least privilege, amount and merchant limits, expiry, replay prevention, idempotency, and explicit approval thresholds.
   - Record the policy version and decision inputs/outputs for each attempted action.
   - Fail closed on missing, invalid, conflicting, or unverifiable policy/intent evidence.

4. **Trusted execution and evidence**
   - Preserve raw protocol exchanges, task lifecycle, timestamps, correlation identifiers, agent/runtime provenance, and content hashes.
   - Distinguish an authenticated agent from an authorized action, an accepted payment authorization, a completed task, and correct fulfillment.
   - Support independent validation of signatures, hashes, protocol semantics, authorization decisions, and fulfillment evidence.

5. **Risk intelligence and dispute support**
   - Define auditable risk signals and escalation reasons; do not silently convert opaque scores into authorization.
   - Preserve relevant cart/order context, amendments, cancellations, delivery/fulfillment evidence, and dispute-relevant records subject to data minimization.
   - Provide an explainable decision record and evidence export; avoid retaining sensitive payment credentials or unnecessary personal data.

6. **Bounded machine settlement**
   - Specify an adapter boundary for x402 or signed-voucher flows with explicit issuer, payee, network, currency, budget, expiry, nonce/replay controls, and redemption/settlement state.
   - Keep payment authorization, voucher issuance, redemption, and final settlement as separate evidence states.
   - Require explicit owner approval before enabling a live payment adapter. This roadmap does not implement or enable one.

### 8.2 American Express Agentic Commerce Experiences (ACE)

American Express announced its ACE Developer Kit on April 14, 2026. Its published service model includes Agent Registration, Account Enablement, Intent Intelligence, Payment Credentials, and Cart Context. Amex stated that Agent Registration and Cart Context were still under development at announcement; its public ACE page subsequently described Account Enablement, Intent Intelligence, and Payment Credentials specifications as available from April 14, 2026, while Agent Registration and Cart Context remained under development. Amex also announced an intended Amex Agent Purchase Protection commitment for eligible registered-agent purchases, subject to terms; this roadmap must not represent that protection as generally available or applicable to AuthiChain.

On October 13, 2026, Amex published its Intent Intelligence framework. The public description includes capturing customer instructions and constraints (such as merchant and maximum budget), customer authentication/approval, an Intent ID, a Proof of Intent Token, and scoping a digital payment credential to the authorized intent. The intent reference is designed to remain usable as a control across the transaction lifecycle and to support authorization, fraud prevention, and dispute resolution.

AuthiChain alignment requirements:

1. **Principal-to-agent-to-instrument relationship:** model the human/principal, registered agent, delegated authority, and payment-instrument reference as distinct identities. Never store raw card credentials in AuthiChain evidence.
2. **Intent lifecycle:** support create, authenticate/approve, amend, expire, revoke, and consume states. Persist an immutable version history and stable intent identifier; an amendment must not silently overwrite the prior approved intent.
3. **Proof-of-intent binding:** support an opaque external proof/token reference and issuer/verifier metadata without assuming access to proprietary Amex credentials or APIs. Verify that the proof's scope matches the proposed action before proceeding.
4. **Credential scope:** require payment credentials to be purpose-, merchant-, amount-, currency-, and time-bounded where the provider supports those controls. Record only safe references and validation outcomes, never secret credential material.
5. **Cart/order context:** preserve a privacy-minimized snapshot or digest of material cart attributes used in authorization (merchant, line-item identifiers/descriptions where permitted, quantity, total, tax/shipping, currency, and material changes). Revalidate material changes against intent.
6. **Dispute and customer support evidence:** produce a chronological, exportable record connecting approved intent, agent identity, policy decision, cart/order context, execution, authorization result, fulfillment, and any amendment/reversal.
7. **Protection boundary:** record the applicable issuer/network protection program and its terms/version only when independently confirmed for the specific transaction. Do not imply that AuthiChain grants, extends, or substitutes for issuer protection.

### 8.3 Shared requirements and AuthiChain's intended boundary

The common benchmark is not simply “agent identity plus tokenized payment.” Both networks emphasize a verified agent, authenticated customer intent, bounded controls, tokenized credentials, and transaction context. AuthiChain's proposed role is the protocol-neutral evidence and independent-verification layer across agent identity, delegated intent, MCP/A2A execution, fulfillment, and payment evidence. Network/issuer registration, payment credential issuance, authorization decisions, fraud models, cardholder protection, and settlement remain the responsibility of the relevant payment provider unless a separately documented and authorized integration establishes otherwise.

No Mastercard or American Express integration, certification, partner status, access to private developer specifications, or live payment capability is asserted by this document.

### 8.4 Documentation acceptance tests

These are normative design/verification tests for future implementation. They are not claimed as implemented or passed by this documentation change.

| ID | Scenario | Required result / evidence |
| --- | --- | --- |
| PORT-INTENT-01 | A valid authenticated intent is presented to two supported protocol adapters | Both adapters resolve the same canonical intent ID/version and enforce equivalent principal, audience, action, and limit constraints; protocol-specific wrappers do not change its meaning. |
| PORT-INTENT-02 | Intent is altered, signed by an untrusted key, or presented by an unauthorized delegate | Reject before side effects; identify the failed signature, trust-chain, delegation, or scope check. |
| PORT-INTENT-03 | A relying party receives an intent without access to the originating agent platform | It can validate the portable signature/proof and issuer metadata using documented trust material, or receives explicit HOLD/UNKNOWN when required trust material is unavailable. |
| PORT-EVIDENCE-01 | An independent verifier receives an evidence bundle without access to the producer's database or runtime | It can validate hashes, signatures, intent binding, protocol semantics, and task correlation from the exported bundle alone, or returns a precise HOLD/UNKNOWN reason for missing evidence. |
| PORT-EVIDENCE-02 | Producer reports success but the independent verifier cannot reproduce or validate the claim | No PASS; report the exact unverified claim and missing evidence. |
| PORT-EVIDENCE-03 | Payment succeeds but the execution evidence is absent or fails verification | Payment status remains separately recorded; execution/fulfillment verification is FAIL or HOLD and must not be represented as successful completion. |
| PORT-EVIDENCE-04 | An event is unsigned, signed by an untrusted/revoked key, or its signing key does not bind to the event actor | Reject the event or return HOLD when trust material is unavailable; a hash chain without actor-authenticated signatures is never sufficient for PASS. |
| PORT-EVIDENCE-05 | Producer includes a PASS conclusion but is also the claimed verifier, or no independently authenticated verifier report exists | Do not accept the conclusion as independent verification; return UNKNOWN/FAIL until a distinct verifier recomputes and signs its report. |
| EXT-IDENT-01 | Agent presents an unknown, revoked, expired, or mismatched identity/key | Deny execution; emit a reason-coded decision; preserve the identity and registry evidence used. |
| EXT-IDENT-02 | Two agents share a hosting platform but have distinct agent identifiers | Keep agent identity distinct; do not count shared hosting as independent platform diversity. |
| EXT-INTENT-01 | No authenticated intent or approval exists | Default-deny; no payment credential/voucher request or external action. |
| EXT-INTENT-02 | Merchant, payee, item, amount, currency, or scope exceeds approved intent | Reject before execution/payment; record expected versus observed attributes without exposing secrets. |
| EXT-INTENT-03 | Intent is expired, revoked, replayed, or superseded | Reject; prove nonce/idempotency and version checks; preserve prior intent history. |
| EXT-INTENT-04 | Intent is amended after approval | Require a new authenticated approval; retain both versions and their relationship. |
| EXT-POLICY-01 | Policy is missing, ambiguous, or unavailable | Fail closed with HOLD/FAIL and no external side effect. |
| EXT-PAY-01 | Token/voucher is used with wrong merchant, amount, currency, audience, expiry, or nonce | Reject before redemption; retain only safe token references and verification result. |
| EXT-CART-01 | Cart total or material line item changes after intent approval | Re-evaluate against intent; require reapproval when outside authorized bounds. |
| EXT-EVID-01 | Evidence bundle is modified, incomplete, or has a mismatched digest | Independent verifier detects tampering/incompleteness and refuses PASS. |
| EXT-EXEC-01 | Payment authorization succeeds but fulfillment fails or is unproven | Report payment and fulfillment as separate states; do not label the order successfully fulfilled. |
| EXT-DISPUTE-01 | Reviewer requests an audit of an agent-driven purchase | Export a chronological, privacy-minimized chain linking principal approval, agent, intent, policy, cart, execution, payment, and fulfillment evidence. |
| EXT-PRIV-01 | Evidence capture encounters raw card data, access tokens, or other secrets | Redact or reject capture; verify secrets are absent from stored artifacts and logs. |
| EXT-PROTECT-01 | An issuer protection program is mentioned but eligibility/terms are not verified | Mark protection status UNKNOWN; do not claim coverage or imply AuthiChain provides it. |
| EXT-INTEROP-01 | Provider-specific proof or token cannot be independently validated by AuthiChain | Preserve opaque reference and provider response; mark verification HOLD/UNKNOWN rather than inventing validation. |

**Acceptance rule:** each test must have deterministic positive and negative fixtures, a documented expected decision, and evidence assertions. A test passing against a mock proves only the implementation's behavior under that fixture; it does not prove issuer/network acceptance, production availability, partner certification, or independent real-world interoperability.

### 8.5 Source references

- Mastercard, Agent Pay overview: https://www.mastercard.com/us/en/business/artificial-intelligence/mastercard-agent-pay.html
- Mastercard, Agent Connect overview: https://www.mastercard.com/global/en/business/artificial-intelligence/mastercard-agent-connect.html
- Mastercard, Agent Pay for Machines (June 10, 2026): https://www.mastercard.com/us/en/news-and-trends/press/2026/june/mastercard-launches-agent-pay-for-machines.html
- Mastercard, Agent Pay for Machines Early Access / voucher workflow: https://www.mastercard.com/global/en/news-and-trends/press/2026/october/Mastercard-Agent-Pay-for-Machines-in-action.html
- Mastercard, Agent Pay Acceptance Framework: https://www.mastercard.com/global/en/news-and-trends/stories/2025/lady-gaga-dance-contest-abracadabra-fan-version/scaling-agentic-commerce-with-trust.html
- Mastercard, Verifiable Intent: https://www.mastercard.com/us/en/news-and-trends/stories/2026/verifiable-intent.html
- Mastercard, Trust for Agentic Commerce white paper (five pillars): https://www.mastercard.com/content/dam/mccom/shared/news-and-trends/stories/2026/trust-for-agentic-commerce-white-paper/Trust%20for%20agentic%20commerce%20white%20paper.pdf
- American Express, ACE Developer Kit announcement (April 14, 2026): https://www.americanexpress.com/en-us/newsroom/technology-innovation/american-express-debuts-agentic-commerce-experiences-ace-devel/
- American Express, ACE overview and service availability: https://www.americanexpress.com/en-us/company/agentic-commerce/
- American Express, Intent Intelligence Framework (October 13, 2026): https://www.americanexpress.com/en-us/newsroom/technology-innovation/intent-intelligence-framework-agentic-commerce/

## 9. Immediate next actions

1. Review the existing `feat/a2a-post-probe` implementation and add protocol-conformant task retrieval plus per-exchange evidence.
2. Add deterministic tests and obtain CI results on the exact proposed commit.
3. Identify a free, authorized POST execution route; if none is available, keep the live-exchange gate explicitly blocked rather than fabricate evidence.
4. Complete a read-only product/runtime inventory and map current MCP, A2A, authorization, verification, and settlement surfaces to this architecture.
5. Publish a bounded, evidence-backed pilot only after the product and external verification gates are satisfied.
