# AuthiChain Unified — Docs Index

_Navigable map of the documentation estate. The repo is `undone0603/authichain-unified`._

## Start here

- [README.md](../README.md) — repo overview: QRON Platform + AuthiChain Unified Core
- [CLAUDE.md](../CLAUDE.md) — AI context, essential commands, architecture summary
- [GEMINI.md](../GEMINI.md) — AgentZ autonomous launch conventions
- [AGENTS.md](../AGENTS.md) — Next.js agent rules
- [ENCYCLOPEDIA.md](ENCYCLOPEDIA.md) — AuthiChain + AgentZ canonical glossary (A–Z terms, money surface, guardrails)
- [project/START_HERE.md](project/START_HERE.md) — conversion funnel tracking quickstart
- [project/todo.md](project/todo.md) — platform TODO / progress tracker
- [project/SAM_PREP.md](project/SAM_PREP.md) — live SAM.gov record; contracts/SAM = ZACHARY KIETZMAN, IRS = AuthiChain, Inc.

## Integrations

- [integrations/hubspot.md](integrations/hubspot.md) — Grok-connected HubSpot portal (Authichain `245112265`, NA2)
- [integrations/openclaw-setup.md](integrations/openclaw-setup.md)

## Architecture & design

- [SYSTEM-MAP.md](SYSTEM-MAP.md) — canonical repo, app/AgentZ boundaries, trust/QRON, and ledger evidence
- [NETWORK.md](NETWORK.md) — live deploy map (Vercel projects, CF workers, DB)
- [CAPABILITIES.md](CAPABILITIES.md) — full capability catalog (tRPC routers, API routes, workers, schedulers, AgentZ)
- [DEPLOY-RUNBOOK.md](DEPLOY-RUNBOOK.md) — one-command deploy paths + per-worker secrets
- [architecture/ADR-001-deploy-target-and-auth.md](architecture/ADR-001-deploy-target-and-auth.md)
- [architecture/decoupling.md](architecture/decoupling.md)
- [architecture/platform-robustness.md](architecture/platform-robustness.md)
- [architecture/config-standardization.md](architecture/config-standardization.md)
- [architecture/threat-model.md](architecture/threat-model.md)

## Operations

- [LAUNCH_MATRIX.md](LAUNCH_MATRIX.md) — production status of public surfaces, checked 2026-10-13
- [FOUNDER_INDEPENDENCE.md](FOUNDER_INDEPENDENCE.md) — continuity ledger and the remaining founder-exit blockers
- [AUTONOMOUS_ACTION_LEDGER.md](AUTONOMOUS_ACTION_LEDGER.md) — action identity, leases, and evidence classes
- [RECOVERY_AND_RECONCILIATION.md](RECOVERY_AND_RECONCILIATION.md) — interrupted-action recovery without a second side effect
- [FOUNDER_EXIT_DRILL.md](FOUNDER_EXIT_DRILL.md) — isolated drill and `docs/evidence/founder-exit-drill.json`
- [FUNNEL_HEALTH.md](FUNNEL_HEALTH.md) — landing through activation, with payment and provisioning blocked
- [operations/CLOUDFLARE_FIRST_BASELINE.md](operations/CLOUDFLARE_FIRST_BASELINE.md) — main-only integration, Cloudflare deploy authority, smoke + repair loop
- [architecture/THIN_COMMERCIAL_SURFACES.md](architecture/THIN_COMMERCIAL_SURFACES.md) — brand sites stay thin; verify is shared
- [operations/LAUNCH-READINESS-2026-06-23.md](operations/LAUNCH-READINESS-2026-06-23.md) — launch readiness checklist
- [operations/PILOT-READY-BASELINE.md](operations/PILOT-READY-BASELINE.md) — engineering acceptance gate for the first real-product pilot
- [operations/launch-staging.md](operations/launch-staging.md)
- [operations/INTEGRATION_CHECKLIST.md](operations/INTEGRATION_CHECKLIST.md) — lead-scoring deploy checklist
- [operations/stripe-webhook-signing-secret.md](operations/stripe-webhook-signing-secret.md)
- [operations/stripe-webhook-setup.md](operations/stripe-webhook-setup.md)
- [operations/stripe-webhook-checklist.md](operations/stripe-webhook-checklist.md)
- [operations/SERVICE_ORDER_AMOUNT_MISMATCH_RUNBOOK.md](operations/SERVICE_ORDER_AMOUNT_MISMATCH_RUNBOOK.md) — read-only query for `paid_service_order_amount_mismatch` holds
- [operations/SBA_Disaster_Loan_Template.md](operations/SBA_Disaster_Loan_Template.md)
- [operations/autonomy-v7-gemini-spark-prompt.md](operations/autonomy-v7-gemini-spark-prompt.md) — Autonomy v7 setup prompt for Gemini Spark (Phase 0 = read-only audit)
- [operations/remote-control.md](operations/remote-control.md) — steer a local Claude Code session from phone/browser (manual lane, not a loop)

