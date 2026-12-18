# Payment Abuse Intelligence v1

**Status:** design + pure scoring core only; not connected to production checkout, webhooks, Stripe Radar settings, or enforcement.

**Incident reviewed:** December 17, 2026 live Stripe activity.  
**Evidence source:** read-only Stripe API inspection of charges, PaymentIntents, Checkout Sessions, Payment Links, account state, and Radar outcomes.  
**Purpose:** turn a real payment-abuse signal into an explainable, privacy-conscious defense plan without turning a heuristic into an accusation.

## 1. Incident facts

The live account recorded 43 failed $1 USD charge attempts between 2026-12-17 17:00:42 UTC and 17:20:12 UTC.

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

The 37 Radar blocks were marked `highest_risk_level` with `network_status=not_sent_to_network`: Stripe stopped them before issuer authorization. The six issuer declines included `do_not_honor`, `transaction_not_allowed`, and `try_again_later`.

The five PaymentIntents each had repeated payment-method attempts. Multiple Mastercard payment methods and multiple fingerprints appeared against the same intents. This is a much stronger card-testing signal than a single buyer typo or an isolated decline.

**Interpretation:** this is consistent with card testing or another automated payment-abuse attempt. The current evidence does not identify the actor or establish intent. The same pattern could also be produced by an owner/operator test loop or a legitimate test harness gone wrong. Do not label a person, email address, IP, or customer as a fraudster based on these records alone. Attribution requires edge request logs, authenticated operator activity, and a privacy-reviewed correlation of timestamps and identifiers.

## 2. Immediate containment completed

The two live $1 First Dollar Payment Links were active during the incident even though their SKU definitions mark them as unlisted smoke products. Both links have now been set to `active=false` through Stripe and independently read back as inactive.

No other payment product was changed. No Radar rules or risk thresholds were weakened. No customer/card was added to an allow list. No live test charge was initiated. The Stripe account itself remains enabled (`charges_enabled=true`, `payouts_enabled=true`, and no account `disabled_reason`).

The First Dollar Desk worker source exposes direct Payment Link URLs and is explicitly held from automatic deployment. The main AuthiChain checkout gate uses a click-to-confirm POST and a Supabase checkout claim, but its current controls count sessions by IP/email/plan. Those controls do not measure card-fingerprint velocity or repeated confirmations inside one PaymentIntent. Session-creation throttling is therefore necessary but insufficient.

## 3. What a high-assurance detector must correlate

The detector should operate on an event graph, not a single email/IP deny list. Normalize and correlate these entities over rolling windows:

- **Payment attempt:** Stripe account, Checkout Session, PaymentIntent, Charge, event ID, idempotency key, amount, currency, outcome type, Radar risk level, network status, issuer decline/advice code.
- **Payment instrument token:** Stripe card fingerprint, payment-method ID, card BIN/country/funding/brand where permitted. Never ingest PAN, CVC, or raw bank credentials.
- **Request context:** trusted edge IP, Cloudflare bot signals, ASN/country, user-agent family, first-party device/session token, request method/path, and server-generated request ID.
- **Buyer context:** keyed email token, Stripe customer ID, account age, historical successful paid sessions, verified contact status, and prior disputes/refunds/early fraud warnings.
- **Cross-rail context:** x402 payer wallet, chain, settlement receipt, facilitator result, and whether the event is a genuine settled transfer. A card attempt must never be counted as an agent settlement.

Use 1m, 5m, 15m, 1h, and 24h windows. Compute both total attempts and distinct-entity counts: cards per PaymentIntent, cards per IP/device/email, emails per card, PaymentIntents per card, devices per buyer, and IPs per card. A burst distributed across IPs should still be visible through shared instrument tokens; a burst across instruments should be visible through shared device/IP/session context.

## 4. Initial response policy

The new pure function in `src/lib/fraud/payment-abuse.ts` scores privacy-safe aggregates from 0–100 and returns reason codes. Its thresholds are an initial hypothesis for replay/backtesting, not production-calibrated truth.

| Score / condition | Proposed response |
| --- | --- |
| 0–24 | Allow and observe |
| 25–44 | Step-up challenge; consider 3DS where supported |
| 45–64 | Short cooldown and retry guidance; do not create a new PaymentIntent automatically |
| 65–100 | Human review before another attempt |
| Hard stop | Stop the specific payment attempt for strong card-churn, repeated Radar high-risk blocks, or an issuer do-not-retry instruction |

