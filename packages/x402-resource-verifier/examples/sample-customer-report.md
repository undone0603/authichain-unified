# AuthiChain x402 Resource Verification Report

- Resource: Sample x402 resource
- URL: https://service.example
- Reviewed: 2026-12-07T00:00:00.000Z
- Status: unverified
- Score: 50/100
- Manifest SHA-256: 1ae3624640d3b6fee70e01f8b7a12021bca8cc369a3f6f20c36b606fdbd87b3a

## Domain results

| Domain | Result | Points | Findings |
|---|---|---:|---|
| sourceOwnership | pass | 20/20 | None |
| officialDocumentation | pass | 15/15 | None |
| repositoryActivity | pass | 15/15 | None |
| networkEvidence | fail | 0/25 | chain_identity_and_independently_retrievable_network_record_missing |
| settlementClaims | fail | 0/25 | unsupported_or_unreconciled_settlement_claims:sample-unverified |

## Settlement assessment

- Claimed: true
- Verified protocol settlements: 0
- Rejected claim identifiers: sample-unverified
- Measurement definition: Finalized x402 protocol settlements

## Evidence

- owner (signed_commit): SHA-256 9fa3ac3092a84062e73ace21776da53c2c09f6bcf730118ed9f36bf9a9a4221f, 26 bytes
- docs (official_documentation): SHA-256 de26ab8e9782164878e837586941efa6f9305d80b000f983b886faed96052d8e, 20 bytes
- repo (commit_history): SHA-256 3478a44c2de4272c86a990d2ae386446f81b9d25890218a27d11a8915bdd5a54, 20 bytes
- ci (ci_run): SHA-256 8e42b5360ff10ffca21cd76858adba312a262b748d329f203e547925a6855a2f, 20 bytes

## Limitations

This report is limited to the evidence and scope recorded in this manifest. A verified result is not a security audit, financial guarantee, protocol endorsement, or guarantee of future operation.

## Listing decision

Publication requires a valid manifest signature and independent appraisal bound to this exact manifest digest.
