# ML-DSA-87 self-test against NIST ACVP sample vectors

**Status: 205 / 205 pass, 0 fail, 0 skipped.**

> This is self-testing against NIST's *public* ACVP-Server sample vectors. It is **not** a CAVP
> validation, not a CAVP/CMVP certificate, and must not be described publicly as "NIST validated",
> "FIPS 204 certified", or similar.

## What was tested

| Item | Value |
|---|---|
| Vector source | https://github.com/usnistgov/ACVP-Server, `gen-val/json-files/ML-DSA-{keyGen,sigGen,sigVer}-FIPS204` |
| Vector commit | `3adf0837732eab0f801b387692b2db2166687208` (2026-12-21) |
| Files used | `internalProjection.json` (inputs + answers); answers cross-checked against `expectedResults.json`: 205/205 identical |
| Filter | `parameterSet == "ML-DSA-87"` only |
| Library | `@noble/post-quantum` **0.6.1** (integrity `sha512-+pormrDZwjRw05U8ADK4JpHejo87+gBd+muRBB/ozztH5yhDLMDF4jHQWN3NQQAsu1zBNPWTG0ZwVI0CR29H0A==`, identical to `workers/authichain-com/pnpm-lock.yaml` on branch `feat/pqc-hybrid-mldsa87-20261226`) |
| Hash lib | `@noble/hashes` **2.2.0** (same pin as the Worker on `main`) |
| Runtime | Node v22.24.0 |
| Worker version source | `main` @ `f8fccb3d` has no `@noble/post-quantum` dep yet; version taken read-only from the in-progress pqc branch working tree (`package.json` + lockfile) |

## Results by mode / test group

| Mode | tgId | Group | Library path | Pass | Fail | Skip |
|---|---|---|---|---|---|---|
| keyGen | 3 | AFT, seed → pk, sk | `ml_dsa87.keygen(seed)` (pk **and** sk compared byte-for-byte) | 25 | 0 | 0 |
| sigGen | 5 | deterministic / external / pure (with context) | `ml_dsa87.sign(msg, sk, {context, extraEntropy:false})` | 15 | 0 | 0 |
| sigGen | 6 | deterministic / external / HashML-DSA | `ml_dsa87.prehash(H).sign(...)` (4) + core path (11)¹ | 15 | 0 | 0 |
| sigGen | 11 | deterministic / internal / externalMu | `ml_dsa87.internal.sign(mu, sk, {externalMu:true, extraEntropy:false})` | 15 | 0 | 0 |
| sigGen | 12 | deterministic / internal | `ml_dsa87.internal.sign(M', sk, {extraEntropy:false})` | 15 | 0 | 0 |
| sigGen | 17 | hedged / external / pure (with context) | `ml_dsa87.sign(msg, sk, {context, extraEntropy: rnd})` | 15 | 0 | 0 |
| sigGen | 18 | hedged / external / HashML-DSA | `prehash(H)` (4) + core path (11)¹ | 15 | 0 | 0 |
| sigGen | 23 | hedged / internal / externalMu | `internal.sign(mu, …, {externalMu:true, extraEntropy: rnd})` | 15 | 0 | 0 |
| sigGen | 24 | hedged / internal | `internal.sign(M', …, {extraEntropy: rnd})` | 15 | 0 | 0 |
| sigVer | 5 | external / pure | `ml_dsa87.verify(sig, msg, pk, {context})` | 15 | 0 | 0 |
| sigVer | 6 | external / HashML-DSA | `prehash(H).verify` (3) + core path (12)¹ | 15 | 0 | 0 |
| sigVer | 11 | internal / externalMu | `internal.verify(sig, mu, pk, {externalMu:true})` | 15 | 0 | 0 |
| sigVer | 12 | internal | `internal.verify(sig, M', pk)` | 15 | 0 | 0 |
| **Total** | | | | **205** | **0** | **0** |

