# LAB-01 — Signed Records, Tamper Detection, Attestation, Revocation & Expiry (Scenarios #1, #2, #4, #5)

- **Objective:** Verify signed records offline, detect tampering, validate attestations, and test revocation/expiry under `protocol/` (`Apache-2.0`).
- **Prerequisites:** Node.js 22+, Vitest (`pnpm`/`npx`). Zero network calls.
- **Sources:** `protocol/SPEC.md`, `protocol/verifier.mjs`, `protocol/{jws,verifier,draft-record}.test.mjs`.
- **Setup & Run:** `npx vitest run protocol/verifier.test.mjs protocol/jws.test.mjs protocol/draft-record.test.mjs`
- **Expected Output:** `3 passed (3)` test files, **`34 passed (34)`** tests (`jws` 11, `verifier` 22, `draft-record` 1).
- **Negative Cases:** Modified payload bytes, expired timestamps, revoked IDs, and invalid signatures fail closed.
- **Validation:** Exit code `0`, zero skipped/failed assertions.
- **Troubleshooting:** Do **not** run `node --test` directly on `protocol/*.test.mjs` — they require Vitest.
- **Cleanup:** None (in-memory).
- **Instructor & Answer Key:** Note the separate `Apache-2.0` license under `protocol/LICENSE` and sibling repo `undone0603/authichain-verify`.
