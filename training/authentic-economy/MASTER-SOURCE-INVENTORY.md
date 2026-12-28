# Master Source Inventory — AuthiChain Unified Ecosystem

> **Snapshot:** 2026-12-28 UTC | **Canonical Repo:** `undone0603/authichain-unified` @ `7e5aeb78f5852eab44aa4b79d24b63e6b04cde7e`
> **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

---

## 1. GitHub Repositories Actually Inspected

| Repo | Visibility / State | License | Updated | Inspection Scope & Reuse Rule |
|---|---|---|---|---|
| `undone0603/authichain-unified` | PUBLIC, active | `PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0` (`protocol/` is `Apache-2.0`) | 2026-11-12 (HEAD `7e5aeb78f` 2026-12-28) | Primary canonical source; full tree, tests, docs, CI verified |
| `undone0603/authichain-verify` | PUBLIC, active (`main`) | `Apache-2.0` | 2026-12-04 | Metadata verified via `gh repo view`: *"Offline verifier for AuthiChain signed records and seals (JavaScript)"*. Eligible w/ Apache notice (npm OIDC token expired) |
| `undone0603/authichain-protocol` | **PRIVATE, ARCHIVED** | *None declared* | 2026-09-16 | **QUARANTINED** — metadata only (superseded per `docs/ESTATE.md`; zero code extracted) |
| `undone0603/authichain-spec` | PUBLIC | `Apache-2.0` | 2026-10-05 | Metadata verified; eligible w/ Apache notice |
| `undone0603/authichain-agent-validator` | PUBLIC | `MIT` | 2026-12-26 | Metadata verified; eligible w/ MIT notice |
| `undone0603/authichain-mcp-server` | PUBLIC | `MIT` | 2026-10-11 | Metadata verified; eligible w/ MIT notice |
| `undone0603/authichain-grok-plugin` | PUBLIC | `Apache-2.0` | 2026-10-23 | Metadata verified; eligible w/ Apache notice |
| `undone0603/sic-escrow` | PUBLIC | `MIT` | 2026-12-12 | Metadata verified; eligible w/ MIT notice |
| `undone0603/pi-authichain` | PUBLIC | *None declared* | 2026-12-26 | **HOLD** — add explicit license before redistribution |
| `undone0603/raen-mcp` | PUBLIC | *None declared* | 2026-12-12 | **HOLD** — add explicit license before redistribution |
| `undone0603/gold-402` | PUBLIC | `Other` | 2026-11-09 | **HOLD** — inspect license file before reuse |
| `undone0603/agentz-dex-terminal` | **PRIVATE** | *None* | 2026-11-23 | **QUARANTINED** — metadata only (source of vendored `signal/src/`) |
| `undone0603/storepilot` | **PRIVATE** | *None* | 2026-11-12 | **QUARANTINED** — metadata only |
| `undone0603/authichain-ai-business-manager` | **PRIVATE** | *None* | 2026-10-29 | **QUARANTINED** — metadata only (outreach backend per `docs/ESTATE.md`) |
| `undone0603/collective-cloud` | **PRIVATE** | *None* | 2026-10-03 | **QUARANTINED** — metadata only |

*Ownership note:* Other repos with AuthiChain branding are **not** assumed owned by the same party unless verified directly via `gh repo view`.

## 2. Live Apex Domains Verified (HTTP `200`, 2026-12-28 UTC)

| Domain | Observed HTTP | Role (per `docs/ESTATE.md` & live Workers) |
|---|---|---|
| `https://authichain.com` | **`200`** | Protocol, verify, certs, MCP (`v1.5.0`), A2A card, `/trust`, JWKS, revocation list |
| `https://qron.space` | **`200`** | Living QR generation (`workers/qron-space`) |
| `https://govchain.us` | **`200`** | Federal contract intelligence & seals (`workers/govchain-us`) |
| `https://strainchain.io` | **`200`** | Regulated product provenance (`workers/strainchain-io`) |

## 3. Canonical Repository Subsystems Inspected

- `protocol/` (`Apache-2.0`): `SPEC.md`, `verifier.mjs`, `jws.test.mjs`, `verifier.test.mjs`, `draft-record.test.mjs` (**`34/34` Vitest PASS**).
- `packages/`: `config`, `contracts`, `evidence`, `federation`, `libs`, `policy`, `shared`, `verifier`.
- `client/`: `app`, `public`, `src`, `index.html`, `README.md`, `vitest.config.ts`.
- `mcp/`: `manifest.json` (`v1.0.0`, stdio operator bundle w/ `verify_product`, `list_qrons`), `docs/`, `examples/`, `src/`.
- `workers/`: `authichain-com`, `authichain-signal`, `gs1-resolver`, `qron-space`, `govchain-us`, `strainchain-io`, `authichain-qron-provenance` (`SCAFFOLDED — not deployed`), `_shared/` (`estate-*.ts`), `spam-to-a2a-board`.
- `agentz/`: 25 subdirectories incl. `core/{health,pulse,gift_concierge,qron_tokenomics,gov,strain,credentials,governor,grants_pipeline}.py`, `api/`, `cloudflare-mcp/`, `tests/`.
- `scripts/verification/`: `gift_concierge_verifier.py` (`PR #3037`, merged), `test_gift_concierge_verifier.py` (`7/7 PASS`), plus open PR `#3038` `gift_concierge_demo.py`.
- `scripts/`: `x402-inbound-receipts.{mjs,test.mjs}` (`13/13 PASS`), `guard-vercel-deploy.mjs`.
- `docs/`: `ESTATE.md`, `NETWORK.md`, `attestation/`, `operations/`, `agentz/`, `protocols/`, `strategy/`, `sales/`, `commercial/agentz-gift-concierge-sim-pilot.md`, `evidence/`, `security/A2A_AGENT_CARD_CRYPTO_AGILITY.md`.
- Legal & CI: `LICENSE`, `LICENSE-NONCOMMERCIAL`, `COMMERCIAL-LICENSE.md`, `NOTICE`, `.circleci/config.yml`, `appveyor.yml`, `.gitlab-ci.yml`, `vercel.toml`, `server.json`.

## 4. Inaccessible Connected Workspaces (Explicit Disclosure)

| Workspace | Status in Local CLI Session | What Was Inspected |
|---|---|---|
| **Notion** | `INACCESSIBLE_IN_LOCAL_SESSION` | None |
| **Airtable** | `INACCESSIBLE_IN_LOCAL_SESSION` | None |
| **ClickUp** | `INACCESSIBLE_IN_LOCAL_SESSION` | None |
| **HubSpot** | `INACCESSIBLE_IN_LOCAL_SESSION` | Git-tracked `agentz/core/hubspot.py` & `scripts/hubspot-portal-health.ts` paths only; zero CRM data |
| **GitLab** | `INACCESSIBLE_IN_LOCAL_SESSION` | Git-tracked `.gitlab-ci.yml` existence only; no live pipelines |
| **Vercel** | `INACCESSIBLE_IN_LOCAL_SESSION` | Git-tracked `vercel.toml` & `docs/NETWORK.md` historical notes only |
| **Supabase** | Indirect (health endpoints only) | Source files only; zero raw customer DB rows |
| **Cloudflare** | Partial (live HTTP + Wrangler deploys) | `authichain-com` `6f8dc4b0`, `authichain-signal` `7c21ab7b`, `board.authichain.com` `4b1042d0` |
| **CircleCI / AppVeyor** | Indirect (`gh pr view` check rollups) | PR status checks; full archived logs not mirrored |