## Marketing, growth & outreach

- [marketing/FUNNEL_QUICKSTART.md](marketing/FUNNEL_QUICKSTART.md) — 5-min funnel setup
- [marketing/funnel-tracking.md](marketing/funnel-tracking.md) — complete funnel reference
- [marketing/funnel-email-example.md](marketing/funnel-email-example.md)
- [marketing/ab-testing-guide.md](marketing/ab-testing-guide.md)
- [marketing/brand-selling-points.md](marketing/brand-selling-points.md) — RETIRED 2026-10-02
- [marketing/gov-engine-lead-pipeline.md](marketing/gov-engine-lead-pipeline.md)
- [marketing/QUICK_START.md](marketing/QUICK_START.md) — lead scoring quick start
- [marketing/email-proposals-integration.md](marketing/email-proposals-integration.md)
- [marketing/gpt-instructions.md](marketing/gpt-instructions.md)
- [marketing/agentic-economy-strategy.md](marketing/agentic-economy-strategy.md)

## Compliance

- [compliance/EU_DPP_COMPLIANCE_AUDIT.md](compliance/EU_DPP_COMPLIANCE_AUDIT.md)

## Strategy & proposals (`docs/strategy/`)

- [strategy/ROADMAP.md](strategy/ROADMAP.md) — autonomous evolution roadmap
- [strategy/REVENUE_STRATEGY.md](strategy/REVENUE_STRATEGY.md) — pricing, grants, partnerships
- [strategy/AUTHICHAIN_ZERO_BUDGET_BUYER_TRAFFIC_PLAN_2026-09-20.md](strategy/AUTHICHAIN_ZERO_BUDGET_BUYER_TRAFFIC_PLAN_2026-09-20.md) — CashPing Compound: $0 autonomous buyer-traffic plan (no X Ads)
- [strategy/SYSTEM_STATE.md](strategy/SYSTEM_STATE.md) — AgentZ state snapshot
- [strategy/ARCHITECTURE_OVERVIEW.md](strategy/ARCHITECTURE_OVERVIEW.md) — email reply/nurture system
- [strategy/TECHNICAL_COMPETITIVE_SUPERIORITY.md](strategy/TECHNICAL_COMPETITIVE_SUPERIORITY.md)
- [strategy/AUTHENTICITY_INDEX.md](strategy/AUTHENTICITY_INDEX.md)
- [strategy/DELIVERABLES.md](strategy/DELIVERABLES.md) · [strategy/IMPLEMENTATION_MANIFEST.md](strategy/IMPLEMENTATION_MANIFEST.md) · [strategy/LEAD_SCORING_SUMMARY.md](strategy/LEAD_SCORING_SUMMARY.md)
- Grants: [strategy/DHS_SVIP_Grant_Application.md](strategy/DHS_SVIP_Grant_Application.md)
- Partnerships: [strategy/MI_CRA](strategy/MI_CRA_Partnership_Proposal.md) · [strategy/NY_OCM](strategy/NY_OCM_Partnership_Proposal.md) · [strategy/OH_DCC](strategy/OH_DCC_Partnership_Proposal.md)
- More in `docs/strategy/` (DEMO_PROMPTS, DEPLOYMENT_LOG, FUNNEL_TRACKING_SUMMARY, MONUMENTAL_RELEASE, POSTAL_STRATEGY, SERIES_A_BOARDROOM_BRIEFING, SIGNATURE_MANIFEST, SIGNWELL_MIGRATION, STRATEGIC_EXPANSION, STRIPE_WEBHOOK_*, WORKSPACE, notes-progress, research-findings)

