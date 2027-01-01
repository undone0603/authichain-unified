# Engineering Achievements Casebook — 8 Verified Cases

> **Baseline:** `undone0603/authichain-unified` @ `7e5aeb78f` | **Honesty Rule:** All test runs cited are self-tests or CI checks (`independent_verification: false` unless externally verified).
> **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

---

## Case 1 — PR `#3031` (`88cdccd8c`) & PR `#3033` (`a39918b15`): Green CI Merge, Live `404`s
- **Original problem:** 4 trust URLs returned HTTP `404` on `authichain.com` right after PR `#3031` merged.
- **Why it matters:** Broken `/trust` and `revocation-list.json` hurt enterprise technical diligence immediately.
- **Historical context:** PR `#3031` (merged `2026-12-28T00:48:39Z`) added 5 files under `public/`.
- **Design decision:** Serve trust routes dynamically inside the Cloudflare Worker rather than assuming static `public/` hosting.
- **Architecture:** `workers/authichain-com/src/discovery-routes.ts` & `llms-txt.ts`.
- **Implementation:** PR `#3033` (`89351b077` → `a39918b15`) wired `/trust`, `/trust.html`, `/.well-known/alion-agent.json`, `/.well-known/revocation-list.json`, `/llms-full.txt`; deployed `6f8dc4b0`.
- **Files & commits:** `public/*`, `workers/authichain-com/src/discovery-routes.ts`, `trust-routes.test.ts`; `88cdccd8c`, `a39918b15`.
- **Tests & CI:** `17/17` Vitest PASS at merge; live HTTP `200` on all 5 URLs (`ACAO: *` on `/llms-full.txt`).
- **Outcome:** Eliminated live buyer-facing `404`s.
- **Reproduction:** `curl.exe -sS -o NUL -w "%{http_code}\n" https://authichain.com/trust https://authichain.com/.well-known/revocation-list.json`.
- **Limitations:** Static `public/` copies still coexist; keep in sync.
- **Independent verification:** `false` (self-test + read-only HTTP probe).
- **Commercial relevance:** Cleans diligence path for `$250` pilot prospects.
- **Learning objectives:** Always verify live routes after CI green merges.

## Case 2 — PR `#3032` (`8254c835d`) & DO Recycle (`7c21ab7b`): Edge CORS & Secret Caching
- **Original problem:** `OPTIONS` preflight on `signal.authichain.com` returned `402` without `ACAO: *`; `jwks.json` returned `{"keys": []}` after `Secret Change`.
- **Why it matters:** Agents cannot verify signed receipts or preflight browser calls without CORS + public JWKS.
- **Historical context:** `SignalShop` Durable Object cached `this.signerPromise` across secret-only version `86c0672f`.
- **Design decision:** Serve stateless CORS/verify at the front Worker edge; recycle DO isolate via `wrangler deploy --keep-vars`.
- **Architecture:** Front Worker `fetch()` → `SignalShop` DO.
- **Implementation:** PR `#3032` (`8254c835d`); BOM-free UTF-8 `wrangler secret bulk` + deploy `7c21ab7b`.
- **Files & commits:** `workers/authichain-signal/src/{index,track-record}.mjs`; `8254c835d`, `7c21ab7b`.
- **Tests & CI:** `30/30` `node:test` PASS in PR `#3032`; live `jwks.json` serves `1` Ed25519 key (`kid: HVBG77jtNtuoWeVToc80peLvs0-VBRb4zxDjRh5I0Pc`); `/track-record` reports `signing.signed: true`.
- **Outcome:** Live CORS `204` & Ed25519 JWKS active.
- **Reproduction:** `curl.exe -sS https://signal.authichain.com/.well-known/jwks.json`.
- **Limitations:** `calls.total: 0`; vendored `CONF-005` isolated.
- **Independent verification:** `false`.
- **Commercial relevance:** Enables signed paid API receipts.
- **Learning objectives:** Verify live endpoint output after secret rotation.

