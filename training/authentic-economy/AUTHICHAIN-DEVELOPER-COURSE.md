# AuthiChain Developer Course (Track B / Module 2)

> **License:** PolyForm SB / NC 1.0.0 (`protocol/` is **`Apache-2.0`**) | **Baseline:** `7e5aeb78f`
> **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

---

## 1. Protocol Layer (`protocol/`, `Apache-2.0`)

- Canonical spec: `protocol/SPEC.md`
- Offline verifier: `protocol/verifier.mjs` (paired with sibling public repo `undone0603/authichain-verify`, `Apache-2.0`, updated 2026-12-04).
- Verified Vitest suite: `npx vitest run protocol/verifier.test.mjs protocol/jws.test.mjs protocol/draft-record.test.mjs` → **`34/34 PASS`** (`jws` 11, `verifier` 22, `draft-record` 1).
- *Tooling gotcha:* Do **not** run `node --test` directly on `protocol/*.test.mjs` — they import Vitest globals.

## 2. GS1 Digital Link Resolver (`workers/gs1-resolver/`)

- Source: `src/index.ts`, `src/gs1.ts`, `src/dl.ts`, `src/clone.ts`.
- Verified Node strip-types tests: `gs1.test.ts` (**`8/8 PASS`**) + `clone.test.ts` (**`9/9 PASS`**).
- Key states: `issued` → `active` → `clone_suspected` (≥3 distinct regions in 6h) → `cloned` (≥5 regions or ≥12 scans), plus terminal `revoked` and `not_found`.
- **Honesty invariant:** Unknown identifiers return `not_found` — never `authentic`, never `counterfeit`. Every status carries both `proves` and `doesNot` (`STATUS_COPY`).

## 3. JWKS, Revocation & Trust Endpoints

| Endpoint | Status (2026-12-28) | Role |
|---|---|---|
| `https://authichain.com/.well-known/jwks.json` | `200 OK` | Public Ed25519 key for `authichain-com` |
| `https://signal.authichain.com/.well-known/jwks.json` | `200 OK` (`kid: HVBG77jtNtuoWeVToc80peLvs0-VBRb4zxDjRh5I0Pc`) | Public Ed25519 key for `/track-record` (after DO recycle `7c21ab7b`) |
| `https://authichain.com/.well-known/revocation-list.json` | `200 OK` (PR `#3033`, `6f8dc4b0`) | Public revocation manifest |
| `https://authichain.com/trust` & `/llms-full.txt` | `200 OK` (PR `#3033`, `6f8dc4b0`) | Trust posture (`quantum_safe: false`) |

## 4. Hands-On Labs
- [`REPRODUCIBLE-LABS/LAB-01-protocol-signed-tampered-attestation-revocation.md`](REPRODUCIBLE-LABS/LAB-01-protocol-signed-tampered-attestation-revocation.md) (Scenarios #1, #2, #4, #5)
- [`REPRODUCIBLE-LABS/LAB-02-gs1-resolution-vs-verification.md`](REPRODUCIBLE-LABS/LAB-02-gs1-resolution-vs-verification.md) (Scenario #3)
