# Open Evidence Pack

A free, browser-first companion for creating and checking portable Evidence Pack files for receipts, delivery records, repairs, inspections, invoices, donations, product records, reports, and other evidence that people need to share.

The app follows the public Evidence Pack v1.0 file layout and core pack-digest rule as an **implementation preview**. It does **not** claim formal Level 1 or Level 2 conformance. The upstream specification and reference implementation are maintained separately:

- Specification and vector repository: https://github.com/locktivity/evidence-pack
- Open-source reference CLI: https://github.com/locktivity/epack
- Project site: https://epack.dev/

## What this browser companion does

- Creates `.epack` ZIP files with a root `manifest.json`, an `artifacts/` directory, embedded artifact SHA-256 digests, and a pack digest.
- Checks the archive structure, paths, manifest shape, artifact bytes, artifact digests, and pack digest.
- Allows the recipient to enter an expected pack digest received separately, to detect a substituted pack.
- Checks archive path safety, including traversal, malformed UTF-8, Unicode normalization, Windows reserved names, duplicate/colliding names, special files, excessive size, and high compression ratios.
- Processes files in the browser without an evidence upload endpoint, account, payment, or blockchain transaction.

The creator can add a context note. It is explicitly marked as creator-supplied information, not as an independently verified fact.

## What the result means

A successful Level 1-style check means:
1. The embedded files named by the manifest were found.
2. Their sizes and SHA-256 digests match the manifest.
3. The canonical artifact-list digest matches `pack_digest`.
4. No archive or manifest errors detected by this browser preview were found.

**This is not proof of authorship or truth.** The manifest is not signed by this browser tool. A publisher can replace the artifacts and the unsigned manifest together. Comparing the received pack digest with a value obtained through a separately trusted channel can detect that kind of replacement.

The manifest's `generated_at` value is based on the creator's local device clock. It is not a trusted timestamp, transparency-log receipt, or proof that the evidence existed at that time.

## Sigstore attestations and signer identity

If an `attestations/*.sigstore.json` file is present, the browser preview reports it as **present but not verified**. It does not pretend to validate Fulcio certificate chains, Rekor inclusion proofs, DSSE signatures, in-toto semantics, or a recipient's signer-identity policy.

Use the upstream `epack` verifier for Level 2 attestation verification. Configure the identity you expect the signer to have. A cryptographically valid signature is not enough unless the verified signer identity matches the recipient's trust policy.

## Local processing and privacy

The browser reads selected files locally to calculate digests and build the pack. This app does not upload evidence files to AuthiChain. The hosted page is still remote code delivered to your browser: users handling highly sensitive material should review the exact source and use a separately reviewed offline copy.

## Browser preview limits

- 500 artifacts maximum.
- 50 MB per embedded artifact.
- 100 MB total input and output pack size.
- ZIP64 is not supported by this browser-size profile.
- English-language interface.
- No Sigstore attestation creation or verification in this interface.
- No formal conformance claim. The official Level 1 vector suites and independent interoperability tests must pass before such a claim is made.

These limits are local browser safety ceilings for this preview, not changes to the upstream specification.

## Development

From the repository root:

```bash
pnpm --dir apps/verifier-web build
pnpm --dir apps/verifier-web test
```