Hard stops are scoped to the payment attempt or instrument, not permanent account bans. A disposable email, VPN, IP-country mismatch, or a single issuer decline must never independently block a buyer. The module only returns an assessment; no checkout code currently consumes it.

## 5. Required signal and evidence pipeline

1. **Ingest verified Stripe events.** Verify webhook signatures. Subscribe to Checkout Session, PaymentIntent, Charge, refund, dispute, and early-fraud-warning events that the selected integration supports. Persist Stripe event IDs with a unique constraint so webhook retries cannot inflate counters.
2. **Capture request-side context.** At the server/edge boundary, attach a request ID and trusted Cloudflare-derived IP/bot context to checkout and confirmation attempts. Never trust client-supplied IP, risk score, card count, or device identity.
3. **Use privacy-preserving identifiers.** HMAC normalized email, IP, device/session, and Stripe card fingerprint with a server-held rotating secret. Do not use plain SHA-256 for low-entropy identifiers. Keep raw PII out of model features and ordinary logs. Restrict and expire linkage tokens (initial target: 24–72 hours, subject to privacy/legal review).
4. **Build atomic rolling counters.** In one transaction, increment attempt counters and distinct-token sets across IP, device, email, card fingerprint, PaymentIntent, customer, and merchant. Redis/Upstash or the existing database may be used only after cost and operational authorization; do not add paid infrastructure by default.
5. **Join Radar outcomes.** Record Stripe's outcome type, risk level, network status, and issuer advice code. Distinguish Radar blocks from issuer declines and application failures. Honor do-not-retry advice; never loop retries after it.
6. **Create explainable alerts.** Emit a deduplicated fraud alert with score, reason codes, window, supporting event IDs, and the owner/reviewer who resolved it. Avoid publishing card fingerprints, emails, IPs, or raw Stripe IDs in public ledgers.
7. **Preserve evidence.** Keep immutable event references, ingestion timestamps, policy version, feature snapshot, decision, and decision outcome. A model score is a signal, not proof of fraud.

## 6. Evaluation before enforcement

Replay this incident as a fixture: 10 attempts against one PaymentIntent, 10 distinct card fingerprints, nine Radar high-risk blocks, plus the other recorded per-intent patterns. Confirm that the detector escalates it while ordinary customer behavior (one or two payment methods, a typo, a single issuer decline, a travel mismatch) is not blocked.

Use test mode for synthetic positive and negative scenarios, including Stripe's documented Radar test cards. Run the new score in shadow/observe-only mode against recent legitimate traffic. Measure:

- precision of high-risk alerts and analyst-confirmed card testing;
- false-positive rate and legitimate checkout conversion;
- blocked fraud attempts and avoided dispute/authorization costs;
- time from first suspicious attempt to detection and containment;
- repeat attempts across IPs, devices, emails, PaymentIntents, and rails;
- webhook completeness, dedupe correctness, and counter freshness.

Do not tune thresholds to maximize the number of blocks. Optimize expected fraud loss and false-positive cost together. Recalibrate only from labelled outcomes and keep a human-review path for uncertain cases.

## 7. Rollout gates

- **Gate A — evidence:** obtain Cloudflare request logs and Stripe Radar analytics for the incident window; attribute owner/test activity or preserve attribution as unknown.
- **Gate B — replay:** run the pure scorer and threshold tests on synthetic fixtures and historical aggregates.
- **Gate C — test mode:** connect an actual Stripe test-mode account and validate normal, declined, elevated-risk, highest-risk, repeated-card, and webhook-replay cases.
- **Gate D — shadow production:** collect live signals without changing checkout decisions; review false positives and detection coverage.
- **Gate E — limited enforcement:** require explicit owner approval, documented rollback, alerting, and a narrowly scoped kill switch. Never lower Stripe Radar protection to improve acceptance.

## 8. Current limitations

This PR does not add persistent event storage, webhook ingestion, trusted edge correlation, a dashboard, or production enforcement. It does not prove the incident was perpetrated by an outside party. The live Payment Links are disabled, but the First Dollar Desk Worker is on a separate release hold; source changes must not be assumed deployed. A Stripe test-mode account was not available in the connected account session, so test-mode checkout remains unverified.
