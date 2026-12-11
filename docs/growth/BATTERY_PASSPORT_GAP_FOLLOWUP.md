# Battery Passport gap-map follow-up

## Consent record

The optional result form appears only after the browser has rendered the gap map. The assessment itself remains local. Submitting the form requires an unticked checkbox with this exact purpose: the visitor requests the gap summary and authorizes exactly one email containing the requested gap summary, one practical next step and information about existing AuthiChain Battery Passport readiness offers.

- Source: `battery-passport-gap-map`
- Purpose marker: `battery_passport_gap_followup_v2`
- Consent version: `BP-GAP-FOLLOWUP-v2`
- Consent text: the visible checkbox copy in `workers/authichain-com/src/battery-passport-page.ts`
- Timestamp: `lead_captures.created_at`, assigned by the existing capture endpoint
- Payload: work email plus category, status counts, gap identifiers and consent version only
- Explicit exclusions: model name, entered Wh/Ah/V/cycle figures, free-text notes, and all data before form submission

The capture endpoint requires explicit `consent=yes`, the matching `consent_version=BP-GAP-FOLLOWUP-v2`, and the same version inside the submitted structured summary. It stores this source without Apollo enrichment, HubSpot sync, Make or n8n fan-out; this opt-in does not grant those separate processing purposes. Unlike generic captures, this source does not fall back to a base row if the summary column is unavailable: it returns an error rather than claim the requested email was saved without its summary. The version marker is immutable for this wording. If the wording or purpose changes, introduce a new version and marker; do not silently reinterpret existing rows.

## Fixed follow-up and eligibility

`src/lib/battery-passport-gap-followup.ts` contains strict summary parsing, a deterministic one-email template, a 4-hour minimum delay, 14-day maximum age, oldest-first selection and one row per normalized address. The template uses canonical plan prices: $299 self-serve workspace, $950 one-model written readiness report and $350 per additional model. It disclaims certification, conformity assessment, legal advice and official passport issuance.

## Sender integration

`scripts/battery-passport-gap-followup.ts` reuses the existing `guardedSend`, `checkSender`, `priorContact`, `recordContact`, and automation log pattern.

Before selecting recipients it must successfully read:
1. Consent rows from `lead_captures`.
2. Paid battery-report buyer emails from `activity_log.details` where `action = battery_gap_report_paid`.
3. Battery-report Checkout Sessions created during the 15-day opt-in window directly from Stripe (open, complete and expired sessions, matching exact canonical plan metadata or exact price IDs).

Any read failure aborts the entire run before any email. The checkout lookup is read-only and never creates a session. Cross-script suppression and already-contacted checks run for each selected address; the guarded sender enforces provenance, MX, postal address, recordable opt-out and claims.

## Manual operation — dry-run only until separately approved

Workflow: `.github/workflows/battery-passport-gap-followup.yml`.

- Manual dispatch only; no schedule.
- Dry-run is the default and runs every guard before stopping before the network.
- Live requires all three: `DRY_RUN=false`, existing `OWNER_LIVE_SEND=true`, and a separate `BATTERY_GAP_FOLLOWUP_LIVE_SEND=true` repository variable. The dedicated variable must remain unset/false until explicit owner approval.
- Live cap defaults to one and is hard-limited to three.
- Do not dispatch this workflow live under the current production-send HOLD. No email has been sent by this implementation.
- If a provider accepts a send but the automation audit insert fails, the existing guardrail send event still prevents a repeat; the run reports the audit failure for manual reconciliation.

No scheduled job, paid infrastructure, public production change, merge or deployment is part of this feature. A dry-run result is not independent customer acceptance or revenue.
