# AuthiChain Protocol

This directory contains the open-source reference implementation of the AuthiChain verification protocol.

- Spec: [`SPEC.md`](SPEC.md)
- Offline verifier: `node verifier.mjs record.json`
- npm package: [`authichain-verify`](https://www.npmjs.com/package/authichain-verify) — see [Install](#install)

## Quickstart: verify offline

Works today with the published package (`authichain-verify` 0.1.1 on npm). Nothing here needs an account or contacts an AuthiChain server.

```bash
npm install authichain-verify
npx authichain-verify node_modules/authichain-verify/examples/record.json
# prints (pretty-printed) verdict "valid-unanchored", reasons [], checks.signature true
```

The record carries its signer as a `did:key`; the verifier checks the Ed25519 signature over the RFC 8785 canonical form of the record. Edit any field in the JSON and run it again: the verdict becomes `invalid` with `signature_invalid`.

### Check a seal against a JWKS (next release, not on npm yet)

Pass any JWKS you hold with `--jwks`. It accepts Ed25519 keys in the standard JWK form `{"kty":"OKP","crv":"Ed25519","x":"<base64url>","kid":"…"}`, and every check is offline. AuthiChain's production key will be listed here once a production-signed sample seal verifies against https://authichain.com/protocol/jwks.json.

To see it work without a real seal, the package ships the repo's public test fixture and its test key:

```bash
npx authichain-verify --jwks node_modules/authichain-verify/examples/attestation-fixture.jwks.json \
  node_modules/authichain-verify/examples/attestation-fixture.jws
# verdict "valid-offline"; the -tampered.jws fixture gives "invalid" / "signature_invalid"
```

(The fixture payload expires 2027-01-01, after which the same command reports `expired`.)

What a seal check covers: EdDSA with `typ` `AC-ATTESTATION+JWS`, a `kid` found in your JWKS, a valid signature, an unexpired payload, and a signed `decision: "verified"` with `status: "active"`. What it does **not** cover: live revocation or supersession (that status lives in the issuer's registry and needs a network call), and whether the physical item in your hand is the one the seal names. A valid signature proves who signed the payload and that it wasn't changed, nothing more.

Library: `verifyAttestationJws(jws, jwks, { now? })` and `verifyRecord(record, anchor, { jwks })`, plus `didKeyFromJwk(jwk)`.

### Python

A Python port (`authichain_verify`, depends only on `cryptography`) lives in the source repository under `protocol/python`. It passes the same 28 conformance fixtures under `--strict` and ports the JS unit tests. It is not on PyPI yet.

## Install

```bash
npm install authichain-verify
npx authichain-verify node_modules/authichain-verify/examples/record.json
node -e "import('authichain-verify').then(({verifyRecord})=>console.log(verifyRecord(require('./node_modules/authichain-verify/examples/record.json')).verdict))"
```

Both of the last two lines verify the bundled example record offline and report `valid-unanchored`. To check a record anchored on Polygon mainnet, run:

```bash
npx authichain-verify node_modules/authichain-verify/examples/polygon-anchor-1.record.json node_modules/authichain-verify/examples/polygon-anchor-1.anchor.json
```

That reports `verified`: the signature checks and the anchor carries the record's hash. The verifier never goes online, so it doesn't confirm the transaction itself (`0x24911473…` in Polygon block 94680852). Look that up on any Polygon explorer. Point them at your own record (and optional anchor: `authichain-verify record.json anchor.json`) to check real ones.

- CLI: `authichain-verify [--jwks jwks.json] <record.json> [anchor.json]` (or `--jwks jwks.json <seal.jws>`) prints `{ verdict, reasons, checks }` as JSON. It exits 0 for `verified` / `valid-unanchored` / `valid-offline`, 1 for `invalid` and 2 for usage errors. Set `ALLOW_TESTNET=1` to accept testnet anchors.
- Library: `verifyRecord(record, anchor?, { allowTestnet?, now?, jwks? })`, `verifyAttestationJws(jws, jwks, { now? })`, plus `canonicalize`, `signingBytes`, `sha256Hex`, `base58Decode`, `base58Encode`, `publicKeyFromDidKey` and `didKeyFromJwk`. Types ship in `verifier.d.ts`.
- Zero dependencies, Node ≥ 18, ESM only.
- The package contains only `verifier.mjs`, its types, the CLI, the example records and attestation test fixture, `SPEC.md`, this README, `CHANGELOG.md` and `LICENSE`. The conformance suite stays in the repo: `npm run conformance`.

## Independent human-reference verification runtime (v0.2.0 candidate)

The package now includes an offline workflow for a qualified independent investigator to produce an aggregate human-reference receipt without sending participant identities or source material to AuthiChain.

It is a **decision-recording and cryptographic packaging tool**, not an automated investigator. It does not perform identity checks, interviews, evaluate the truth of statements, verify a notary's commission, or decide whether a candidate is independent. Those are human/official checks recorded by the investigator and later appraised by the recipient's own trust authority.

### Install / run from source

Node.js 18 or newer; no runtime dependencies. The release candidate is `0.2.0`; it is not on npm yet. After the owner-run manual publish, install it with `npm install -g authichain-verify@0.2.0` and run `authichain-reference --help`. Until that release exists, run the CLI from this checked-out source tree:

```bash
cd protocol
node bin/authichain-reference.mjs --help
node --test notarial-evidence.test.mjs reference-validation.test.mjs
node conformance/run.mjs --strict -- node verifier.mjs
```

The npm package exposes the executable as `authichain-reference` and the programmatic module as `authichain-verify/reference-validation`. The standalone notarial integrity module is exposed as `authichain-verify/notarial-evidence`.

### Runtime modules

| Module | Responsibility |
|---|---|
| `reference-validation.mjs` | Validates the investigator's non-identifying decision record; builds the aggregate receipt; signs Ed25519 JWS; verifies receipts against caller-curated trust and signed status snapshots. |
| `bin/authichain-reference.mjs` | Key generation, jurat manifest generation, encrypted evidence packet sealing/opening, receipt issuance, status refresh/revocation, and offline recipient verification. |
| `notarial-evidence.mjs` | SHA-256 of the exact notarized findings instrument and byte-integrity verification. It does not authenticate the notary or prove the affidavit true. |
| `schemas/` | Strict decision, public receipt, notarial manifest, trusted-key registry, and status snapshot contracts. |
| `examples/reference-decision.synthetic.json` | Synthetic checklist example only. Never treat it as a real attestation or a valid case. |

### Local operator sequence

Create the local output directories first. Set secrets in a secure local environment. Never put secret values in shell history, command-line arguments, source control, shared CI logs, or the public case receipt. The CLI accepts only the **environment variable names**.

```bash
mkdir -p private release
```

```bash
# 1. Generate a verifier-controlled Ed25519 key pair.
# The private key is encrypted with the passphrase in the named env var.
node bin/authichain-reference.mjs keygen \
  --issuer-id did:web:your-independent-verifier.example \
  --private-key-out ./private/verifier-ed25519.pem \
  --candidate-key-out ./private/verifier-key-candidate.json \
  --passphrase-env AUTHICHAIN_VERIFIER_KEY_PASSPHRASE

# 2. Encrypt the verifier's confidential case dossier (e.g. a ZIP).
# It should contain original statements, consent, identity-check outcomes,
# interview/evidence notes, the investigator affidavit and notarial certificate.
node bin/authichain-reference.mjs vault seal \
  --input ./private/case-dossier.zip \
  --out ./private/case-dossier.acv \
  --passphrase-env AUTHICHAIN_EVIDENCE_VAULT_PASSPHRASE

# 3. Make and verify a non-identifying digest manifest for the exact jurat instrument.
node bin/authichain-reference.mjs manifest \
  --affidavit ./private/investigator-findings-affidavit.pdf \
  --act-date 2026-12-10 \
  --out ./private/notarial-manifest.json

# 4. Issue only after the investigator completes the real work and fills
#    decision.json from actual evidence. The issue command authenticates the
#    encrypted packet, checks the exact affidavit bytes, validates all gates,
#    and signs the aggregate receipt and a time-limited status snapshot.
node bin/authichain-reference.mjs issue \
  --decision ./private/decision.json \
  --evidence-packet ./private/case-dossier.acv \
  --vault-passphrase-env AUTHICHAIN_EVIDENCE_VAULT_PASSPHRASE \
  --affidavit ./private/investigator-findings-affidavit.pdf \
  --manifest ./private/notarial-manifest.json \
  --private-key ./private/verifier-ed25519.pem \
  --key-passphrase-env AUTHICHAIN_VERIFIER_KEY_PASSPHRASE \
  --salt-env AUTHICHAIN_REFERENCE_EVIDENCE_SALT_HEX \
  --issuer-id did:web:your-independent-verifier.example \
  --receipt-out ./release/reference-receipt.jws \
  --status-out ./release/reference-status.jws
```

Generate a fresh 32-byte salt for each case (for example, with `openssl rand -hex 32`) and keep it with the verifier's confidential record. The encrypted dossier and secret salt remain in the verifier's custody. Only the aggregate receipt and a signed status snapshot are intended for recipient delivery.

### Recipient trust and verification

The key file emitted by `keygen` is explicitly marked `untrusted` and `independent:false`. It is only a **candidate key record**. A separate trust authority or recipient must verify the investigator's legal identity, key control, conflicts, separation from the beneficiary, confidentiality arrangements, and authority for this specific purpose. The recipient then adds that verified record to its own `reference-trusted-keys` registry. Never use an issuer-supplied registry as proof of its own independence.

```bash
node bin/authichain-reference.mjs verify \
  --receipt ./received/reference-receipt.jws \
  --status ./received/reference-status.jws \
  --trusted-keys ./recipient/reference-trusted-keys.json
```

The verifier signs a status snapshot valid for at most 24 hours. It is **not a live status service**. The independent verifier must provide a fresh signed status snapshot when a recipient checks the receipt; missing, stale, unknown, expired, mismatched, or revoked status fails closed. To revoke, the verifier signs a new snapshot:

```bash
node bin/authichain-reference.mjs status \
  --receipt ./release/reference-receipt.jws \
  --state revoked \
  --reason-code withdrawal \
  --private-key ./private/verifier-ed25519.pem \
  --key-passphrase-env AUTHICHAIN_VERIFIER_KEY_PASSPHRASE \
  --out ./release/reference-status-revoked.jws
```

### Privacy and assurance boundaries

- The decision JSON is intentionally aggregate and contains no names, contact details, identity document data, per-person hashes, or source statements. Unknown fields are rejected.
- The encrypted case dossier is authenticated with AES-256-GCM and a key derived using scrypt. This is local file encryption, not a substitute for full-disk encryption, secure backups, access control, or an investigator's retention/deletion procedures.
- The signed receipt states that the investigator completed a defined process. It does not prove the truth of every statement, project success, customer satisfaction, payment, product performance, or procurement eligibility.
- The notarial manifest proves only exact-byte integrity after capture. It does not prove notary commission, appearance, oath execution, impartiality, or truth.
- A caller-curated trust registry is an external input. The software cannot independently establish that the person who curated it was independent.
- No network, hosting, database, AuthiChain account, or paid service is used by this local runtime.

## Notarized investigator evidence (offline)

The package also exposes a small, zero-dependency integrity helper for a notarized investigator findings affidavit:

```js
import {
  createNotarialEvidenceManifest,
  verifyNotarialEvidenceInstrument,
} from './notarial-evidence.mjs';
import { readFileSync } from 'node:fs';

const instrument = readFileSync('./investigator-findings-affidavit-notarized.pdf');
const manifest = createNotarialEvidenceManifest(instrument, '2026-12-10');
console.log(verifyNotarialEvidenceInstrument(manifest, instrument)); // { valid: true }
```

The source-branch package export is `authichain-verify/notarial-evidence`, with TypeScript declarations at `notarial-evidence.d.ts`. **This addition is not yet included in the currently published npm version 0.1.1.** Use the checked-out `protocol/` source until a new package release is authorized and published.

The manifest contains only a jurisdiction, jurat act type, act date, and SHA-256 digest of the exact notarial instrument. Keep the original instrument and all notary identity/commission records in the investigator's confidential file. This helper proves exact-byte integrity only: it does **not** verify the notary's commission, appearance, oath, impartiality, or the truth of the investigator's findings. A qualified reviewer must check the actual notarial certificate and official commission record separately.

The JSON Schema is `schemas/notarial-evidence-manifest-v1.schema.json`. Use a jurat for the investigator's sworn findings affidavit where legally appropriate; an acknowledgment is not an oath. Check jurisdiction-specific law before using this Michigan profile elsewhere.

## Licensing

This component is licensed under the **Apache License 2.0**.
