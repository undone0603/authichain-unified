# Full-chain revenue reconciliation — private report only

The manual workflow at .github/workflows/fulfillment-private-report.yml performs a bounded, read-only reconciliation over the previous 30 days. It is workflow_dispatch-only and main-only. The focused credential-free tests run in the existing CircleCI quality lane via .circleci/quality-check.sh; they do not require Actions secrets.

## Evidence chain

Each eligible live DPP checkout is matched through:

1. **Exact checkout/product:** completed, paid, one-time Checkout Session; exactly one line item; exact current DPP price ID from src/lib/plans.ts (not amount or caller metadata).
2. **Successful payment:** exact PaymentIntent ID, succeeded status and amount received; exact Charge linked to that PaymentIntent, live mode, succeeded/paid, captured amount and currency matching the Checkout Session.
3. **Stripe settlement:** exact balance transaction whose source is the Charge, with matching amount/currency and available status. If Stripe associates a payout, that payout must be paid. This is Stripe balance/payout evidence, not bank-statement reconciliation.
4. **Webhook receipt:** exact Stripe event ID/type/session from Stripe, correlated to public.stripe_events; successful processing status and 2xx HTTP status where recorded.
5. **Entitlement/customer:** exact profiles.last_grant_session_id, DPP plan, and matching customer identity. When Stripe supplies both customer ID and email, both must match.
6. **Product access/delivery:** current profile access predicate (subscription_plan=dpp_readiness, subscription_status=active, exact session grant and remaining generation quota), plus a timestamped dpp_loop:provisioned or dpp_loop:merchant_activated event linked to the same session.

A session is VERIFIED_CUSTOMER_REVENUE only if every gate passes and it is not refunded, disputed, demo, founder/internal, smoke, or test traffic. A paid DPP session with missing downstream evidence after the grace period is PAID_UNFULFILLED; other gaps remain unresolved. Expired, open, complete-unpaid/zero, non-DPP, and excluded sessions are kept separate.

## Secret and approval boundary

The secret-bearing job runs only from a protected `main` workflow-dispatch event and checks out that exact event SHA. Before any report step can run or use repository secrets, GitHub requires approval of the dedicated `fulfillment-private-report` environment by the separate `Z-kie` reviewer. Self-review is disabled, the environment is restricted to protected branches, and administrator bypass is disabled. Protected `main` also requires one independent pull-request approval and approval of the latest push; stale approvals are dismissed.

The required `STRIPE_FULFILLMENT_READ_KEY` must be stored as an Environment secret in GitHub Environment `fulfillment-private-report`, not as a repository-wide secret. Store this workflow's `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and optional supplemental `FOUNDER_EMAILS` there as environment-scoped secrets as well. Create a dedicated **live restricted key** in Stripe Dashboard and grant only these resource permissions as `Read`: Checkout Sessions, Events, Payment Intents, Charges and Refunds, Balance, Payouts, Products, and Prices. Leave every `Write` permission set to `None`, including charges/refunds, checkout, payouts, transfers, and customer/catalog mutation. Do not use `STRIPE_SECRET_KEY` as a fallback. The workflow intentionally fails closed if the dedicated restricted key is missing, not live, or lacks endpoint permissions. Do not paste the key into chat, issues, pull requests, source files, or logs.

The current Supabase service-role credential remains privileged even though this report adapter only sends GET requests to the hard-allowlisted project origin. Replace it with a database-enforced SELECT-only credential when one is safely available; environment approval does not make the service-role key read-only.

Founder exclusions are loaded from the repository's canonical `.github/autonomy.json` `founder_emails` list before any Stripe or Supabase request. The optional `FOUNDER_EMAILS` secret is supplemental only; it cannot replace or clear the canonical list. If the canonical list is missing, malformed, or empty, the report fails closed before making requests.

## Important limits

- The profile access predicate is a read-only state evaluation, not a live authenticated HTTP request. It does not simulate a customer login.
- Provisioning/activation funnel events are durable application evidence, not proof an email reached an inbox or that the customer completed a real-world task.
- Stripe balance availability/payout status is not bank-statement reconciliation. The report explicitly leaves bank payout reconciliation false.
- Stripe event retention is limited; the workflow caps its lookback at 30 days. Older sessions need separate durable event evidence and must not be silently treated as having no webhook.
- The Supabase credential currently available to this workflow is SUPABASE_SERVICE_ROLE_KEY, which is privileged. The script's transport hard-codes GET-only requests and contains no write/RPC path, but this is not equivalent to a database-enforced read-only role. Keep the workflow protected and review any code changes before merge or dispatch. Replace with a dedicated SELECT-only role/key when one is provisioned.

## Safety and private artifact

- Report execution is workflow_dispatch-only, main branch only, repository-scoped, contents: read, and checkout credentials are not persisted. Pull-request regression tests run separately in the existing CircleCI quality gate.
- Stripe requires STRIPE_FULFILLMENT_READ_KEY with the live restricted-key prefix rk_live_; no fallback to STRIPE_SECRET_KEY.
- Stripe and Supabase transport uses GET only. The Supabase URL is hard-allowlisted to the configured project's HTTPS origin before the privileged key is attached. No checkout creation, webhook replay, issue mutation, grant/revoke, email, payment, or customer-record writes.
- The step summary is aggregate-only. Session/payment/event/profile identifiers and per-session evidence are encrypted with AES-256-GCM using key material derived from STRIPE_FULFILLMENT_READ_KEY; only ciphertext is uploaded as a three-day Actions artifact.
- To inspect locally, download the artifact in the authorized repository context and run STRIPE_FULFILLMENT_READ_KEY=<protected restricted key> node scripts/autonomy/decrypt-fulfillment-report.mjs <artifact.json> <private-output.json>. The helper creates a new plaintext output file with mode 0600 and refuses to overwrite an existing path, preserving any prior file permissions. Choose a new destination path. Never paste the key or plaintext into chat, logs, or the repository.

## Release boundary

This PR is unmerged. Do not merge or dispatch until exact-head CircleCI quality tests pass, repository release protections are adequate, the GitHub Actions billing lock is resolved, and STRIPE_FULFILLMENT_READ_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and the canonical .github/autonomy.json founder_emails list is present. No report run authorizes payment, entitlement, product, customer, or production changes.
