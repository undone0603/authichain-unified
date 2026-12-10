# AuthiChain Independent Reference Verification Kit — product brief v1

**Package:** `authichain-verify`  
**Release candidate:** 0.2.0  
**Deployment:** local/offline, investigator-controlled  
**Protocol license:** Apache-2.0  
**Price:** not set in this brief; no paid plan, hosted service, or purchase is required to run the protocol package.  
**Publication status:** release candidate only; npm 0.1.1 remains the last published package until the manual owner-run release workflow is explicitly run.

## Product description

An offline evidence workflow for a qualified independent investigator to document and sign an aggregate three-person human-reference validation receipt. It combines a strict investigator decision record, a separately notarized investigator findings affidavit, encrypted local case-packet custody, a salted evidence commitment, an Ed25519 signature, a recipient-curated trust registry, and signed status snapshots.

The product is a **software tool for accountable investigators and recipients**, not an automated identity verifier, notary service, background check, or guarantee of reference truth.

## Buyer and operator profiles

- Independent investigative firms and professional investigators.
- Legal, compliance, assurance, procurement, and due-diligence teams that need a privacy-preserving aggregate result.
- Organizations that want to verify a third-party investigator's signed process without receiving participants' identity documents or private statements.
- Developers integrating signed reference receipts into their own trust or procurement systems.

The independent investigator controls the confidential dossier and the signing key. The recipient controls the trusted-key registry and decides whether the investigator is independent for the stated purpose. AuthiChain provides the protocol package and a separate proprietary integration; it does not appoint itself as investigator, notary, or recipient trust authority.

## Runtime capabilities in the 0.2.0 release candidate

| Capability | Runtime |
|---|---|
| Investigator decision checklist | Exactly three entries; strict allow-list; identity resolution, distinctness, separate submissions, first-hand knowledge, relationship basis, consent and evidence review |
| Independence assessment | Requires cross-attestor contact, coordination, coaching, coercion, shared incentives, organizational dependencies and common evidence-source assessment |
| Investigator conflict check | Requires independence from beneficiary and AuthiChain operator, with clear conflict status |
| Notary companion | Exact-byte SHA-256 manifest for a Michigan jurat on the investigator's findings affidavit |
| Private dossier | Local AES-256-GCM encryption with scrypt-derived key; no hosted vault |
| Evidence commitment | Fresh 32-byte secret salt bound to the encrypted packet digest and notarized manifest |
| Key management | Ed25519 key generation; encrypted PKCS#8 private key; public key candidate remains explicitly untrusted |
| Receipt issuance | Aggregate-only JWS; no identity or per-person fields; max 180-day expiry |
| Status/revocation | Signed status snapshots with max 24-hour validity; revoked/unknown states fail closed; reactivation requires a new receipt |
| Recipient verification | Offline signature, key fingerprint, purpose, trust, expiry, status binding and freshness checks |
| Packaging | Node.js 18+, built-in modules only, npm CLI bins and strict JSON Schemas |

## Included modules

- `bin/authichain-reference.mjs`: operator CLI.
- `reference-validation.mjs`: decision gates, cryptographic receipt/status handling and verifier trust input.
- `notarial-evidence.mjs`: exact-byte integrity manifest and comparison.
- `reference-validation.d.ts` and `notarial-evidence.d.ts`: TypeScript declarations.
- `schemas/`: decision, receipt, notarial manifest, trust registry and status contracts.
- `workflows/reference-verification-v1.md`: lifecycle, roles, hard gates and custody sequence.
- `reference-validation.test.mjs` and `notarial-evidence.test.mjs`: offline tests.

## What a customer receives

The protocol package can generate:
- an aggregate public receipt (`*.jws`);
- a signed time-limited status snapshot (`*.jws`);
- a non-identifying notarial instrument manifest; and
- a private encrypted evidence packet retained by the investigator.

The recipient receives the receipt and current status snapshot. The investigator retains participant identities, identity-check source records, consent, original statements, interview notes, evidence and secret salt. The recipient must obtain and curate trust-key information independently; an issuer-created candidate key is not sufficient.

## Independence model and conflict protection

1. The investigator must be unrelated to AuthiChain, the beneficiary and all three reference subjects, with a written conflict review.
2. The notary must be a separate, impartial person. The investigator swears their findings before the notary; the notary does not assess the reference evidence.
3. The recipient or independent trust authority authenticates the investigator's public key and purpose authorization out-of-band.
4. The software is available to every user on the same Apache-2.0 terms. No selected investigator receives exclusive software, special hosting, a referral reward or a benefit tied to a favorable receipt.
5. AuthiChain cannot self-certify the investigator's independence or the receipt's underlying human checks.

## Limitations and exclusions

The package does not provide:
- identity verification, document authenticity checks, live interviews or forensic investigation;
- notary commissioning, notarization, remote-notary platform, or legal services;
- an encrypted network intake portal, hosted evidence vault, multi-user case management, or automated secure deletion;
- an online trust registry, a live status/revocation API, or an independent timestamp authority;
- automatic legal or procurement acceptance;
- a conclusion that the underlying statements are true or that a project performed successfully.

The current status file is a signed snapshot valid up to 24 hours, not a live status endpoint. Recipients must obtain a fresh status snapshot directly from the verifier. If status is missing or stale, verification is indeterminate.

Michigan notarial acts can carry a fee up to the statutory cap, and remote platforms may charge their own fees. A no-cost jurat is not guaranteed. The project requires explicit written $0 acceptance including no travel or platform fee; if unavailable, this product profile cannot satisfy the $0 combined investigator/notary constraint.

## Commercial model

The protocol software is Apache-2.0 and may be used commercially by third parties. A firm may package its own investigator services, case-management, secure storage, managed integration or support around the public protocol, subject to applicable professional law, privacy requirements and accurate role disclosures.

AuthiChain's separate platform integration is governed by the project's proprietary platform license. This brief sets no price and makes no claim of buyer demand or revenue. Any paid independent verification must be priced and contracted by the independent professional—not represented as an AuthiChain-certified result.

## Release acceptance checklist

- [ ] Native Node tests pass.
- [ ] Existing protocol conformance suite passes.
- [ ] Schemas and synthetic examples parse.
- [ ] npm pack dry-run includes all runtime files and no private artifacts.
- [ ] Release workflow stays manual-only and owner-dispatched.
- [ ] NPM publication provenance and package version are confirmed.
- [ ] No production deployment, case intake, identity collection or verifier appointment is implied by a package release.

**Current status:** all source files and the release workflow are prepared on the feature branch. Test execution, independent code review, merge, npm publication, live verifier appointment and actual reference validation remain outstanding.