## Case 3 — PR `#3034` (`1501eae67`) & PR `#3035` (`265e3d3a2`): Least-Privilege Probes
- **Original problem:** `health.py` & `pulse.py` read `SUPABASE_SERVICE_ROLE_KEY`; `pulse.py` polled dead Vercel CSS `404`.
- **Why it matters:** Over-privileged monitoring credentials widen blast radius.
- **Historical context:** Zero Trust audit of `agentz/core/`.
- **Design decision:** Migrate read-only probes to anon keys w/ bounded timeouts & Cloudflare health URL.
- **Architecture:** Anon REST health check + `l0/1.0` interop check.
- **Implementation:** PR `#3034` (`35f3d3f2e` → `1501eae67`), PR `#3035` (`361df7de0` → `265e3d3a2`).
- **Files & commits:** `agentz/core/{health,pulse}.py`; `1501eae67`, `265e3d3a2`.
- **Tests & CI:** `19/19` pytest + `4/4` pytest PASS at merge.
- **Outcome:** Two probes hardened without breaking active write paths.
- **Reproduction:** `git show 1501eae67` and `git show 265e3d3a2`.
- **Limitations:** 4 remaining `supabase_service_key` callers (`CONF-006`).
- **Independent verification:** `false`.
- **Commercial relevance:** Concrete Zero Trust remediation proof.
- **Learning objectives:** Remediate blast radius incrementally.

## Case 4 — `agentz/cloudflare-mcp`: Durable Scheduler & Lease Recovery
- **Original problem:** Unleased `running` rows could stall or replay twice after crashes.
- **Why it matters:** Autonomous ops require idempotent recovery and DB-level authorization bounds.
- **Historical context:** Cloudflare D1 probe scheduler migrations.
- **Design decision:** SQL `CHECK(authorization_class IN ('read_only_public'))`, `max_attempts`, pre-fetch expiry, one-shot `0003` recovery.
- **Architecture:** `agentz_tasks` + `agentz_task_events` + `agentz_learnings`.
- **Implementation:** `migrations/{0002_lease_recovery,0003_scheduler_recovery}.sql`.
- **Files & commits:** `agentz/cloudflare-mcp/*` (`7e5aeb78f`).
- **Tests & CI:** `8/8` `node --test` PASS (`scheduler-recovery.test.mjs`).
- **Outcome:** Expired tasks never fetch; legacy rows recover once.
- **Reproduction:** `node --test agentz/cloudflare-mcp/scheduler-recovery.test.mjs`.
- **Limitations:** Uses in-memory `node:sqlite` stand-in.
- **Independent verification:** `false`.
- **Commercial relevance:** Reliable SRE & monitoring foundation.
- **Learning objectives:** Put safety invariants inside DB constraints.

## Case 5 — `protocol/` (`Apache-2.0`): Offline Verifier & JWS Verification
- **Original problem:** Verification must work completely offline without trusting live host assertions.
- **Why it matters:** Portable trust requires standalone, permissively licensed verification code.
- **Historical context:** `protocol/` separated under `Apache-2.0` (`protocol/LICENSE`), paired with public repo `undone0603/authichain-verify`.
- **Design decision:** Standalone `verifier.mjs` + canonical `SPEC.md` + adversarial test suite.
- **Architecture:** Offline JWS, schema, expiry, and revocation verification.
- **Implementation:** `protocol/{verifier.mjs,jws.test.mjs,verifier.test.mjs,draft-record.test.mjs}`.
- **Files & commits:** `protocol/*` (`7e5aeb78f`).
- **Tests & CI:** **`34/34` Vitest PASS** (`jws` 11, `verifier` 22, `draft-record` 1).
- **Outcome:** Reproducible offline verification under Apache-2.0.
- **Reproduction:** `npx vitest run protocol/verifier.test.mjs protocol/jws.test.mjs protocol/draft-record.test.mjs`.
- **Limitations:** Test runner is Vitest, not `node --test`.
- **Independent verification:** `false` (local self-test).
- **Commercial relevance:** Core anchor for free adoption & MCP/A2A trust.
- **Learning objectives:** Distinguish Apache-2.0 `protocol/` from PolyForm root repo.

