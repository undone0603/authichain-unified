# Open Evidence Envelope

A free, browser-based tool for packaging evidence with SHA-256 file hashes and a detached Ed25519 signature. It is designed for receipts, deliveries, repairs, inspections, invoices, donations, product records, and other evidence that people need to share and check.

## User promise

- No account, payment, blockchain transaction, or evidence upload endpoint.
- File hashing, ZIP creation, signing and verification run in the browser.
- Portable ZIP format with original files, `manifest.json`, and `manifest.sig.json`.
- A recipient can verify file hashes and the Ed25519 signature without contacting AuthiChain.
- The creator can export a private-key backup and reuse that signing identity.

## Trust model — read before relying on a result

There are two separate checks:

1. **Integrity:** the SHA-256 hashes of the included files match the file digests recorded in the manifest.
2. **Signer key:** an Ed25519 signature verifies against the public key embedded in the signature record.

A valid signature against an included key is not, by itself, proof of who controls that key. For a trusted-signer result, the recipient must compare the displayed SHA-256 fingerprint with a fingerprint obtained independently through a channel they already trust. If the fingerprint is not pinned, the verifier reports `VALID_UNPINNED_KEY`. If it does not match the recipient's expected value, the result is `KEY_FINGERPRINT_MISMATCH`.

Even a trusted signature and matching file hashes do **not** prove that a statement is true, that the signer is the legal owner of a real-world identity, that a physical item matches a record, or that a regulatory requirement is satisfied. The manifest's creation time comes from the creator's device clock; it is not a trusted timestamp or third-party receipt.

## Private key safety

The private-key backup is a separate, unencrypted JSON file. Anyone who obtains it can sign using that key. Store it in an encrypted password manager or secure offline storage. Never put it in the evidence ZIP, email it to recipients, commit it to source control, or upload it to a website. Losing the private key means losing the ability to sign with that identity.

The public-key fingerprint is not secret and should be sent separately from the ZIP when a recipient needs to pin the signer.

## Limits

- Maximum 50 evidence files and 100 MB total in this initial version.
- Current web interface is English-only.
- Ed25519 Web Crypto support and a secure HTTPS context are required. No weaker signing fallback is used.
- This application is a packaging and integrity utility, not an authenticity certification, forensic tool, legal opinion, or fact-checking service.
- The hosted interface is remote code. Users handling highly sensitive evidence should review the exact source/release and use a separately reviewed offline copy.

## Run checks

From the repository root:

```bash
pnpm --dir apps/verifier-web build
pnpm --dir apps/verifier-web test
```
