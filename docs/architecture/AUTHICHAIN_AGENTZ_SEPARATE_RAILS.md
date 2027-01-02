# AuthiChain and AgentZ: Separate Rails, Shared Interoperability

**Status:** proposed architecture contract  
**Date:** 2026-12-27  
**Baseline:** `7fa1b246dfdb426bd3c904fe20b8fd06069ab0dc`

## Decision

AuthiChain and AgentZ are separate products and independently operable systems. They may collaborate through versioned, authenticated interfaces, but neither is a runtime prerequisite, privileged extension, or source of truth for the other.

- **AuthiChain is the trust rail:** identity, policy, authorization decisions, attestations, evidence envelopes, verification, provenance, revocation/status, and optional settlement reconciliation.
- **AgentZ is the execution rail:** goals, planning, workflow orchestration, tool adapters, task execution, retries, run state, operational telemetry, and delegated work.
- **The interoperability contract is the bridge:** explicit request/response and event schemas, narrow capabilities, evidence references, correlation IDs, and independently verifiable outcomes.

This is a logical and operational separation, not a requirement to create new repositories, duplicate infrastructure, or spend money. The current monorepo may host both rails while preserving separate packages, CI scopes, credentials, deployment authority, and data ownership.

## 1. Independent operating guarantees

### AuthiChain without AgentZ

AuthiChain must continue to provide its trust functions through its own API, web surfaces, protocol libraries, and MCP interface if AgentZ is stopped, removed, unavailable, or replaced.

It must not import AgentZ runtime modules or require AgentZ databases, schedulers, models, credentials, or daemons to verify an authorization or evidence record.

### AgentZ without AuthiChain

AgentZ must continue to orchestrate work using local policy and other configured trust providers if AuthiChain is unavailable or not selected.

AuthiChain-specific integrations are adapters. AgentZ's workflow registry, scheduler, execution runtime, and audit of its own actions must not require AuthiChain to start or complete unrelated work.

### Together

Either system may request the other's published capabilities. Every cross-rail call is explicit, authenticated, bounded, attributable, and observable. Failure of the bridge must not corrupt either rail's local state.

## 2. Ownership boundaries

| Concern | AuthiChain | AgentZ |
|---|---|---|
| Identity and issuer trust | Authority | Consumes verified identities |
| Authorization policy and decision | Authority for AuthiChain resources | Enforces local execution policy; requests external decisions where configured |
| Workflow planning and scheduling | Not owned | Authority |
| Tool execution | Not owned by trust core | Authority |
| Execution run state | Stores verification-relevant evidence references as needed | Authority for operational run state |
| Evidence envelope format and verification | Authority for its trust protocol | Produces raw execution evidence and submits it |
| Independent verification | Verifies claims against evidence and policy | Must not self-certify |
| Provider/payment adapters | Optional, isolated integrations | May invoke only through explicit capabilities |
| Settlement | Reconciles authoritative provider evidence and acceptance criteria | May report execution facts; cannot declare settlement |
| User-facing trust result | Authority | Displays or consumes with provenance |

The same data may be referenced by both systems, but ownership remains singular. A copy, cache, dashboard, or event projection does not become the authority.

## 3. The interoperability contract

Create and version a small contract package independent of either runtime. Initial contract families:

1. **Capability discovery:** provider identity, contract versions, supported operations, declared constraints, and endpoint metadata.
2. **Authorization request:** principal, requested action, resource, purpose, scope, expiry, nonce/idempotency key, and policy context.
3. **Authorization decision:** decision ID, allow/deny/indeterminate, exact scope, constraints, policy/version reference, issuer, issued-at, expiry, and verifiable signature or authenticated provenance.
4. **Execution receipt:** run ID, authorization decision ID, actor, tool/operation, input/output digests, timestamps, outcome, error classification, and evidence references.
5. **Verification result:** verifier identity/version, evidence set, checks performed, result, limitations, timestamp, and content hashes.
6. **Settlement reference (optional):** provider, network/rail, transaction or receipt reference, amount/currency, authoritative status, and reconciliation evidence. This contract is not required for core trust or execution.

