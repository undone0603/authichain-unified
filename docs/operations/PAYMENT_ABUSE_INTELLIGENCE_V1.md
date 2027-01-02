# Payment Abuse Intelligence — build and evidence record

**Implementation status:** shadow-mode event ingestion and explainable assessment code is present on the review branch. It is not merged, deployed, or connected to an applied database migration.

**Policy:** observe, correlate, explain, preserve evidence. Do not silently convert a score into a fraud accusation or customer ban.

## 1. Incident that motivated this build

The live Stripe account recorded 43 failed $1 USD charge attempts between 2026-12-17 17:00:42 UTC and 17:20:12 UTC.

| Evidence | Observed |
| --- | ---: |
| Total charge attempts | 43 |
| Human rail | 20 |
| Agent rail | 23 |
| Radar high-risk blocks | 37 |
| Issuer declines | 6 |
| Distinct PaymentIntents | 5 |
| Attempts per PaymentIntent | 6–10 |
| Distinct card fingerprints per PaymentIntent | 4–10 |
| Amount / currency | $1.00 USD on every attempt |

The 37 Radar blocks had \`outcome.type=blocked\`, \`risk_level=highest\`, and \`network_status=not_sent_to_network\`: Stripe stopped those attempts before issuer authorization. The remaining six were issuer declines.

**Interpretation:** the pattern is consistent with card testing or another automated payment-abuse attempt. It does not identify the actor or prove intent. Owner/operator testing and a misconfigured test harness remain alternate explanations until independent request-side evidence is correlated. Do not label a person, email, IP, or customer a fraudster from these records alone.

The two unlisted $1 First Dollar Payment Links associated with the incident were disabled and read back as inactive. They must not be re-enabled as part of this work.

## 2. What is implemented on this branch

### Detection core

- \`src/lib/fraud/payment-abuse.ts\` computes a deterministic 0–100 score, proposed response, hard-stop indicator, and reason codes.
- Signals include retries and distinct cards per PaymentIntent, card churn by IP/email/customer, Radar high-risk bursts, issuer declines/advice, and card reuse across PaymentIntents, Stripe customers, and buyer identities.
- Weak signals such as disposable email or billing-country mismatch add only small weight and cannot independently cause a hard stop.
- Hard-stop logic is narrow and attempt-scoped. It is not a permanent customer or account ban.

### Verified event ingestion

- \`src/lib/fraud/stripe-payment-event-ledger.ts\` normalizes only relevant, signature-verified Stripe webhook events.
- Charge events are counted as payment attempts. PaymentIntent and Checkout Session events are retained as context and are not counted again as separate attempts.
- Raw email, customer ID, payment-method ID, card fingerprint, and other entity identifiers are not stored. Correlation values are keyed HMAC-SHA256 tokens using \`PAYMENT_ABUSE_HMAC_SECRET\`.
- If the HMAC key is missing, event rows can still be recorded, but entity correlation is disabled. Do not enable production monitoring without securely provisioning this secret.
- Event persistence is idempotent on the Stripe event ID.

### Rolling aggregates and assessment audit

- \`supabase/migrations/20261218221500_payment_abuse_event_ledger.sql\` creates a service-role-only event ledger and an aggregate RPC.
- The aggregate query calculates per-PaymentIntent attempts/card churn, per-customer activity, card reuse across PaymentIntents/customers/buyers, Radar high-risk blocks, and issuer declines over 10-minute and 24-hour windows.
- \`src/lib/fraud/stripe-payment-abuse-monitor.ts\` combines those aggregates with the scoring core.
- \`supabase/migrations/20261218223000_payment_abuse_assessment_ledger.sql\` creates a service-role-only assessment ledger containing policy version, score, proposed action, hard-stop flag, reasons, and \`evaluation_mode=shadow_only\`.

### Webhook integration

The Stripe webhook now invokes the monitor only after signature verification and the existing Stripe event idempotency claim. The monitor is observational: it does not create/confirm/refund charges, change Checkout Sessions or PaymentIntents, alter customer status, change Radar, provision entitlements, or control webhook success. Telemetry errors are logged separately and do not interrupt the financial webhook.

## 3. Current coverage and known blind spots

| Signal family | Current state |
| --- | --- |
| PaymentIntent / Charge event linkage | Implemented using keyed tokens |
| Card fingerprint churn | Implemented when Stripe includes card details on the Charge |
| Stripe customer and buyer-email reuse | Implemented using keyed tokens |
| Radar outcome / risk / network status | Implemented when present in the webhook |
| Issuer decline and advice codes | Implemented when present in the webhook |
| Checkout Session context | Event retained; not counted as an extra payment attempt |
| Trusted edge IP / ASN / country | Not yet integrated |
| Browser / device / first-party session | Not yet integrated |
| Cross-IP distributed correlation | Not yet integrated |
| x402 payer wallet / chain settlement | Not yet integrated |
| Independent merchant / network-wide intelligence | Not yet integrated |
| Human adjudication and confirmed fraud labels | Not yet integrated |

Stripe webhooks do not, by themselves, provide reliable original browser, device, or request-IP evidence. Those signals require separately trusted server/edge instrumentation with request IDs and privacy review. Client-supplied identity or risk claims must never be trusted.

The current database aggregate is single-merchant and Stripe-specific. It is not yet a universal fraud graph, a real-time authorization control, or a model trained on independently labelled fraud outcomes.

## 4. Privacy and security requirements

1. Never collect or persist PAN, CVC, full bank credentials, or raw payment credentials.
2. Keep the HMAC secret in the existing secret manager. Never commit it, write it to logs, or pass it through client code.
3. Do not replace HMAC with plain SHA-256 for low-entropy identifiers.
4. Restrict event and assessment tables/RPCs to the service role. No public, anonymous, or authenticated-client access.
5. Establish retention, access auditing, key rotation, and privacy/legal review before production rollout. Rotating the HMAC key changes entity tokens and therefore breaks cross-version joins unless a controlled migration strategy is designed.
6. Treat scores as risk signals, not proof of fraud or attribution.

## 5. Evaluation and release gates

- **Gate A — code verification:** run the new Vitest suites and the relevant webhook regression tests; verify types, lint, and SQL migrations.
- **Gate B — database validation:** apply both migrations to a non-production database; validate RLS, service-role access, uniqueness, aggregate-window boundaries, and webhook replay idempotency.
- **Gate C — event coverage:** confirm the Stripe webhook endpoint is subscribed to the needed Charge, PaymentIntent, and Checkout Session event types. No Stripe endpoint configuration was changed by this branch.
- **Gate D — synthetic replay:** submit test-mode fixtures for normal buyers, one-off mistakes, issuer declines, Radar blocks, repeated card attempts, shared-card identity spread, delayed events, duplicate delivery, and out-of-order delivery.
- **Gate E — historical replay:** replay the 43-attempt incident using only verified event facts and separately test legitimate customer traffic. Preserve unknown attribution.
- **Gate F — production shadow period:** only after the previous gates, provision the HMAC key and migrations, observe without enforcement, and measure precision, false positives, legitimate checkout conversion, coverage, ingestion lag, and recovery.
- **Gate G — enforcement proposal:** any challenge, cooldown, or block integration requires independent review, a documented rollback, a narrowly scoped kill switch, and explicit owner authorization. Stripe Radar protection must not be weakened to improve acceptance.

## 6. Validation status and non-claims

As of this branch revision:

- The code and unit-test files have been added, but the test suites have **not yet been executed** in this environment.
- The SQL migrations have been added, but have **not been applied** to any database.
- The new HMAC secret has **not been provisioned**.
- Stripe webhook event subscriptions have **not been changed or verified** as part of this build.
- The branch has **not been merged or deployed**.
- No live payment, test-mode payment, Radar change, customer block, or enforcement action has been performed by this work.
- The original Stripe investigation is evidence of a card-testing-shaped pattern; it is not proof of an external attacker.
- This implementation does not justify a claim of “unbeatable” or “without blind spots.” A defensible claim must be bounded to tested signal classes and published evaluation results.

The current deliverable is an auditable, shadow-mode Stripe fraud-detection foundation. The next engineering milestone is to execute tests and validate the migrations in a non-production environment before any production rollout.
