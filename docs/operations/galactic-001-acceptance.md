# GALACTIC-001 independent qualification — HOLD

Reproduce on your own system using the exact Git commit supplied in the acceptance manifest. No credentials, production database, wallet balance, live payment, or privileged cloud access is required for these tests. Install dependencies from the committed lockfile (Node 22+, repository-pinned pnpm); obtain postgres:17-alpine separately before running the local harness. Record image digest, tool versions, commit, UTC and complete command results. Do not infer production authorization from these tests.

```sh
git rev-parse HEAD
pnpm exec vitest run src/lib/x402-shared-claim.test.ts src/lib/galactic*.test.ts src/lib/x402.test.ts src/lib/paid-seal-verify.replay.test.ts
node scripts/ci/check-node-test-runners.mjs
node --test scripts/growth/galactic-receipt.prototype.test.mjs scripts/ci/check-node-test-runners.test.mjs
bash scripts/ci/galactic-local-postgres.sh
```

Expected: 72 targeted Vitest cases, 13 node:test cases, runner registry complete, one winner per authorization, one recovery challenge redemption, distinct-nonce concurrency limited by the shared cap, legacy spend included, expired completed spend removed, unresolved reservations retained, missing/mismatched policy refused, public roles denied. A lost response must not authorize another settlement attempt. Test fixture database is disposable and loopback-only; it refuses an occupied port and waits for an authenticated SQL query.

Failure recovery: the missing node:test registration is now covered by both runner lists; the database-startup race is addressed by the authenticated readiness probe. The CircleCI quality job's precise failing step has not been retrieved; its gate remains mandatory.

Limitations: this is a candidate shared adapter, not production-wide route cutover. Legacy endpoints must be migrated and qualified; authenticated app-runtime identity, exact-head protected CI and independent acceptance are outstanding. The policy table is intentionally unseeded. Never apply this migration to production or initiate a live settlement under HOLD. Publish independent findings including failures and disagreements, with no requirement to endorse the project.
