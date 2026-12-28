# Authentic Economy Foundations (Track A / Module 1)

> **Status:** `v1.0-draft` | **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

---

## 1. Core Thesis

Autonomous software can **claim** an action occurred without proving: (1) who authorized it, (2) under what constraints it ran, (3) what actually executed, (4) what evidence supports it, or (5) whether an independent party can verify it without trusting the executing agent's own logs.

## 2. AuthiChain's Six-Step Verification Flow

**`1. Identify → 2. Resolve → 3. Attest → 4. Verify → 5. Interpret → 6. Act`**

- **Identify:** Assign stable identifier (GTIN/serial/lot, Agent ID, intent ID).
- **Resolve:** Fetch linked records/linksets (e.g. `workers/gs1-resolver`). **Resolution is NOT verification.**
- **Attest:** Bind issuer claims with temporal validity & cryptographic signatures (`protocol/`).
- **Verify:** Validate signature, issuer JWKS, expiry, revocation, and schema offline.
- **Interpret:** Evaluate policy & risk context (e.g., multi-region clone burst, `proves`/`doesNot`).
- **Act:** Execute only permitted bounded action; humans retain authority over protected steps.

## 3. Two-Rail Architecture

- **Rail A — AuthiChain (Trust):** Identity, authenticated intent, authorization, verification, tamper-evident evidence. **Valuable even with every payment integration removed.** Payment adapters (`x402`, Base USDC, Polygon, Stripe) are optional, provider-owned adapters; payment success never proves fulfillment.
- **Rail B — AgentZ (Operations):** Planning, workflow registry, durable scheduling, leases, replay prevention, recovery, operational audit logs. Independently useful without AuthiChain. **Never certifies its own execution as independently verified.**
- **Optional transport:** Starlink is supported as an intermittent/variable-latency transport option via bounded retries, idempotency, and durable evidence capture — never a hard dependency.

## 4. Seven Non-Collapsible Evidence States

`PROPOSED` → `AUTHORIZED` → `EXECUTING` → `COMPLETED` → `EVIDENCE_CAPTURED` → `INDEPENDENTLY_VERIFIED` → `ACCEPTED`.

Self-tests are never independent verification; green CI is never production acceptance; HTTP `200` is never proof of autonomous execution; payment receipts are never proof of fulfillment.
