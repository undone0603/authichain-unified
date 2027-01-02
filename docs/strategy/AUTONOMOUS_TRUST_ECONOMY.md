# AuthiChain: Trust and Economic Coordination for Autonomous Software

**Status:** Governing positioning and operating strategy  
**Date:** 2026-12-23  
**Commercial posture:** $0 discretionary spend; no paid infrastructure, credits, or outbound campaigns without explicit authorization.

## Category

AuthiChain is the trust and economic coordination layer for autonomous software.

It connects autonomous agents, applications, organizations, and human operators through independently verifiable interactions. It is not another general-purpose agent and does not claim universal certification. It provides shared infrastructure and bounded services for discoverable identity and capabilities; explicit, attributable, revocable authorization; evidence provenance and verification; MCP, A2A, API, and machine-readable service interoperability; execution accountability; and bounded commercial coordination and settlement evidence.

**Brand promise:** Trust should be verifiable, authority should be explicit, and economic activity should be accountable.

**Interaction lifecycle:** Discover → Authorize → Execute → Verify → Settle.

## Product and system roles

### AuthiChain — trust and coordination authority

AuthiChain publishes service and protocol discovery, exposes verification capabilities, evaluates evidence within declared scope, and coordinates commercial terms and acceptance evidence around bounded work.

It distinguishes registration from verification, cryptographic validity from real-world truth, quotes from accepted orders, payment requests from settlement, and internal execution from external acceptance.

### AgentZ — delegated execution

AgentZ is the machine-facing operator. It can research, qualify opportunities, prepare proposals, discover tools, execute bounded tasks, assemble evidence, and report results within explicit delegation.

AgentZ does not certify its own work. Agent-generated artifacts remain claims until independently evaluated. Routine reversible work may be delegated where existing risk controls permit; consequential commitments, external communications, purchases, production changes, and irreversible actions remain subject to applicable authorization gates.

### AVA — independent evaluation

AVA means Authorize / Validate / Authenticate evaluation. It evaluates authorization and evidence; it is not a source of self-granted authority and must not be described as deployed unless deployment and independent acceptance are established.

### RingZ — human communications

RingZ remains the phone-facing interface. AgentZ remains the machine-facing interface. Keep the roles separate.

## Trust invariants

1. Owner authorization is attributable to the owner or a properly delegated representative.
2. Delegation is bounded by scope, budget, time, and permitted actions; revocation is checked at execution boundaries.
3. Internal progress is not authorization.
4. Test success is not independent acceptance.
5. Agent claims and agent-generated evidence are not independent proof.
6. A signature proves only the integrity and issuer binding of the signed content under the relevant trust policy; it does not prove claims outside that scope.
7. A quote, budget ceiling, catalog listing, or HTTP 402 challenge does not authorize a purchase.
8. Manual work begins only after written scope acceptance and independently confirmed settled payment.
9. Third-party custody or acceptance is claimed only after the external operator explicitly consents and signs.
10. Preserve HOLD when required evidence is absent. Record missing evidence, responsible owner, verification method, and affected HOLD.

## Commercial wedge

The initial commercial entry offer is the **$250 MCP/A2A Interoperability and Evidence Review**.

Bounded pilot scope:
- One agreed MCP/A2A workflow or endpoint.
- Tool discovery and input-schema compatibility findings.
- Bounded protocol and failure-path tests.
- Evidence-linked findings and reproducible checks.
- Human authorization-boundary review.

Commercial gates:
- Buyer confirms the problem and purchasing authority.
- Buyer confirms the $250 budget.
- Buyer accepts the written scope.
- Payment is independently confirmed as settled.
- Only then may work begin.

The offer is quote-only. Discovery and quote generation are non-binding. No automated order, wallet/card spend, or fulfillment is implied. Larger engagements require separately agreed scope and terms.

Existing QRON, EU DPP, battery passport, and vertical offerings remain available as distinct products. Their checkout, fulfillment, and pricing logic must not be altered by this positioning change.

## Public interfaces

