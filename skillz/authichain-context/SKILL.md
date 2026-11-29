---
name: authichain-context
description: >-
  Use at the start of any AuthiChain, StrainChain, QRON, GovChain or AgentZ task
  in authichain-unified: where the truth lives, what is sold, what is switched
  off, and which older documents are out of date.
---

# AuthiChain context

Snapshot of `main` at `1ca6db1` (2026-11-27), written 2026-11-29. Every figure
here was copied from a file in this repository and can go stale. Re-read the
source before quoting it.

## Where the truth lives

| Question | Source |
| --- | --- |
| What runs alone, what waits for the owner | `docs/OPERATING_CHARTER.md`, `.github/autonomy.json` |
| Anything that charges a person | `src/lib/plans.ts` |
| Agent payments, wallets, chains, `$QRON` | `docs/strategy/WEB3_IDENTITY.md`, `src/lib/x402.ts` |
| Genetics passports | `docs/strategy/strainchain-genetics-passport.md` |
| Domains and runtime | `docs/ESTATE.md` |
| Production status of public surfaces | `docs/LAUNCH_MATRIX.md` |
| Revenue and release reads | `docs/AUTONOMOUS_ECONOMY_STATUS.md` |

## Catalogue

| Plan id | Name | Price (USD) | In `PUBLIC_PLAN_IDS` |
| --- | --- | --- | --- |
| `free` | Free | $0 | yes |
| `starter` | Starter Pack | $29 | yes |
| `qron_launch` | QRON Launch | $19 /mo | yes |
| `qron_launch_annual` | QRON Launch Annual | $190 /yr | yes |
| `creator` | Creator Pack | $99 | yes |
| `theater_1` | Theater 1: AgTech | $499 /month | no |
| `theater_3` | Theater 3: Elite | $1,499 /month | no |
| `dpp_readiness` | EU DPP Workspace | $299 | yes |
| `strainchain_passport` | Passport — Per Cultivar | $49 | yes |
| `strainchain_farm` | Farm Plan | $149 /month | no |
| `musa_claim_file` | Made in USA Claim File | $299 per SKU | yes |
| `musa_audit_bundle` | Made in USA Claim File — Audit Bundle | $2,500 per engagement | yes |
| `battery_gap_report` | EU Battery Passport written gap report | $950 first model | no |
| `battery_gap_report_extra` | EU Battery Passport gap report — extra model | $350 per extra model | no |
| `gov_provenance_pilot` | Federal provenance pilot (60 days) | $7,500 fixed | no |

## Rules to keep

- Money truth is Stripe livemode. CRM rows, seeded lead statuses, HTTP 402
  quotes and green probes are not revenue.
- Keep the rails separate: Stripe (people), x402 USDC on Base (agents), L402
  Lightning (built, off as of 2026-11-26). `$QRON` is not a payment rail.
- Recompute THCV/THC totals from the raw panel. Never display a stored total.
- Never claim a customer, partner, certification or result that cannot be verified.
- Outreach goes to verified or published addresses only, one prospect per send.
  Follow `verified-inbox`, then `manual-outreach-playbook`.

## Switches in `.github/autonomy.json` at this snapshot

- `cold_outreach.enabled`: false
- `merge_autopilot.enabled`: false
- `launch_mode.enabled`: false (window ended 2026-10-31)
- `operator_hold` keeps a list of workflows disabled, including several deploys.
  Read it before assuming a merge will ship.

## Dated status

- 2026-11-11, Stripe livemode read: independent customer revenue $0. The one
  succeeded charge was from a founder address.
- 2026-11-11: deploys and checks were queued behind a single self-hosted runner.
  Current runner state was not checked for this snapshot.
- 2026-11-23, `agentz/knowledge/capability-assessment-2026-11-23.md`: AgentZ can
  produce sandbox deliverables. Accepting terms and collecting money stay with
  the owner.

## Known drift

- `.claude/skills/manual-outreach-playbook/SKILL.md` step 4 points pricing at
  `shared/pricing.ts`. `CLAUDE.md` says `src/lib/plans.ts` is authoritative.
- `docs/misc/CLAUDE.md` counts 19 worker projects. `workers/` holds 53
  directories, 50 with a wrangler config. A directory is not proof of a deployment.
- `docs/OPERATING_CHARTER.md` describes the merge autopilot as the owner's
  decision, while its switch is currently false. The switch wins.
