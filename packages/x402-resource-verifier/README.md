# AuthiChain x402 Resource Verifier

An isolated, fail-closed verification package. It is not deployed and does not publish listings.

## Implementation modules
- `collectors.mjs`: pinned GitHub commit/check retrieval, allowlisted HTTPS documentation snapshots, and chain-aware JSON-RPC transaction/finality retrieval. RPC quorum mode requires at least two separately named operators and rejects disagreement.
- `intake.mjs`: Web-standard POST intake with injected authentication, streaming body/evidence limits, idempotency key, and SHA-256 validation.
- `storage.mjs`: parameterized PostgreSQL evidence persistence adapter.
- `migrations/001_x402_evidence_storage.sql`: durable submission/evidence/manifest/reviewer/appraisal/replay/listing schema, RLS, evidence byte/hash constraint, replay uniqueness, and publication trigger.
- `signing.mjs`: non-exportable KMS/HSM signing capability; validates manifest digest and verifies returned Ed25519 signature with a separately resolved public key.
- `examples/generate-sample-report.mjs`: deterministic synthetic report generator.
- `examples/sample-customer-report.md`: generated synthetic customer report.

## Regression suite
```sh
node --test packages/x402-resource-verifier/test/*.test.mjs
node packages/x402-resource-verifier/examples/generate-sample-report.mjs
```

## Collector trust boundaries
GitHub collection pins the requested commit SHA and verifies every check-run head SHA. Repository-control evidence is emitted only when a token belonging to the declared maintainer is checked against GitHub `/user` and GitHub reports admin/maintain permission for the exact repository. A verified signed commit proves signer provenance, not repository ownership, and is not sufficient by itself for the ownership domain. The appraisal matches maintainer authorization evidence to the exact repository URL and commit SHA; documentation snapshots must likewise match a declared documentation URL. Documentation retrieval is HTTPS-only, host-allowlisted, redirect-denying, and size-bounded. RPC retrieval compares `eth_chainId`, transaction hash, successful receipt status, canonical block hash, and configured confirmation depth. Collector outputs must be signed by a trusted collector key through the protected attestation capability; the appraisal core fails closed unless its `verifyEvidence` callback validates every referenced evidence attestation. Evidence hashes alone establish byte integrity, not origin or truth. x402 settlement recognition requires a separately reviewed protocol-log decoder that extracts the payment-request ID, asset, amount, protocol and transaction correlation. Native/token transfers, wallet activity, API requests and caller assertions are not x402 settlements.

RPC quorum mode requires at least two unique operator identifiers and byte-equivalent normalized transaction/receipt observations. Operator identifiers and endpoint allowlists must be administered outside the submission; merely giving two URLs different labels does not prove organizational independence. The same applies to the GitHub token: it must be bound to the submitter/declared maintainer, not a broad service bot token. For production use, configure two independently administered RPC providers and retain their raw responses.

## Authenticated intake and durable storage
The intake requires an injected authentication verifier, a server-configured operator principal, and durable store; no caller-supplied identity or role is trusted. It streams request bytes under a hard limit, validates base64 and SHA-256, and requires an idempotency key. Collector IDs, operator IDs and attestation envelopes are retained but are not trusted until the appraisal verifier validates their Ed25519 signatures against an out-of-band trusted public-key registry. The PostgreSQL adapter uses parameterized statements and stores evidence bytes with digest and length. The SQL migration is a reviewed artifact only; it has not been applied. No currently connected Supabase project was identified as the AuthiChain production evidence store, so none was changed.

## Protected signing custody
Connect a non-exportable Ed25519 key held by an approved KMS/HSM through `createCustodySignerAdapter`. The application receives only a signing capability, key ID/version and public-key resolver; private key material must not enter the application process or repository. Signing fails closed if key metadata is absent, the manifest digest is inconsistent, or signature self-verification fails. Key provisioning, rotation, access policy and key administration remain owner-controlled. No key or KMS/HSM account was provisioned in this change.

## Independent publication gate
A listing requires all five verification domains to pass, a digest-valid signed manifest, an active independent reviewer who is not the submitter, an explicit approval bound to the exact manifest digest, and a database trigger check. A reviewer decision never mutates the manifest. A publication service must independently verify the signature and reviewer identity before writing the appraisal/listing rows; the database trigger is a second control, not a substitute for cryptographic verification.

## Adversarial regression fixtures
Coverage includes forged receipt fields, chain mismatch, duplicate/replayed transaction and payment-request claims, altered evidence bytes, duplicate evidence IDs, altered manifest digest, GitHub SHA mismatch, documentation allowlist/redirect attacks, RPC chain mismatch and finality checks, duplicate RPC operator IDs, anonymous intake, and altered evidence hashes.

## Not yet production-integrated
No API route is mounted. No authentication provider, service-operator principal, PostgreSQL connection, production RPC endpoint registry, independently reviewed protocol decoder, KMS/HSM account/key, trusted collector public-key registry, reviewer account, or public listing route is configured. The SQL migration has not been applied, and the regression suite has not yet been executed in the repository's supported Node environment. No merge, deployment, paid infrastructure, public publication, or runtime HOLD change is included or authorized by this branch.
