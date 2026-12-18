# Receiptless service-recovery intake and appraisal

**Status:** additive v1 case contract and offline structural preflight. This is not a production endpoint, merchant integration, signature verifier, or automatic acceptance decision.

## Workflow boundary

This case type reuses the repository's existing evidence conventions:

1. **Customer-submitted evidence** is preserved as supplied, hashed, and attributed to the customer. A customer narrative is not silently upgraded to a merchant statement.
2. **AgentZ-generated evidence** is a distinct evidence class. AgentZ may extract metadata, build timelines, compute digests, and wrap its output using the existing `scripts/agent-identity/sign-evidence.mjs` flow. The AgentZ signature identifies the produced bytes; it does not make the underlying claims true.
3. **Merchant/platform-confirmed evidence** requires a separate source reference, verification time, and verifier attribution. An absent receipt is an exception to reconcile, not proof that the order did not occur.
4. **AuthiChain appraisal** is a separate record. AgentZ is not an allowed reviewer type and cannot accept its own output. `review_required` is a preflight state, never an acceptance verdict.

## Case contract

The versioned JSON Schema is `schemas/service-recovery-case.v1.schema.json`.

Required separation:
- Evidence classes: `customer_submitted`, `agentz_generated`, `merchant_platform_confirmed`, `independent_third_party`.
- Every evidence artifact carries a SHA-256 digest, observation time, collector and source description.
- AgentZ-generated items require an AgentZ record reference, issuer DID and declared signature state.
- Merchant/platform-confirmed items require their own source URI, verification timestamp and verifier attribution.
- An overall `merchant_confirmed` resolution cannot be used without merchant/platform-confirmed evidence.
- An `accepted` appraisal requires a named AuthiChain appraiser or independent reviewer and explicit evidence references. The validator still returns `acceptanceGranted: false`; acceptance is a separately authorized appraisal operation.

## Offline validation

Node.js 22 or newer:

```sh
node scripts/service-recovery/validate-case.mjs path/to/case.json
node --test scripts/service-recovery/validate-case.test.mjs
# Or run the compact built-in self-test:
node scripts/service-recovery/validate-case.mjs --self-test
```

The validator checks structure and declared provenance only. It does not:
- authenticate a customer's identity or a merchant's source;
- validate an AgentZ Ed25519 signature (use the existing evidence verifier);
- establish order settlement, temperature, food safety, or physical custody;
- contact a restaurant, delivery platform, or loyalty provider;
- grant AuthiChain acceptance or write to production.

## Demonstration case 001

The December 15, 2026 apple-pie incident can be represented as:
- order history and photographs: customer-submitted evidence;
- cold-product description and receipt-unavailable explanation: customer narrative;
- replacement photographs and visible packaging label: customer-submitted evidence of the reported recovery;
- final state: `resolved_customer_reported`;
- merchant/platform confirmation: absent;
- AuthiChain appraisal: pending;
- loyalty reconciliation: open/unverified.

The original photographs and personal order evidence remain outside this public repository. A redacted, non-personal example may be committed for automated tests; actual evidence belongs in the case owner's controlled evidence store.

## Acceptance lifecycle

`draft -> review_required -> accepted | rejected | inconclusive`

Only a separately authorized AuthiChain appraiser or independent reviewer can create the final appraisal record. The evidence producer and reviewer must remain distinct. Missing evidence should identify the missing source, responsible owner, verification method, and any resulting HOLD; do not replace missing evidence with an agent assertion.

## Integration limits

This first increment adds a reusable intake contract, validator and tests. It does not alter existing API routes, databases, MCP tools, AgentZ runtime permissions, deployment configuration, production data, or release workflows. Production integration requires a separately reviewed API/storage design and explicit owner authorization.