## Case 6 — PR `#3037` (`7e5aeb78f`) & PR `#3038` (`77a5a24ce`): Gift Concierge Verifier & Demo
- **Original problem:** Commerce agents must not approve or certify their own purchases.
- **Why it matters:** Prevents unauthorized spending and prompt-injection checkout abuse.
- **Historical context:** Consumer flagship demonstrating AuthiChain × AgentZ at `$0`.
- **Design decision:** Pure-stdlib verifier with zero `agentz` imports (AST-checked); `live_checkout_enabled: false`.
- **Architecture:** Producer (`agentz/core/gift_concierge.py`) ↔ Verifier (`scripts/verification/gift_concierge_verifier.py`).
- **Implementation:** Merged PR `#3037`; open PR `#3038` 6-stage sandbox demo.
- **Files & commits:** `scripts/verification/gift_concierge_{verifier,demo}.py`; `7e5aeb78f`, `77a5a24ce`.
- **Tests & CI:** `26/26` pytest PASS on `main` (`29/29` on PR `#3038`).
- **Outcome:** All material mutations fail closed.
- **Reproduction:** Lab 5 command.
- **Limitations:** Ephemeral HMAC key; live checkout disabled.
- **Independent verification:** `false`.
- **Commercial relevance:** Tangible `$250` Sim.ai-style evaluation demo.
- **Learning objectives:** Enforce producer/verifier separation via AST tests.

## Case 7 — `scripts/x402-inbound-receipts`: Revenue Honesty & Dedup
- **Original problem:** Naive payment listeners double-count logs or treat transfers as delivery.
- **Why it matters:** Financial accuracy and honest revenue reporting.
- **Historical context:** Base USDC x402 v2 reconciliation.
- **Design decision:** Key on `(tx_hash, log_index)`, exclude own wallets, reject redirects/arbitrary pagination.
- **Architecture:** Fixed read-only Blockscout client + strict parser.
- **Implementation:** `scripts/x402-inbound-receipts.{mjs,test.mjs}`.
- **Files & commits:** `scripts/x402-inbound-receipts.{mjs,test.mjs}` (`7e5aeb78f`).
- **Tests & CI:** **`13/13` `node --test` PASS**.
- **Outcome:** Zero double-counting; transfers never imply fulfillment.
- **Reproduction:** `node --test scripts/x402-inbound-receipts.test.mjs`.
- **Limitations:** Live settled external revenue = **`$0.00`**.
- **Independent verification:** `false`.
- **Commercial relevance:** Auditable M2M commerce accounting.
- **Learning objectives:** Never report synthetic fixtures as revenue.

## Case 8 — PR `#3027`: Workers Free 5-Cron Cap & GHA Billing Lock
- **Original problem:** Workers Free rejected deploy (`code: 10072`); GHA runners hit billing lock (`51077917974`).
- **Why it matters:** Strict `$0` discretionary spend rule bars upgrading plans before revenue.
- **Historical context:** Free-tier operational constraints.
- **Design decision:** Move Signal loop to DO `alarm()` (`crons = []`), keep `STALE_TAPE_HOURS = "72"` fail-closed; run CI on CircleCI + AppVeyor.
- **Architecture:** DO alarms + multi-CI fallback.
- **Implementation:** `workers/authichain-signal/wrangler.toml` (PR `#3027`).
- **Files & commits:** `workers/authichain-signal/wrangler.toml` (`7e5aeb78f`).
- **Tests & CI:** Live deploy `7c21ab7b` OK; CircleCI + AppVeyor green on PR `#3037`.
- **Outcome:** Continuous `$0` operation.
- **Reproduction:** Inspect `workers/authichain-signal/wrangler.toml`.
- **Limitations:** GHA-only workflows remain paused until billing lock clears.
- **Independent verification:** `false`.
- **Commercial relevance:** Preserves `$0` burn rate.
- **Learning objectives:** Architect for free-tier ceilings and CI redundancy.
