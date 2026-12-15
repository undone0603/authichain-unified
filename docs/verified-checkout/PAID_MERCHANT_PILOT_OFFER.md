# AuthiChain Verified Transaction Assurance — First Paid Merchant Pilot

**Offer ID:** AC-VTA-PILOT-001  
**Price:** USD $250 fixed fee, paid before work begins  
**Duration:** Five business days after scope, payment, and authorized sample evidence are received  
**Status:** Commercial offer template; not yet sent, accepted, or paid

## The buyer problem

A merchant may have an order record, a payment record, a fulfillment event, and a customer complaint in separate systems. A digital receipt alone does not reconcile those facts. AuthiChain provides a structured, evidence-linked review that makes the distinctions visible and preserves the source provenance.

## Fixed pilot scope

For one merchant location and up to 10 completed transactions:

1. Intake one merchant-authorized CSV/JSON export or up to 10 manually supplied transaction records.
2. Normalize order, line-item, tax, total, payment-claim, and fulfillment-claim fields.
3. Generate a canonical receipt record with SHA-256 digest and merchant signature where the merchant supplies an authorized signing key; otherwise mark the record unsigned.
4. Validate supplied merchant-key provenance against an agreed trust procedure; no self-asserted identity is treated as independently verified.
5. Reconcile order totals and separately compare supplied payment-provider evidence and fulfillment evidence.
6. Produce a case-by-case exception report and a verification summary.
7. Demonstrate retrieval and verification using synthetic/sample data or a merchant-approved controlled environment.

## Deliverables

- Up to 10 normalized receipt records.
- Evidence manifest with source class, provenance, digest and verification state.
- Exception report distinguishing missing evidence, mismatch, merchant assertion, and independently corroborated evidence.
- Verification summary and handoff session (async written handoff acceptable).
- Recommendations for a subsequent production integration, separately scoped and priced.

## Acceptance criteria

The pilot is complete when the buyer can:
- Retrieve each of the up to 10 generated records.
- Recompute and match each SHA-256 digest.
- Identify whether merchant signing-key identity was verified, unverified, or absent.
- Distinguish payment authorization/capture/settlement claims from independently supplied provider evidence.
- Distinguish merchant fulfillment claims from independently corroborated fulfillment.
- Inspect each exception and trace it to its supplied source record.

Buyer acceptance is based on these observable deliverables, not a promise that all source data will be complete or that every transaction will pass verification.

## Buyer responsibilities and exclusions

Buyer supplies authorized, minimized, preferably synthetic or redacted records and confirms its authority to share them. No card PAN, CVV, passwords, or unnecessary customer personal information is accepted.

This pilot does **not** include live payment processing, refunds, POS installation, production POS integration, legal/compliance certification, fraud-loss guarantees, independent confirmation where no third-party source is supplied, or 24/7 hosting.

AgentZ may prepare and normalize evidence. AgentZ does not appraise or accept its own work. AuthiChain appraisal remains a separate review step and is not implied by successful data processing.

## Commercial terms

- Fixed fee: **$250 USD**.
- Payment: due in full before work begins.
- Start: after written scope acceptance, payment settlement, and receipt of authorized inputs.
- Any production integration or recurring service requires a separate written scope and price.
- No free custom integration is included.

## Recurring offer — only after successful pilot

Proposed continuation: **$99 per merchant location per month**, subject to buyer approval and validated operating costs. Includes a defined monthly transaction allowance, receipt verification, evidence retrieval and exception reporting. Usage limits, retention, support SLA, integrations and overages must be agreed before subscription sale. This price is a hypothesis, not a proven market rate.

## Buyer validation

A positive response is not proof of willingness to pay. Count a buyer as commercially validated only when an authorized buyer:
1. Confirms the problem and budget;
2. Accepts the written scope and acceptance criteria;
3. Identifies the budget approver;
4. Pays the $250 invoice.

No buyer has yet accepted or paid for this offer. Do not represent a prospect, demo, verbal compliment, or unpaid trial as a sale.

## First prospect research note

Jen's Hen House Restaurant, 1965 N St Helen Rd, St Helen, MI 48656, is a locally identified independent restaurant prospect. Public business listings indicate dine-in/takeout. No evidence currently establishes that it has the specific reconciliation problem, budget, or intent to buy. This offer has not been sent to the business.
