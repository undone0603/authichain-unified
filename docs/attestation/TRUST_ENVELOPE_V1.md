# AuthiChain Trust Envelope v1

**Status:** proposed canonical contract; source-only specification. This change does not migrate existing attestations, change production routes or keys, enable execution, or create a release gate.

## 1. Purpose and product model

The Trust Envelope is the canonical, versioned technical primitive for identity, authority, observed execution, evidence provenance, independent appraisal, and lifecycle references.

- **Trust Envelope:** machine-readable record and signed payload.
- **Trust Mark:** visual rendering of the latest independently resolved state. It is not itself proof.
- **Verification Report:** buyer-facing, evidence-linked explanation generated from the same envelope and verifier result.

Existing product attestation v0.1 remains supported. Trust Envelope v1 is additive; it does not silently reinterpret or replace v0.1.

## 2. Normative envelope fields

The JSON Schema at `schemas/trust-envelope-v1.schema.json` is authoritative for structure.

| Section | Meaning | Boundary |
|---|---|---|
| `schema`, `envelope_id`, `created_at` | Version, stable identifier, creation time | Immutable identity of this envelope |
| `issuer` | Signing/asserting organization | Issuer identity is not verifier independence |
| `subject` | Agent, service, product, transaction, or action being described | Use stable, issuer-scoped identifiers |
| `purpose`, `audience` | Why the envelope exists and who may rely on it | Verifiers enforce exact audience |
| `authority` | Principal, scopes, constraints, delegation chain, authorization decision | Never infer authority from identity or successful invocation |
| `execution` | Observed events and outcomes | Distinguish observed from claimed and unobserved |
| `evidence` | Digest-bound artifacts, source, capture time, custody, limitations | Digest proves byte integrity, not source truth |
| `appraisal` | Independent verifier, policy, checks, result, limitations | Issuer cannot self-assert independent verification |
| `lifecycle` | Durable registry and status references | Live status is resolved externally at verification time |
| `proof` | EdDSA compact JWS and key identifier | Signature proves signed-byte integrity and key control only |

## 3. Canonicalization and signing

1. Validate against the exact schema version before signing.
2. Canonicalize the envelope with **RFC 8785 JSON Canonicalization Scheme (JCS)**.
3. The signing input is the UTF-8 JCS serialization of the complete envelope with the top-level `proof` member omitted.
4. Sign using Ed25519 through JOSE `alg=EdDSA`; use a protected `typ=AC-TRUST-ENVELOPE+JWS` and issuer-controlled `kid`.
5. Store the compact JWS in `proof.jws`. `proof.key_id` must equal the protected header `kid`; `proof.algorithm` must equal the protected header `alg`.
6. Resolve keys only through the verifier's preconfigured issuer/key registry or pinned JWKS policy. Never follow an untrusted token-supplied key URL.
7. Reject duplicate JSON member names, unsupported algorithms, unknown schema versions, malformed base64url, key/issuer mismatch, wrong audience, and invalid time windows.
8. Any mutation to a signed field requires a new envelope and signature. Do not edit a signed envelope in place.

The legacy v0.1 canonicalizer and JWS profile remain unchanged for backward compatibility until a separately reviewed migration is approved.

## 4. Verification semantics

A verifier MUST evaluate independent gates and preserve their individual results:

1. Schema/version and canonicalization.
2. JWS integrity, algorithm allowlist, key ID, and issuer-key binding.
3. Issuer trust and key status.
4. Audience, purpose, issuance time, expiry, and replay/nonce requirements where applicable.
5. Authority: principal, exact scopes, resource, constraints, delegation chain, and revocation at every applicable boundary.
6. Execution evidence and evidence provenance, including digest checks and source/custody limitations.
7. Independent appraisal policy and verifier independence.
8. Durable lifecycle status and supersession/revocation.
9. Final decision.

Final decisions are **PASS**, **HOLD**, or **FAIL**. Revocation is a lifecycle condition that makes a previously issued envelope unusable for current reliance; it is not a fourth appraisal verdict.

- **PASS:** every required gate passes and no unresolved mandatory condition remains.
- **HOLD:** required evidence, status, source availability, authority, or independent review is missing or indeterminate.
- **FAIL:** a required condition is demonstrably violated, the signature is invalid, scope is exceeded, or policy rejects the claim.

