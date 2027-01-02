# AuthiChain Unified
[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/undone0603/authichain-unified)
[Listed on Stepthrough AI Tools Directory](https://learn.ynteractive.com/content/ai-tools/ai-agents#tool-authichain)

**AUTHentic I CHannel on AI Network — the canonical implementation of AuthiChain's physical-world trust layer.**

AuthiChain turns a physical product or asset into a verifiable digital identity: a standards-aware identifier resolves to a signed claim, policy and provenance data are evaluated, and an independent verifier returns an auditable result.

This repository is the canonical build/deploy surface for:

- **AuthiChain** — verification, attestations, product identity, API and billing
- **QRON** — beautiful, programmable verification experiences and QR studio
- **GovChain** — government/contractor trust workflows and seals
- **StrainChain** — provenance and product verification for regulated physical goods
- **AgentZ / MCP** — agentic orchestration and machine-facing access to the same trust primitives

> **Core thesis:** one verification protocol, many commercial surfaces. The vertical products should not fork the trust model.

## Primary commercial offer

**AuthiChain Agent Trust & Verification — $250 Fixed-Price MCP/A2A Verification Pilot**

- **Checkout:** [Buy the $250 Pilot on Stripe](https://buy.stripe.com/28E8wP3R71gWaCubDC1NE0m) (`48-hour` manual delivery window; buyer-facing scope at `/pilot`).
- **Scope:** Fixed-scope review and verification report for one MCP or A2A agent integration (endpoint discovery, card/manifest checks, and honest trust/disclosure posture).
- **Commercial licensing:** Organizations with **100 or more people** or prior-tax-year revenue at or above the inflation-adjusted PolyForm threshold (US$1M in 2019 dollars, approximately **~$1.26M–$1.29M**) require a commercial license. Contact `zachary@authichain.com` (see [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md)).
- **Secondary verticals:**
  - **EU Battery DPP** — `$299` / `$950` scoped packages
  - **QRON** (`qron.space`) — artistic, scannable QR verification studio
  - **StrainChain** (`strainchain.io`) — COA-backed genetics passports (METRC/BioTrack integration on roadmap, not live)
  - **GovChain** (`govchain.us`) — federal procurement and opportunity workflows

**Entity & honesty disclosures:** Operated by **Zachary Kietzman** (sole proprietor, DBA AuthiChain — *not* AuthiChain, Inc.). Canonical SAM.gov identifiers: UEI `R34XKWRJY9A5`, CAGE `1PUJ6` (EIN provided privately on procurement/W-9 forms). Live post-quantum signing remains `quantum_safe: false` until a live ML-DSA-87 key is deployed and verified; unsigned responses explicitly disclose `signature: null`. No SOC 2, ISO 27001, FIPS 140-2/140-3, FedRAMP, DHS SVIP, or live METRC certifications/integrations are claimed.

## Architecture at a glance

```text
                    PHYSICAL WORLD
                          │
                 product / asset / unit
                          │
                          ▼
                 GS1 Digital Link
              GTIN + serial / lot / qualifiers
                          │
                          ▼
                  ┌───────────────┐
                  │   RESOLUTION  │
                  │ identifier →  │
                  │ representation│
                  └───────┬───────┘
                          │
                          ▼
              ┌──────────────────────┐
              │ AUTHICHAIN VERIFY    │
              │ signed claims        │
              │ issuer / JWKS         │
              │ status / revocation   │
              │ provenance / policy   │
              │ scan-risk signals     │
              └──────────┬──────────┘
                         │
              ┌──────────┼──────────┐
              ▼          ▼          ▼
           Humans      Agents     Enterprise
           /verify     MCP/API    integrations
              │          │          │
              └──────────┼──────────┘
                         ▼
              QRON · GovChain · StrainChain
                         │
                         ▼
                billing / onboarding /
                audit / operational data
```

### Trust boundary

**Resolution is not verification.** A resolver answers *what identifier/resource is being addressed*. AuthiChain verification evaluates *whether a signed claim is valid, current, attributable and consistent with the evidence available to the verifier*.

A positive status is therefore scoped to the evidence and policy being evaluated. For example, a registered product identifier does not by itself prove manufacturing quality, and a missing identifier is not by itself proof of counterfeiting.

## Repository map

| Layer | Location | Responsibility |
|---|---|---|
| Web / customer surfaces | `client/`, `workers/` | QRON and vertical user experiences at the public domains |
| Verification protocol | `protocol/` | Open-source protocol/reference implementation |
| Agentic operations | `agentz/` | Workflow orchestration, pilots, operational automation |
| Machine interface | `mcp/` | MCP access to AuthiChain capabilities |
| Edge/API | `workers/*` | Cloudflare Workers, routing, verification and integrations |
| Persistence | Supabase/Postgres + D1 | Operational state, attestations, events and application data |
| Architecture docs | `docs/ESTATE.md`, `docs/NETWORK.md` | System inventory and deployment topology |

## Public surfaces

- **authichain.com** — protocol, verification, certificates, API and billing
- **qron.space** — QRON creation and programmable experiences
- **govchain.us** — government/contractor trust workflows
- **strainchain.io** — provenance and product verification workflows

The domains are commercial and presentation surfaces over the same underlying trust architecture. The canonical customer paths are `/onboard`, `/dapp`, and `/verify`.

## Face Preservation Guard

The browser-local [Face Preservation Guard](/face-preservation/index.html) compares facial geometry between an original and processed image. It uses an on-device MediaPipe detector/landmarker and the reusable `@authichain/face-preservation` package to flag changes to eye spacing and shape, nose proportions, mouth placement, face aspect ratio and chin placement. It refuses ambiguous multi-face comparisons.

Images are decoded and analyzed in the user's browser; the tool does not upload or retain the selected image files. The vision runtime and model are fetched from their published CDNs. A pass is only a geometry-threshold result, not proof of identity, authenticity, consent or image quality. The guard does not reconstruct or automatically alter facial pixels.

## Standards and verification flow

1. **Identify** — a physical unit is represented with a stable identifier; where applicable, use GS1 Digital Link syntax such as `/01/{gtin}/21/{serial}`.
2. **Resolve** — the identifier resolves to the appropriate representation or linkset.
3. **Attest** — an issuer signs claims about the identified object.
4. **Verify** — the verifier checks signatures, issuer keys, status/revocation and applicable policy.
5. **Interpret** — the system reports the evidence-backed state and any risk signals without conflating registration with physical inspection.
6. **Act** — humans, agents or enterprise systems consume the result through web, API or MCP interfaces.

## Deployment model

**Cloudflare-first.** The production edge is Cloudflare Workers and the repository's worker deployment configuration. Legacy framework code may remain in the repository where it supports compatibility or migration, but it is not the architectural center of gravity.

- Edge/runtime: Cloudflare Workers + Wrangler
- Web: Vite + React
- Data: Supabase/Postgres and Cloudflare D1
- ORM: Drizzle
- Package manager: pnpm
- Agent runtime: Python / AgentZ
- Protocol/API components: TypeScript, Hono and standard cryptographic libraries

See `docs/NETWORK.md` for deployment topology and `docs/ESTATE.md` for the system inventory.

## Getting started

```bash
cp .env.example .env
pnpm install
pnpm dev
```

### GitHub Codespaces

A condensed Codespaces config lives in `.devcontainer/`. Default scope is `core` (frozen pnpm install, no browser binaries, no husky). Technique and expand rules: [`.devcontainer/CONDENSING.md`](.devcontainer/CONDENSING.md).

For database-backed scripts, **never put credentials in source code**. Set `DATABASE_URL` in the local environment or the deployment secret store.

Example:

```bash
export DATABASE_URL='postgresql://USER:PASSWORD@HOST:5432/DATABASE?sslmode=require'
```

## AgentZ

```bash
python -m agentz.cli list
python -m agentz.cli run authichain_pilot_deploy --mode dry-run
```

## Pilot readiness

The canonical readiness path is:

`install → typecheck → lint → tests → production build → deploy smoke test → real product scan`

See:

- `docs/operations/PILOT-READY-BASELINE.md`
- `docs/attestation/v0.1.md`
- `docs/ESTATE.md`
- `docs/NETWORK.md`

## Security

### Deploy invariant

A push to `main`, including a docs-only commit, runs `deploy-cloudflare.yml` and `deploy-edge-worker.yml`. Do not add `paths` or `paths-ignore`.

Secret scan (gitleaks 8.28.0, `--no-git`) runs first and must fail closed. Deploy permissions stay `contents: read`. No token values in Git.

A green Wrangler deploy means that commit's bundle was published. It is not a SOC 2, FedRAMP, FDA, government, or cannabis COA certificate. A verifier pass is the checks this checkout ran.

`authichain-consensus-engine` is an identity collision. Confirm it in Cloudflare before any retirement. This file does not retire it.

Security is part of the protocol presentation, not an afterthought.

- **No credentials in Git.** Runtime secrets belong in environment/deployment secret stores.
- **No live secrets in examples.** Use placeholders such as `sk_live_…`, `whsec_…`, or `postgresql://USER:PASSWORD@HOST/DB`.
- **Rotate exposed credentials immediately.** Removing a secret from the current tree does not invalidate a credential that may already exist in Git history, caches or logs.
- **Verify before release.** Run secret scanning before merging and keep the existing security checks enabled.
- **Least privilege.** Prefer narrowly scoped credentials and service bindings over broad account tokens.

If a credential has ever been committed, treat it as compromised until the provider confirms rotation/revocation.

## Project principle

AuthiChain is not fundamentally a blockchain UI. The durable product is the **verification layer**: standardized identity → resolution → signed attestation → independent verification → evidence-backed decision.

Blockchain anchoring, NFTs, QR art, AI agents and vertical applications can extend that layer; they should not redefine its trust boundary.

## License

AuthiChain Unified is **source-available** under your choice of the [PolyForm Small Business License 1.0.0](LICENSE) or the [PolyForm Noncommercial License 1.0.0](LICENSE-NONCOMMERCIAL) (SPDX `PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0`). It is not OSI open source. This summary is not legal advice; the license files are binding.

- **Free for any noncommercial use, at any size:** personal, research and hobby use, and use by charities, schools and universities, public research, health and safety organizations, and government institutions, however large (PolyForm Noncommercial).
- **Free for small businesses, including commercial use:** organizations with fewer than 100 people **and** under US$1M revenue in the prior tax year (the revenue threshold is in 2019 dollars, inflation-adjusted as the license text specifies) (PolyForm Small Business).
- **Larger commercial users** need a commercial license: email zachary@authichain.com. See [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md).
- **Credit is always required:** every copy and derivative must keep the license terms (or their URL) and the Required Notice line in [NOTICE](NOTICE):

  `Required Notice: Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com`

The verification protocol in `protocol/` stays Apache-2.0 (`protocol/LICENSE`), and third-party or vendored code keeps its own license.
