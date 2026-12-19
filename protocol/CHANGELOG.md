# Changelog — authichain-verify

## 0.2.0 — offline investigator reference-verification runtime (release candidate)

- Add `authichain-reference` CLI for key generation, exact-byte jurat manifests, encrypted local evidence packets, strict investigator-decision validation, Ed25519 aggregate receipt issuance, signed 24-hour status snapshots, revocation, and offline recipient verification.
- Add a non-identifying investigator decision contract requiring three individually checked attestations, cross-attestor non-coordination/dependency review, a clear verifier conflict review, and a separately commissioned notary's completed jurat.
- Add strict schemas for investigator decisions, status snapshots, and caller-curated trusted-key registries.
- Add a no-dependency local encrypted case-packet container (AES-256-GCM + scrypt) and require successful authentication before receipt issuance.
- Bind the verifier key ID to the SHA-256 fingerprint of its Ed25519 public key. Verification fails closed for absent/untrusted keys, missing purpose authorization, invalid signatures, expired receipts, revoked receipts, stale status snapshots, and mismatched status bindings.
- Add native Node.js test coverage for investigator decision gating, PII/extra-field rejection, Ed25519 receipt/status checks, revocation, status freshness, and secret-salt validation.
- Add the no-charge notarized-instrument byte-integrity utility and TypeScript declarations.
- This is a source-branch release candidate only. The published npm 0.1.1 package remains unchanged until an owner-run manual publish workflow is explicitly dispatched after review and CI.

## Unreleased

Verifier additions (RES-73). No version bump here; publishing stays a separate, owner-run step (`npm-publish-verify.yml` is manual only).

- `verifyAttestationJws(jws, jwks)`: offline check of a v0.1 attestation seal (compact JWS, EdDSA, `typ` `AC-ATTESTATION+JWS`) against a JWKS the caller holds. Verdict `valid-offline` or `invalid`. Does not check live revocation.
- `verifyRecord(..., { jwks })` and CLI `--jwks`: optionally require a record's `did:key` signer to be a key in a JWKS (`checks.issuerInJwks`). Without `jwks`, behaviour is unchanged; 28/28 conformance fixtures still pass under `--strict`.
- `didKeyFromJwk`, `base58Encode` exported. Ship the attestation v0.1 test fixture and its public test key in `examples/`.
- README quickstart. More package keywords.
- `python/`: Python port (`authichain_verify`, depends only on `cryptography`), same CLI contract, passes the same conformance fixtures and ported unit tests. Not on PyPI yet.

### Earlier in Unreleased: documentation only

No version bump in this change; the release that ships it is a separate PR. Verifier logic, CLI, types and example records are unchanged.

Claims corrected so every named standard is either what the code does or is labelled as planned:

- README: removed a bullet describing an optional carriage profile. It linked to a repo directory that is not in the npm package.
- SPEC §2: removed the settlement-carriage row and the dual-digest hashing note. Neither ships in this package; the verifier hashes with SHA-256 only.
- SPEC §2: removed the claim that a third-party VC 2.0 verifier will validate the signature. The spec now says records follow the W3C VC Data Model 2.0 structure and have not been tested with third-party VC verifiers.
- SPEC §7: "conforms" now reads "conforms to this specification".
- SPEC §8: post-quantum signatures (ML-DSA, FIPS 204) are listed as planned, not implemented.
- SPEC §9 (optional carriage profile) removed. It described code that is not in this package.
- `CHANGELOG.md` now ships in the package.

## 0.1.1 — 2026-09-29

- README: install from npm and a worked offline check of the Polygon mainnet demonstration record.
- Ship `examples/polygon-anchor-1.{record,anchor}.json`.
- Author and copyright: Zachary Kietzman (AuthiChain).

## 0.1.0 — 2026-09-27

- First npm release of the offline reference verifier.
