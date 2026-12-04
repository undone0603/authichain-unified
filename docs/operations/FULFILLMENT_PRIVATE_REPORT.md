# Private fulfillment watchdog report

The manual workflow `.github/workflows/fulfillment-private-report.yml` runs the existing Stripe Checkout / event and Supabase receipt / profile-marker reads. It does not invoke the issue-mutating Ops Pulse workflow.

## Safety boundary

- `workflow_dispatch` only; no schedule and no automatic activation.
- GitHub token is not passed to the script; workflow permissions are `contents: read` only.
- The script performs reads only. It does not create checkout sessions, replay webhooks, grant/revoke entitlements, or modify GitHub issues.
- Per-session identifiers and classifications are retained only in an Actions artifact for three days. Do not publish or attach it to public issues.
- The step summary contains aggregate counts only.

## Evidence boundary

The current data reader checks a live-mode completed Stripe Checkout session, its payment status, a matching Stripe payment event, the correlated successful `stripe_events` receipt, and the profile `last_grant_session_id` marker.

This does **not** establish:
- settlement: Stripe balance-transaction linkage, payout inclusion, or bank reconciliation;
- actual product access: a live authorization decision for the buyer against the relevant product and entitlement.

Accordingly, every per-session report explicitly records `settlement=UNVERIFIED` and `productAccess=UNVERIFIED`. A matching profile marker is reported as an entitlement marker only, not as proof of usable access. Do not count the report as proof of settled revenue or fulfilled customer access.

## Run and inspect

1. Open Actions → **Fulfillment watchdog — private report only** → Run workflow.
2. Confirm the run is on the reviewed PR head after merge authorization; this PR itself is not merged.
3. Inspect the short-retention artifact only in the authorized repository context. Match checkout IDs privately against Stripe's linked PaymentIntent/charge/balance transaction and payout/bank evidence, then independently test the actual product authorization path for each relevant SKU.
4. Record any missing evidence as HOLD. Do not change payments, grants, product state, or customer records as part of this report.

The separate Ops Pulse issue workflow is intentionally not dispatched by this workflow.