## Competitive research

- [project/competitor-research-report.md](project/competitor-research-report.md) — full competitor analysis
- [project/competitor-research-progress.md](project/competitor-research-progress.md) — research tracker

## Knowledge base (`docs/knowledge/`)

- [knowledge/PRICING_TIERS.md](knowledge/PRICING_TIERS.md)
- [knowledge/RELIABILITY_ARCHITECTURE.md](knowledge/RELIABILITY_ARCHITECTURE.md)
- [knowledge/VERIFICATION_GUIDE.md](knowledge/VERIFICATION_GUIDE.md)
- [knowledge/AI_AUTOFLOW_STRATEGY.md](knowledge/AI_AUTOFLOW_STRATEGY.md)
- [knowledge/MARKETING_AUTOMATION.md](knowledge/MARKETING_AUTOMATION.md)
- [knowledge/OPERATIONAL_TIMELINE.md](knowledge/OPERATIONAL_TIMELINE.md)
- [knowledge/QRON_STYLES.md](knowledge/QRON_STYLES.md)
- [knowledge/CANNABIS_FAQ.md](knowledge/CANNABIS_FAQ.md)
- [knowledge/GPT_INSTRUCTIONS.md](knowledge/GPT_INSTRUCTIONS.md) · [knowledge/GPT_OPENAPI_SPEC.yaml](knowledge/GPT_OPENAPI_SPEC.yaml)

## Superpowers (plans & specs)

- [superpowers/plans/worker-inventory.md](superpowers/plans/worker-inventory.md) — generated CF worker inventory (CI-checked)
- [superpowers/plans/worker-status-2026-04-27.md](superpowers/plans/worker-status-2026-04-27.md)
- Plans & specs in `docs/superpowers/plans/` and `docs/superpowers/specs/`

## Reference

- [ENCYCLOPEDIA.md](ENCYCLOPEDIA.md) — AuthiChain + AgentZ canonical glossary
- [openapi.yaml](openapi.yaml) — API spec
- [archive/](archive/) — archived cf-workers bundles & misc session artifacts
- [submissions/](submissions/) — grant submission drafts

## AgentZ (separate tree, not under docs/)

- `agentz/` — Python workflow orchestrator. CLI: `python -m agentz.cli list` / `run <id> --mode dry-run`
- Conventions: [../GEMINI.md](../GEMINI.md) · State: [strategy/SYSTEM_STATE.md](strategy/SYSTEM_STATE.md)

## Governance & routing

- [OPERATING_CHARTER.md](OPERATING_CHARTER.md) – operating charter and governance rules
- [ROUTING.md](ROUTING.md) – routing rules and dispatch conventions
- [UNIFIED_ARCHITECT_AGENT.md](UNIFIED_ARCHITECT_AGENT.md) – unified architect agent specification

## Repository directory map

- `apps/`, `packages/`, `libs/`, `shared/` – monorepo applications, shared packages, and libraries
- `api/`, `server/`, `client/`, `src/` – core API, server, and frontend application code
- `worker/`, `workers/`, `worker-app/` – Cloudflare Workers and background worker apps
- `agentz/`, `mcp/` – AgentZ Python orchestrator and Model Context Protocol servers
- `contracts/`, `protocol/`, `schemas/` – smart contracts, protocol definitions, and JSON/DB schemas
- `supabase/`, `drizzle/` – database migrations, functions, and ORM definitions
- `scripts/`, `ops/`, `automation/` – maintenance scripts, operations, and n8n workflows
- `test/`, `tests/`, `fixtures/` – test suites and fixtures

---

### Notes

- CI-pinned files kept in place: `superpowers/plans/worker-inventory.md` (regenerated by `scripts/gen-worker-inventory.sh`, checked by `.github/workflows/repo-maintenance.yml`) and `superpowers/plans/worker-status-2026-04-27.md` (referenced by worker STATUS files).
- `docs/NETWORK.md`, `docs/CAPABILITIES.md`, `docs/DEPLOY-RUNBOOK.md` remain at docs root (mutually cross-referenced).
- `docs/SECURITY-REMEDIATION-CRITICAL.md` is referenced but not present in the repo — pre-existing dangling link.
