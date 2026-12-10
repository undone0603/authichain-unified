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
