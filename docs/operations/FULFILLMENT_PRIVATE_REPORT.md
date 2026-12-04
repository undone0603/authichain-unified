# Private fulfillment watchdog report

The manual workflow `.github/workflows/fulfillment-private-report.yml` runs existing Stripe Checkout/event and Supabase receipt/profile-marker reads. It does not invoke the issue-mutating Ops Pulse workflow.

## Safety boundary

- `workflow_dispatch` only; no schedule and no automatic activation.
- GitHub token is not passed to the script; workflow permissions are `contents: read` only.
- The script performs reads only. It does not create checkout sessions, replay webhooks, grant/revoke entitlements, or modify GitHub issues.
- Per-session identifiers and classifications are encrypted with AES-256-GCM using key material derived from the existing Stripe read secret. Only ciphertext is uploaded as a three-day Actions artifact. The step summary contains aggregate counts only.
- To inspect locally, download the artifact from the authorized Actions run and run `STRIPE_READ_KEY=<protected read key> node scripts/autonomy/decrypt-fulfillment-report.mjs <artifact.json> <private-output.json>`. The helper writes the plaintext file with mode 0600. Never paste the key into logs, chat, or the repository.

## Evidence boundary

The current data reader checks a live-mode completed Stripe Checkout session, its payment status, a matching Stripe payment event, the correlated successful `stripe_events` receipt, and the profile `last_grant_session_id` marker.

This does **not** establish:
- settlement: Stripe balance-transaction linkage, payout inclusion, or bank reconciliation;
- actual product access: a live authorization decision for the buyer against the relevant product and entitlement.

Accordingly, every per-session report explicitly records `settlement=UNVERIFIED` and `productAccess=UNVERIFIED`. A matching profile marker is reported as an entitlement marker only, not proof of usable access. Do not count the report as proof of settled revenue or fulfilled customer access.

## Run and inspect

1. Open Actions → **Fulfillment watchdog — private report only** → Run workflow.
2. Confirm the run is on the reviewed PR head after merge authorization; this PR itself is not merged.
3. Download the encrypted artifact only in the authorized repository context. Decrypt it locally with the same protected Stripe read key; never publish plaintext or attach it to public issues.
4. Match checkout IDs privately against Stripe's linked PaymentIntent/charge/balance transaction and payout/bank evidence, then independently test the actual product authorization path for each relevant SKU.
5. Record missing evidence as HOLD. Do not change payments, grants, product state, or customer records as part of this report.

The separate Ops Pulse issue workflow is intentionally not dispatched by this workflow.
