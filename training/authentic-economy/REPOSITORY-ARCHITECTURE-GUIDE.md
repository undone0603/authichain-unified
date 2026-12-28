# Repository Architecture Guide — Actual Structure & Historical Supersession

> **Canonical Source:** `undone0603/authichain-unified` @ `7e5aeb78f`
> **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

---

## 1. Actual Directory Map (Verified On Disk)

| Directory | Purpose | Key Files / Subdirectories |
|---|---|---|
| `protocol/` | Verification protocol spec & offline verifier (`Apache-2.0`) | `SPEC.md`, `verifier.mjs`, `jws.test.mjs`, `verifier.test.mjs`, `draft-record.test.mjs`, `LICENSE` |
| `packages/` | Shared monorepo packages | `config`, `contracts`, `evidence`, `federation`, `libs`, `policy`, `shared`, `verifier` |
| `client/` | Vite/React frontend app | `app`, `public`, `src`, `index.html`, `vitest.config.ts` |
| `mcp/` | Operator stdio MCP bundle (`v1.0.0`, requires `DATABASE_URL`) | `manifest.json` (`verify_product`, `list_qrons`), `docs/`, `examples/`, `src/` |
| `workers/` | Edge runtimes on Cloudflare Workers (`56` dirs) | `authichain-com`, `authichain-signal`, `gs1-resolver`, `qron-space`, `govchain-us`, `strainchain-io`, `spam-to-a2a-board`, `_shared/`, `authichain-qron-provenance` (`SCAFFOLDED`) |
| `agentz/` | Python autonomous operations engine (`25` dirs) | `core/`, `api/`, `cloudflare-mcp/`, `tests/`, `workflows/`, `capabilities/`, `autonomy/` |
| `scripts/` | Tooling, verification, & revenue-safety utilities | `verification/gift_concierge_verifier.py`, `x402-inbound-receipts.{mjs,test.mjs}`, `guard-vercel-deploy.mjs` |
| `docs/` | Canonical maps, ADRs, commercial drafts, historical archives | `ESTATE.md`, `NETWORK.md`, `attestation/`, `operations/`, `agentz/`, `protocols/`, `commercial/`, `evidence/`, `sales/`, `strategy/` |
| `drizzle/` | Authoritative database migration path (Supabase Postgres) | Migrations & `drizzle.config.ts` |
| `.circleci/` & `appveyor.yml` | Active `$0` CI quality-gate backbone | `.circleci/config.yml`, `appveyor.yml` (while GitHub Actions runners are billing-locked) |

## 2. Real Example of Historical Supersession: `docs/NETWORK.md`

Learners must read banners before trusting lower sections of older docs:
- **Canonical authority (top banner of `docs/NETWORK.md`):**
  - **Runtime:** **Cloudflare Workers** (`workers/*`), NOT Vercel.
  - **Deploy guard:** `scripts/guard-vercel-deploy.mjs` fails any workflow that adds a Vercel deploy step.
  - **Data:** Drizzle migrations into **Supabase Postgres** (`D1` is not a second product schema).
- **Superseded section (same file, July 15, 2026 inventory):** Still describes Vercel `qron-platform` as serving all apex domains — kept explicitly marked *historical*.
- **Related lesson (`docs/ESTATE.md`):** Lists `authichain-protocol` and legacy single-brand repos as **archived/superseded (2026-09-16 public-loop freeze)**; never deploy them. Never use `*.vercel.app` in customer CTAs.

## 3. Two-Host MCP Separation

Notice the repository ships **two distinct MCP servers** — learners often confuse them:
1. **Hosted free public MCP (`https://authichain.com/mcp`, `server.json` `v1.5.0`):** Zero database URL, zero key, Streamable HTTP — recommended for external users & verification.
2. **Operator stdio MCP (`mcp/manifest.json`, `v1.0.0`):** Direct read-only Postgres connection (`DATABASE_URL` port `6543`) exposing `verify_product` and `list_qrons`. As `mcp/manifest.json` explicitly warns: *"A row proves the id was registered; it does not inspect a physical product."*