A valid signature MUST NOT be rendered as PASS by itself. Missing status or unavailable revocation infrastructure MUST fail closed to HOLD/indeterminate, never active.

## 5. Revocation and supersession

- Revocation is recorded as an append-only, issuer-authorized lifecycle event in a durable registry.
- A revocation event identifies envelope ID, issuer, event ID, effective time, reason code, authorizing principal, and signed event receipt.
- Status lookup must be live at the point of reliance; cached status must expose its observation time and freshness policy.
- If the status service is unavailable or stale beyond policy, return HOLD.
- Supersession creates a new envelope with a new ID and proof; the prior envelope remains retrievable and is marked superseded with a reference to its replacement.
- Revocation cannot be undone by editing an envelope. Reinstatement, if policy permits, requires a new envelope and independent review.
- Key compromise, key retirement, issuer suspension, and envelope revocation are distinct states and must not be conflated.

## 6. Evidence provenance

Every evidence item MUST include a stable evidence ID, kind, SHA-256 digest, capture timestamp, and source identity/type. Where available include observed time, media type, byte size, locator, custody events, and limitations.

- Preserve original bytes and calculate the digest at acquisition.
- Record transformations as new evidence items with parent references in the evidence locator/manifest; never overwrite originals.
- Distinguish issuer-supplied evidence, runtime observation, third-party receipt, public registry data, and human review.
- Record source freshness and collection method in the verifier report.
- A digest proves that bytes match the recorded digest; it does not prove who created them, when they were created, or whether their claims are true.
- Never place secrets, private keys, credentials, or unnecessary personal data in public envelope fields.

## 7. Trust Mark mapping

The Trust Mark is a deterministic view of the verifier's latest decision, not an independently authoritative credential.

- PASS: mark may display **Verified**, with envelope ID, verifier identity, and status-check time.
- HOLD: display **Pending / Evidence incomplete**; never use a green or verified mark.
- FAIL: display **Not verified** with a concise reason category.
- Revoked or superseded: visibly withdraw prior PASS presentation and link to current lifecycle status.
- Expired or stale status: display **Expired / Status unavailable** and suppress PASS.

The mark MUST resolve to the envelope and its verification report. A screenshot, downloaded icon, or copied mark without successful live resolution is not proof.

## 8. Verification Report (commercial deliverable)

The report is generated from the exact envelope, verifier policy/version, status lookup, and evidence manifest. It contains:

- scope, audience, subject, and evaluation timestamp;
- envelope ID, schema version, issuer and verifier identities;
- each gate's PASS/HOLD/FAIL result and supporting evidence references;
- artifact digests and source/custody provenance;
- authority/delegation checks and any scope limitations;
- lifecycle/revocation result and status observation time;
- final decision, limitations, and reproducibility instructions.

The report MUST distinguish supplied claims from independently observed facts and MUST NOT claim that a signature establishes physical authenticity, commercial settlement, legal compliance, or successful delivery unless those facts were separately verified against their authoritative sources.

## 9. Compatibility and rollout

This v1 contract is additive and non-blocking. Initial implementation order:

1. schema validation and canonicalization test vectors;
2. sign/verify conformance fixtures using non-production test keys;
3. revocation/status adapter with fail-closed tests;
4. evidence-manifest and provenance checks;
5. report generator;
6. Trust Mark renderer backed by live verifier output;
7. adapters for AgentZ, MCP/A2A, product attestation, and GovChain.

Do not change production signing keys, deploy routes, authorize AgentZ actions, migrate records, or introduce mandatory CI/release gates as part of schema publication. Each later phase requires its own tests, evidence, review, and authorization.

## 10. Conformance minimum

A conforming verifier must reject or HOLD for: tampered payload, unsupported algorithm, unknown key, issuer/key mismatch, wrong audience, expired envelope, revoked delegation, scope mismatch, missing evidence, digest mismatch, unavailable lifecycle registry, stale status, self-appraisal presented as independent, and replayed nonce where nonce binding is required.

A conforming issuer must never sign a PASS appraisal for checks it did not independently perform.