- **sigGen**: each produced signature must equal NIST's byte-for-byte (hedged groups replay NIST's `rnd`, so they are reproducible), and must also verify under the given `pk`.
- **sigVer**: 12 valid cases accepted; all 48 negative cases rejected (12 each: modified message, modified signature commitment, modified hint, modified z).
- Context strings: external groups include contexts of varying lengths, including empty.
- **Harness sanity check**: one answer per ML-DSA-87 group was deliberately corrupted (13 mutations); the harness reported exactly those 13 as failures with their tcIds.

¹ **HashML-DSA "core path"**: `ml_dsa87.prehash(H)` intentionally refuses pre-hash functions with
less than 256-bit collision strength for ML-DSA-87 (library security policy; FIPS 204 §5.4
recommends a hash at least as strong as the parameter set). It accepts SHA2-512, SHA3-512 and
SHAKE-256 (512-bit output). For the other hashes NIST tests (SHA2-224/256/384/512-224/512-256,
SHA3-224/256/384, SHAKE-128), the harness builds FIPS 204's
`M' = 0x01 || len(ctx) || ctx || OID(H) || H(msg)` with the library's own `getMessagePrehash` and
runs `ml_dsa87.internal.sign/verify`. These all pass, but they exercise the core plus formatting,
not the public `prehash()` entry point (which by design throws for those hashes). Counted as pass,
flagged `coreOnly` in `results.json` (11 + 11 + 12 = 34 cases).

## Skipped groups

None. `@noble/post-quantum` 0.6.1 exposes every ML-DSA-87 group in the ACVP files: pure, pre-hash,
internal, and externalMu.

## Failures

None.

## Wrapper round trip (step 3)

**Not run.** As of 2026-12-26 ~17:35 EST the hybrid Ed25519 + ML-DSA-87 work
(`feat/pqc-hybrid-mldsa87-20261226`) has no PR on GitHub and isn't merged; the local working tree
only changes `package.json`/lockfile so far, with no wrapper code yet. Once it merges, add a
round trip: keyGen from an ACVP seed → wrapper sign → compare the ML-DSA half to a direct
`ml_dsa87.sign` with the same context → wrapper verify, plus the sigVer negatives.

## How to rerun

```bash
./fetch-vectors.sh            # sparse fetch of the pinned ACVP-Server commit
npm i --no-save @noble/post-quantum@0.6.1 @noble/hashes@2.2.0   # if not already installed
node run-acvp.mjs             # exit code 0 = all pass; writes results.json (per-tcId detail)
```
Env: `ACVP_DIR` (json-files dir), `ACVP_OUT` (results path), `ACVP_SHA` (vector commit for fetch).

## What a real CAVP certificate still needs

1. **Define the module under test.** CAVP validates a specific implementation on a specific
   operating environment (here: `@noble/post-quantum` 0.6.1 on Cloudflare Workers / V8 isolate,
   or Node). The certificate names that implementation and environment.
2. **ACVP access.** Request NIST ACVP **demo** server credentials (TLS client cert + TOTP seed).
   This means emailing NIST, **which Zac has to approve first**. Then register ML-DSA keyGen /
   sigGen / sigVer capabilities, download live test sessions, answer them, and get "passed" on demo.
3. **Production validation through an accredited lab.** Production ACVP submissions go only
   through a NVLAP-accredited CST lab (NIST doesn't take them from vendors directly). The lab runs
   or reviews the production sessions and submits for the certificate (an "A####" number). This
   costs money (lab fees, typically thousands of USD), so it falls under Zac's "no payments until
   revenue" rule.
4. **Optional but often expected next:** CMVP (FIPS 140-3) module validation is a separate, much
   larger and costlier process; an algorithm certificate alone doesn't make a FIPS 140-3 module.
5. **Wording until then:** something like "tested against NIST ACVP-Server ML-DSA-87 sample vectors
   (commit 3adf083…), 205/205 pass" is accurate. "CAVP validated / certified" is not.