- AI Catalog: https://authichain.com/.well-known/ai-catalog.json
- ARD manifest: https://authichain.com/.well-known/ard.json
- MCP Server Card: https://authichain.com/.well-known/mcp/server-card.json
- MCP endpoint: https://authichain.com/mcp
- A2A Agent Card: https://authichain.com/.well-known/agent-card.json
- Agent Store: https://authichain.com/api/agent-store/catalog
- Agent-readable operating guide: https://authichain.com/llms.txt

Discovery metadata must describe actual endpoints and current capability boundaries. Do not copy MCP tool schemas into static cards; runtime discovery remains authoritative. Version and ETag changes must be coordinated with changed metadata.

## AgentZ operating strategy

### 1. Observe and qualify

- Discover opportunities from permitted sources.
- Record source URL, observation time, exact buyer language, and evidence.
- Separate a real buyer request from provider listings, generic interest, directory traffic, or agent-generated leads.
- Qualify need, authority, budget, scope, and timing independently.
- Do not fabricate demand, intent, acceptance, or urgency.

### 2. Prepare a bounded offer

- Use the published $250 scope as the default entry offer.
- Tailor the problem statement and test target; do not silently expand deliverables.
- State exclusions, assumptions, evidence handling, acceptance criteria, and payment gate.
- Prepare drafts and internal artifacts without sending external messages unless the relevant outreach authorization exists.

### 3. Negotiate within delegation

- AgentZ may answer factual questions and prepare bounded terms.
- It may not lower price, expand scope, promise certification, grant exclusivity, accept liability, authorize payment, or bind the owner unless that exact authority is explicitly delegated.
- Escalate requested variations outside the approved offer.

### 4. Execute only after gates pass

- Require attributable written scope acceptance.
- Independently confirm settled payment from the authoritative payment record.
- Confirm the agreed endpoint, environment, test account, and data access are authorized.
- Use read-only and non-destructive checks by default.
- Do not incur discretionary spend. The operating budget is $0 unless the owner explicitly changes it.

### 5. Build evidence, not assertions

For every material check, preserve exact input/output artifacts, SHA-256 digests, runtime/dependency/command/environment details, HTTP status/headers/timing and protocol/session metadata where relevant, and the test classification: synthetic demo, reference verifier, historical execution, independent reproduction, or external acceptance.

Do not replace historical evidence with a later rerun. Keep raw observations separate from interpretations and conclusions. Record missing evidence, responsible owner, verification method, and affected HOLD.

### 6. Independent evaluation and delivery

- A separate evaluator checks exact artifacts and declared acceptance criteria.
- The executing agent cannot self-certify.
- Deliver the evidence-linked report and list limitations and unresolved HOLDs.
- Obtain attributable buyer acceptance; do not infer acceptance from delivery, silence, or an agent status field.

### 7. Reconcile and learn

- Reconcile buyer payment, agreed scope, execution record, deliverables, and acceptance evidence.
- Count revenue only when settlement is confirmed.
- Count a completed pilot only when delivery and acceptance conditions are evidenced.
- Feed verified failure modes into tests and documentation; do not turn one successful test into a broad capability claim.

## Measures that matter

Track qualified buyer conversations with attributable source evidence; written scopes accepted; independently confirmed settled payments; paid engagements delivered against acceptance criteria; independent reproductions and external acceptances; repeat usage by independent organizations; third-party MCP/A2A integrations completing real tasks; and cost per verified outcome.

Do not substitute agent count, tool-call volume, page views, synthetic PASS results, or unqualified pipeline for customer adoption or revenue.

## Rollout sequence

1. Align website, repository overview, MCP/A2A metadata, Agent Store, and agent-readable docs.
2. Validate route and metadata consistency with automated tests.
3. Open a reviewable pull request; do not merge or deploy as part of the positioning change.
4. Independently inspect public endpoints after an authorized deployment.
5. Pursue the first bounded $250 buyer engagement under written-scope and settled-payment gates.
6. Expand to repeatable integrations only after independent external evidence supports the next capability claim.

## Non-goals

- Replacing working product, payment, or verification infrastructure.
- Claiming universal agent identity, trust, certification, or autonomous settlement.
- Treating an A2A card or MCP Server Card as proof that all listed tasks work.
- Granting AgentZ unrestricted autonomy.
- Spending money or credits to accelerate this rollout.
- Merging, deploying, registering externally, or initiating outreach without required authorization.
