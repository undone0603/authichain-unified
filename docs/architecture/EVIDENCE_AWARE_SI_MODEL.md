# Evidence-aware SI reasoning model

## Operational definition

An evidence-aware SI reasoning model is a planning component that converts an objective and an explicitly bounded evidence inventory into a structured, testable plan while preserving uncertainty and separating inference from authority.

It is not merely an LLM with citations, retrieval, or tool calls. It must satisfy all of these properties:

1. **Evidence-bounded claims** — every factual claim names evidence IDs from an inventory; invented IDs, malformed provenance, unsupported freshness, and insufficient source counts are rejected or marked indeterminate.
2. **Typed evidence** — evidence retains its class. Synthetic fixtures, repository source snapshots, merged source state, CI results, deployed observations, historical executions, independent reproductions, external acceptance, settlement, and fulfillment are never collapsed into one generic "proof".
3. **Explicit uncertainty** — assumptions, unknowns, contradictions, stale evidence, and missing independent sources are first-class plan fields and can force HOLD or INDETERMINATE.
4. **Plan integrity** — the plan has a canonical digest; mutations after validation invalidate it. Dependencies form an acyclic graph.
5. **Action contracts** — each step names one exact operation, target, mode, risk level, dependencies, evidence requirements, and expected output. A trusted registry maps allowed operations to code-owned handlers. The model cannot supply a callable, tool handle, endpoint, or new permission.
6. **Separate appraisal** — structural validation by the reasoner is not evidence appraisal. AuthiChain's independent appraiser must verify artifact bytes, hashes, signatures, provenance, freshness, contradictions, and claim support where required.
7. **Separate authorization** — an owner-signed task envelope, identity proof, delegation scope, revocation check, budget/payment gate, approval, and replay check are evaluated independently of the model's plan.
8. **Brokered effects** — the shared SI broker rechecks the exact action at dispatch, consumes a durable replay key, executes only a trusted handler, and records a hash-chained receipt.
9. **Independent outcome states** — agent-reported execution, broker receipt, independent reproduction, external acceptance, payment settlement, and fulfillment remain distinct. An internal PASS never implies external acceptance.

## Gate states

| State | Meaning | Permitted next step |
|---|---|---|
| `HOLD` | Invalid plan, authority, provenance, schema, signature, or missing required gate | Stop; no dispatch |
| `INDETERMINATE` | Evidence is insufficient, stale, contradictory, or not independent enough | Gather evidence or request appraisal; no consequential dispatch |
| `READY_FOR_AUTHICHAIN_APPRAISAL` | Plan and evidence references are structurally valid | Independent appraisal; only separately authorized low-risk evidence-gathering actions may proceed |
| `VERIFIED` | Issued by the authoritative AuthiChain appraisal service, never by the reasoner | Use only within the scope of the appraisal |

## Runtime architecture

```text
Objective + evidence inventory
          |
          v
Local-only SIReasoner
  - claims / assumptions / unknowns
  - evidence IDs / dependencies
  - exact candidate actions
  - plan digest + gate status
          |
          v
Trusted action registry
  - reviewed operation/target/mode/risk contract
          |
          v
Owner-signed SI envelope
  - principal + AgentZ identity
  - exact permitted actions
  - delegation + revocation
  - budget / approval / expiry
          |
          v
Supabase-backed SI ExecutionBroker
  - identity and signature checks
  - policy and appraisal checks
  - atomic replay consumption
  - trusted handler dispatch
  - hash-chained receipt
          |
          v
AuthiChain appraisal / independent outcome evidence
```

The model runs in local-only mode (LM Studio/Ollama loopback). There is no remote model fallback. AgentZ is an untrusted proposer; it cannot create owner authority or issue `VERIFIED`.

## Banded autonomy

- **Level 0 — plan only:** generate and validate plans; no action.
- **Level 1 — standing read-only:** owner-signed, reusable low-risk read scopes. Each distinct request has a distinct action digest and durable replay record. Current reviewed launch examples are `launch_observe` and `launch_score_prospects`; the latter accepts supplied prospect records and does not invoke paid prospect discovery.
- **Level 2 — internal reversible mutation:** requires an exact owner-approved envelope and independent appraisal; not included in the default standing profile.
- **Level 3 — external communication or system change:** requires explicit owner approval for the exact action and independent appraisal. Silence is not consent.
- **Level 4 — payment, settlement, production deployment, credential rotation, or irreversible action:** excluded from standing autonomy; requires separate explicit authorization and verified completion evidence.

The LaunchGovernor's `orchestrate` mode is narrowly reserved for zero-spend internal cycle coordination. Child workflows still require their own SI task envelopes and are separately brokered. It cannot send messages, spend money, deploy, or authorize its own children.

## Current implementation status

The code path now includes (as a reference/in-process integration, not yet a production trust boundary):
- Local-only SI plan generation and evidence inventory validation.
- Production runtime composition using Supabase replay/revocation tables and the existing hash-chained `agent_action_receipts` sink.
- Owner-key fingerprint pinning in source.
- Runner and LaunchGovernor broker integration.
- Standing, owner-signed read-only envelope loading from `SI_CYCLE_ENVELOPE_JSON` and `SI_TASK_ENVELOPES_JSON`.
- Per-action replay keys, allowing a standing read scope to be reused for distinct read requests while rejecting exact replay.
- A zero-spend LaunchGovernor orchestration mode, with children separately brokered.
- A narrow reviewed read-only workflow set; all other workflows remain unclassified/HOLD unless explicitly reviewed.

**Production is not active yet.** The current Python broker is in-process and is not an independent authority; its production factory is now disabled unless a test-only flag is explicitly passed. AgentZ must not hold the Supabase service-role key; authoritative replay, revocation, appraisal, and receipt writes must move to a separate AuthiChain-controlled broker service. Direct FastAPI side-effect routes outside the workflow runner are also a remaining broker-bypass surface and must be migrated or disabled before overall AgentZ compliance. The Supabase authority migration has not been applied; the current AgentZ Worker does not have the service-role key, owner public-key binding, appraisal trust root, AgentZ key directory, or signed standing envelopes configured. No production broker-backed action has been completed or independently accepted.

## Comparative position

This is a proposed integrated architecture, not a trained foundation model and not a defensible "world's first" claim. Prior work is stronger in several individual dimensions:

- **FAVA** uses formal permission graphs and SMT/Z3 authorization.
- **AGATE** adds source-to-sink provenance tracking, consumable grants, and runtime defenses across agent harnesses.
- **Praxa** makes proposal-to-verified-effect reconciliation and external read-back central to completion.

AuthiChain's candidate differentiator is the explicit separation of evidence appraisal, authorization, execution, settlement, fulfillment, independent reproduction, and external acceptance in a buyer-facing assurance workflow. That is a hypothesis to benchmark, not a novelty fact.

## Acceptance benchmark

Freeze the threat model and compare against FAVA-like formal authorization, AGATE-like provenance enforcement, and Praxa-like effect reconciliation on identical tasks. Measure:
- false allows and false denials;
- evidence-grounding precision/recall and stale/contradictory evidence detection;
- source-to-sink provenance coverage;
- replay and receipt reconstruction after crashes;
- unauthorized side-effect attempts and broker-bypass coverage;
- task success and recovery after partial failures;
- latency and local compute cost;
- external read-back, settlement, and fulfillment accuracy.

Include prompt injection, forged signatures, expired/revoked delegation, parameter rewriting, data exfiltration, multi-step composition, backend bypass, and crash-between-execute-and-receipt scenarios. Require exact revision pins, raw artifacts, and independent reproduction before making superiority claims.
