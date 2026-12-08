# AuthiChain x402 Resource Verifier (isolated v1)

A deterministic, fail-closed verification core for x402 resource submissions.

## Included
- Evidence-byte preservation with SHA-256 calculation and supplied-hash mismatch rejection.
- Five-domain appraisal: source ownership, official documentation, repository activity, network evidence, and settlement claims.
- Rejection of API request counts, wallet transfers, self-transfers, simulated transactions, and claims without protocol settlement receipts.
- Canonical JSON and Ed25519 manifest signing/verification using an operator-supplied key.
- Customer-facing Markdown report generation.
- Independent-appraisal gate for listing eligibility.
- Recheck triggers for source, documentation, activity, network, and settlement changes.

## Run tests
node --test packages/x402-resource-verifier/test/*.test.mjs

No additional dependencies or paid infrastructure are required.

## Trust boundaries
1. A URL, GitHub account, or repository owner field is not by itself proof of legal or organizational ownership. Supply signed-commit, domain-control, or independently confirmed maintainer-authorization evidence.
2. This core evaluates preserved evidence and typed observations supplied to it. It does not independently crawl repositories, query RPC endpoints, or prove that a submitter's collector is honest. Independently controlled retrieval adapters are a separate integration.
3. A settlement passes only with a preserved protocol-level receipt, finality, chain, transaction, asset, amount, and payment-request correlation.
4. Signing keys are never generated or embedded by this package. The caller must provide a protected Ed25519 private key and key ID. Never commit private keys or include them in customer manifests.
5. The automated engine cannot approve a listing. Listing additionally requires an independent reviewer, explicit independence declaration, approval decision, exact manifest digest, and valid signature.
6. Material changes to source, documentation, repository activity, network, or settlement inputs require re-verification.

## Integration boundary
This module is isolated under packages/x402-resource-verifier. It does not change production routes, database schemas, payment flows, AgentZ authority, listing visibility, deployment configuration, or runtime HOLD.
