# Software Barter MCP — design proposal v0.1

**Status:** proposal only; not implemented, deployed, or open for live transactions.
**Purpose:** enable software contributors to discover, negotiate, document, and independently evidence reciprocal in-kind exchanges through MCP.

## Product boundary

Software barter is an exchange of defined deliverables, not a cash payment, token, escrow, employment relationship, or guarantee of market value. AuthiChain records the agreement and evidence; it does not custody software, funds, credentials, or intellectual property.

The first release is a **discovery + nonbinding negotiation + agreement-record workflow**. Do not create a transferable token, speculative balance, public reputation score, automated IP assignment, or payment rail.

## Core objects

### Listing

- listing_id, party_id, published_at, expires_at, status
- side: `offer` | `want`
- category: e.g. MCP integration, test automation, frontend, documentation, security review
- description and exclusions
- estimated effort range and availability window (informational, not a price)
- requested counterpart capability
- evidence references (URLs or content hashes; no secrets)
- contact/agent-card endpoint and authentication requirements

### Proposal

- proposal_id, listing_id, proposer_party_id, recipient_party_id
- give: deliverable, scope, effort estimate, dependencies, due date
- receive: deliverable, scope, effort estimate, dependencies, due date
- acceptance criteria for each side
- milestones and sequencing (default: reciprocal milestones)
- exclusions, support window, termination conditions
- state: `draft` | `sent` | `countered` | `accepted` | `declined` | `expired` | `cancelled`

A proposal is nonbinding until both authorized parties explicitly accept the exact same canonical proposal hash.

### Agreement

- agreement_id, proposal_hash, parties, accepted_at
- deliverable manifests and acceptance criteria
- milestone dependencies, review windows, dispute route
- evidence policy and retention metadata
- status: `active` | `delivery_pending` | `review_pending` | `completed` | `disputed` | `terminated`

### Delivery evidence

- agreement_id, milestone_id, contributor_party_id
- artifact references, SHA-256 hashes, source revision, test commands/results
- exclusions and known limitations
- submitted_at, reviewer identity, decision and rationale

Evidence submission is not acceptance. The recipient or a mutually selected independent reviewer records acceptance. A contributor cannot self-accept their own delivery.

## MCP tool surface

Read-only tools first:

1. `barter_discover` — find active listings by capability, category, side, availability, and protocol.
2. `barter_get_listing` — retrieve a listing and its evidence metadata.
3. `barter_get_proposal` — retrieve proposal state and canonical hash.
4. `barter_get_agreement` — retrieve an agreement, milestones, and acceptance state.
5. `barter_get_evidence` — retrieve submitted evidence references and review outcomes.

Mutation tools, gated and disabled until identity, authorization, audit, and storage controls are implemented:

6. `barter_create_listing` — create an unpublished draft; publication requires owner authorization.
7. `barter_propose_exchange` — create a nonbinding draft proposal.
8. `barter_send_proposal` — send to the counterparty only after explicit proposer confirmation.
9. `barter_counter_proposal` — create a new version; never mutate an accepted hash.
10. `barter_accept_proposal` — require authorized party identity and exact proposal hash; two-party acceptance creates the agreement record.
11. `barter_submit_delivery` — append immutable evidence; cannot mark accepted.
12. `barter_review_delivery` — recipient/independent reviewer accepts, rejects, or requests correction with rationale.
13. `barter_open_dispute` — freeze completion and preserve both parties' evidence.

Every mutation must be idempotent, attributable, versioned, and append-only. No generic shell, arbitrary URL fetch, credential exchange, or unrestricted file access is exposed.

## State and trust rules

- Discovery results are self-published claims, not verified capacity, identity, quality, or demand.
- A successful MCP handshake proves transport interoperability only.
- No agreement exists until both parties accept the same canonical proposal hash.
- No delivery is accepted based solely on contributor claims, CI green status, or artifact upload.
- Missing evidence remains `unknown`; contradictory evidence becomes `disputed`; neither is silently converted to pass.
- Completion requires every reciprocal milestone to be independently accepted or explicitly waived by both parties.
- Any change to scope, deadline, acceptance criteria, or IP terms creates a new proposal version and hash.
- Silence is not acceptance. No automatic follow-ups.
- A party may terminate before work begins; after work begins, the agreement's termination and partial-delivery terms apply.
- Disputes freeze completion; preserve evidence and provide a human resolution path.

## Intellectual property and security

Before implementation, define a plain-language default IP schedule: each party retains pre-existing IP; newly created work is licensed or assigned only as explicitly written in the accepted agreement. No implied ownership transfer. No source code, credentials, production data, customer data, or confidential materials are exchanged during discovery. Use private artifact links with least privilege and expiry; never place secrets in MCP arguments, logs, or manifests.

The initial release should support only public metadata and synthetic fixtures. Real source delivery requires a separately authorized secure channel and explicit agreement terms.

## Suggested v0 acceptance tests

1. Discover offers/needs without authentication secrets or mutation.
2. Reject expired, withdrawn, malformed, and duplicate listings.
3. Create a proposal draft and prove it has no external side effects.
4. Send requires explicit confirmation and records actor, time, payload hash, and recipient.
5. Countering changes the hash; an old acceptance cannot accept the new version.
6. One party's acceptance alone does not create an active agreement.
7. Both parties accepting the same hash creates one idempotent agreement.
8. Delivery submission creates evidence only; it cannot mark acceptance.
9. Reviewer acceptance must be attributable to the recipient or agreed independent reviewer.
10. Conflicting review outcomes open a dispute and prevent completion.
11. Replay, duplicate requests, expired authorization, and unauthorized actor tests fail closed.
12. All state transitions are auditable and redact credentials.

## Implementation sequence

1. Inventory existing Agent Beacon `discover_live_intents`, MCP registry discovery, AgentZ identity/delegation, and evidence-manifest primitives; reuse rather than duplicate.
2. Implement schemas and read-only discovery over existing public intent feeds.
3. Add local synthetic fixtures and state-machine tests.
4. Add append-only proposal/agreement storage and authorization checks.
5. Add delivery evidence and independent review workflow.
6. Expose gated mutation tools only after security review and exact-head CI.
7. Run independent interoperability tests; do not call the feature production-ready until external acceptance is evidenced.

## Commercial model

Initial barter mode is zero-cash, bilateral, and scope-bound. Optional cash top-ups, fees, fungible credits, escrow, custody, or tokenization are explicitly out of scope. Barter is not recorded as cash revenue. Report completed exchanges separately from paid sales.

## Open decisions

- Authoritative identity and delegation mechanism for natural persons, companies, and agents.
- Storage backend and immutable audit event format.
- Default review window and neutral reviewer selection.
- IP license templates and jurisdiction-specific legal review.
- Abuse, spam, confidentiality, sanctions, and tax handling.