Every envelope must include a schema identifier and version, stable correlation ID, producer identity, creation time, and integrity protection appropriate to the transport and threat model. Unknown required versions fail closed; unknown optional fields may be ignored only where the schema explicitly permits it.

Do not place secrets, bearer tokens, private keys, or unnecessary personal/customer data in evidence envelopes.

## 4. Cross-rail interaction

The normal sequence is:

1. AgentZ discovers an AuthiChain capability or another configured trust provider.
2. AgentZ constructs a bounded authorization request for a specific principal, action, resource, and purpose.
3. AuthiChain returns an attributable, scoped decision or a denial/indeterminate result.
4. AgentZ independently applies its own local safety policy. An external allow decision never overrides AgentZ's local deny.
5. AgentZ executes only within the intersection of both policies and the delegated capability.
6. AgentZ emits a signed or integrity-protected execution receipt and retains raw source artifacts.
7. AuthiChain verifies the receipt and relevant evidence against the authorization, issuer, policy, and applicable trust rules.
8. A verifier returns a scoped result with limitations. It does not infer facts absent from the evidence.
9. Optional settlement is reconciled separately against provider-authoritative receipts and any required buyer acceptance. Execution success or payment success alone is not fulfillment.

If AuthiChain is unavailable, AgentZ follows the workflow's declared fallback policy: stop, queue, or use another configured provider. It must never silently downgrade a required authorization to an untrusted allow. If AgentZ is unavailable, AuthiChain remains available for independent verification.

## 5. Security boundaries

- No shared project-wide service-role credential, database owner credential, or universal cross-rail bearer.
- No direct AgentZ access to AuthiChain's privileged persistence layer. Use narrowly scoped APIs or service bindings with explicit resource/action constraints.
- No AuthiChain assumption that AgentZ runtime state is authoritative evidence.
- Separate signing identities and key custody. Key rotation and revocation are independently managed.
- Authenticate service identity, authorize each operation, enforce audience and expiry, and prevent replay with nonce/idempotency controls.
- Treat tool descriptions, remote Agent Cards, MCP annotations, web pages, and agent-produced content as untrusted input, not policy.
- Enforce egress allowlists, redirect policy, DNS/IP protections, request/response limits, and bounded timeouts at the adapter boundary.
- Preserve denial, timeout, malformed response, stale decision, revoked identity, and verifier-indeterminate as distinct states.
- Never retry a non-idempotent action without an idempotency contract and authoritative reconciliation.
- Do not let an agent that performed an action be the sole verifier of its own receipt.

## 6. Failure and availability semantics

Cross-rail outcomes must be explicit:

- `ALLOW`: authenticated, scoped decision; still subject to local AgentZ policy.
- `DENY`: policy refusal; no execution.
- `INDETERMINATE`: insufficient evidence or unavailable authority; no execution where authorization is required.
- `EXPIRED` / `REVOKED`: decision is not usable.
- `TRANSPORT_ERROR`: no trustworthy decision received; never interpret as allow.
- `EXECUTION_FAILED`: action did not complete or completion is unproven.
- `EXECUTION_UNKNOWN`: transport ended before outcome was established; reconcile by run/idempotency ID before retry.
- `VERIFICATION_FAILED`: evidence contradicts requirements or fails validation.
- `VERIFICATION_INCOMPLETE`: evidence is missing or outside verifier coverage.

Use bounded retries with jitter only for safe/idempotent operations. Keep durable run state in AgentZ and trust/evidence records in AuthiChain according to their respective retention policies. Cross-rail events are at-least-once unless the transport proves otherwise; consumers must deduplicate by event ID.

## 7. Deployment and CI separation in the current monorepo

Keep the existing repository and deployment estate; enforce logical isolation:

