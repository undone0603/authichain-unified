# Battery Passport gap-map follow-up

## Consent record

The optional result form appears only after the browser has rendered the gap map. The assessment itself remains local. Submitting the form requires an unticked checkbox with this exact purpose: the visitor requests the gap summary and authorizes exactly one related follow-up about existing AuthiChain Battery Passport readiness offers.

- Source: `battery-passport-gap-map`
- Purpose marker: `battery_passport_gap_followup_v1`
- Consent version: `BP-GAP-FOLLOWUP-v1`
- Consent text: the visible checkbox copy in `workers/authichain-com/src/battery-passport-page.ts`
- Timestamp: `lead_captures.created_at`, assigned by the existing capture endpoint
- Payload: work email plus category, status counts, gap identifiers and consent version only
- Explicit exclusions: model name, entered Wh/Ah/V/cycle figures, free-text notes, and all data before form submission

The version marker is immutable for this wording. If the wording or purpose changes, introduce a new version and marker; do not silently reinterpret existing rows.

## Fixed follow-up

`src/lib/battery-passport-gap-followup.ts` contains:
- strict parsing of the versioned minimal summary;
- a deterministic one-email template using canonical `plans.ts` values;
- a 4-hour minimum delay and 14-day maximum age;
- oldest-first, one-per-normalized-address selection;
- explicit source/purpose checks and caller-supplied suppression/already-sent exclusion.

The template presents the $299 self-serve workspace separately from the $950 one-model written readiness report and $350 additional-model price. It does not claim certification, conformity assessment, legal advice, or official passport issuance.

## Operational status — HOLD

This feature branch does not deploy the form. The email builder and eligibility selector are implemented, but the battery-specific sender/guarded-send orchestration, suppression-history query, checkout exclusion query, and manual dry-run operator workflow are **not yet wired**. No email has been sent and no live send path is authorized by this change.

Before any follow-up can run, complete that integration by reusing `guardedSend`, `priorContact`, sender preflight, and existing send-history/automation logging. Fail closed if consent, suppression, checkout, or send-history data cannot be read. The first operational mode must be a manual dry run; no schedule or new infrastructure.

No merge, deployment, production copy change, real email, or Stripe modification is authorized by this PR.