- AuthiChain-owned code remains in its protocol, MCP, API, worker, and application packages.
- AgentZ-owned code remains under `agentz/` and its explicitly scoped adapters.
- Shared contracts live in a small versioned package with no runtime imports from either rail.
- AuthiChain-only changes run AuthiChain checks; AgentZ-only changes run AgentZ checks; contract or unclear shared changes run both. Preserve the existing CI scope gate and expand it only through review.
- Separate environment variables, secrets, service identities, deployment workflows, and release versions.
- Do not create a second database schema merely to mirror the same facts. Use explicit ownership and references.
- A monorepo commit is not proof that both services deployed or that cross-rail interoperability passed.
- Do not merge, deploy, rotate secrets, migrate production data, or change DNS as part of adopting this proposal without the existing authorization process.

## 8. Repository implementation sequence

### Phase A — map and freeze boundaries

- Inventory imports from `agentz/` into AuthiChain runtime packages and imports from AuthiChain runtime into AgentZ.
- Inventory database access, credentials, service bindings, queues, and scheduled jobs.
- Label each integration as contract, adapter, shared utility, or prohibited coupling.
- Do not move files until the dependency and deployment map is verified.

### Phase B — define the contract

- Add language-neutral JSON Schemas for capability, authorization request/decision, execution receipt, and verification result.
- Add positive and negative fixtures, version compatibility tests, replay tests, signature verification tests, and unknown-version behavior.
- Generate TypeScript and Python types from the same schema source where practical; do not maintain divergent handwritten copies.
- Keep settlement schemas optional and separate from the core contract.

### Phase C — adapters, not shared internals

- Implement an AuthiChain adapter in AgentZ that uses only public/versioned interfaces.
- Implement an AgentZ receipt-ingestion adapter in AuthiChain that treats AgentZ as an evidence producer, never as a verifier authority.
- Add a mock provider and a mock executor so each rail can be tested with the other absent.
- Add contract conformance tests independent of production credentials and external services.

### Phase D — prove independence and interoperability

Required test matrix:

| Test | Expected result |
|---|---|
| AuthiChain tests with AgentZ package unavailable | Pass |
| AgentZ tests with AuthiChain adapter disabled | Pass |
| AuthiChain verifier consumes fixture from a different executor | Pass |
| AgentZ uses a mock trust provider | Pass |
| AuthiChain unavailable during required authorization | No unauthorized execution |
| AgentZ unavailable | AuthiChain verification remains usable |
| Replay/expired/revoked decision | Refuse |
| Duplicate receipt/event | Idempotent handling |
| Missing or tampered evidence | Failed or incomplete, never pass |
| Payment adapters removed | Core trust and execution tests still pass |

## 9. Product and commercial implications

The separation creates two clear product propositions:

- AuthiChain can sell trust infrastructure, authorization evidence, interoperability verification, and independent verification to organizations operating their own agents.
- AgentZ can be used as an execution/orchestration product with AuthiChain, another trust provider, or local policy.

The initial $250 AuthiChain interoperability pilot remains independently deliverable: one buyer-designated endpoint, discovery, safe invocation, compatibility/failure analysis, and an evidence-linked report. AgentZ can be used as a test client, but the buyer is not required to purchase or deploy AgentZ. The pilot does not imply a production integration or external certification.

## 10. Acceptance criteria for this architecture

Do not claim the rails are separated merely because a document exists. The architecture is implemented only when:

- Import/dependency and credential maps demonstrate independent startup and testability.
- Contract schemas and fixtures are versioned and conformance-tested.
- Cross-rail adapters use only documented contracts.
- The failure matrix above passes in CI.
- No privileged database credential or shared signing authority crosses the boundary.
- Evidence from an independent verifier confirms the tested behavior.
- Release notes identify the exact commits and limitations.

Until those conditions are met, this document is a proposed boundary and implementation plan, not a statement that the deployed systems are already decoupled.
