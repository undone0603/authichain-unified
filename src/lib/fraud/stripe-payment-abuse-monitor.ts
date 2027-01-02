import type Stripe from "stripe";
import {
  assessPaymentAbuse,
  type PaymentAbuseAssessment,
  type PaymentAbuseSignals,
} from "./payment-abuse";
import {
  normalizeStripePaymentAbuseEvent,
  recordStripePaymentAbuseEvent,
  type PaymentAbuseEventRecord,
  type PaymentAbuseEventStore,
} from "./stripe-payment-event-ledger";

type DbError = { message: string } | null;

interface TableWriter {
  upsert(
    values: Record<string, unknown> | PaymentAbuseEventRecord,
    options: { onConflict: "stripe_event_id"; ignoreDuplicates: true }
  ): PromiseLike<{ error: DbError }>;
}

export interface PaymentAbuseMonitorStore {
  from(
    table: "payment_abuse_events" | "payment_abuse_assessments"
  ): TableWriter;
  rpc(
    name: "get_payment_abuse_aggregates",
    args: {
      p_payment_intent_token: string | null;
      p_card_fingerprint_token: string | null;
      p_customer_token: string | null;
      p_buyer_token: string | null;
      p_since_10m: string;
      p_since_24h: string;
    }
  ): PromiseLike<{ data: unknown; error: DbError }>;
}

export const PAYMENT_ABUSE_POLICY_VERSION = "payment-abuse-rules-v1";

/**
 * Persist a verified Stripe payment event, fetch its privacy-safe rolling
 * aggregates, and persist an explainable shadow assessment.
 *
 * This function never changes a Checkout Session, PaymentIntent, Charge,
 * Radar setting, customer state, or payment outcome.
 */
export async function evaluateStripePaymentAbuseEvent(
  store: PaymentAbuseMonitorStore,
  event: Stripe.Event,
  hmacSecret = process.env.PAYMENT_ABUSE_HMAC_SECRET
): Promise<PaymentAbuseAssessment | null> {
  const record = normalizeStripePaymentAbuseEvent(event, hmacSecret);
  if (!record) return null;

  await recordStripePaymentAbuseEvent(
    store as unknown as PaymentAbuseEventStore,
    event,
    hmacSecret
  );

  // A Charge represents one payment attempt. PaymentIntent and Checkout
  // Session events are retained for correlation but are not double-counted
  // as attempts in the rolling counters.
  if (record.event_type !== "charge.failed" &&
      record.event_type !== "charge.succeeded") {
    return null;
  }

  const occurredAt = new Date(record.occurred_at).getTime();
  const since10m = new Date(occurredAt - 10 * 60_000).toISOString();
  const since24h = new Date(occurredAt - 24 * 60 * 60_000).toISOString();

  const aggregateResult = await store.rpc("get_payment_abuse_aggregates", {
    p_payment_intent_token: record.payment_intent_token,
    p_card_fingerprint_token: record.card_fingerprint_token,
    p_customer_token: record.customer_token,
    p_buyer_token: record.buyer_token,
    p_since_10m: since10m,
    p_since_24h: since24h,
  });

  if (aggregateResult.error) {
    throw new Error(
      "Payment-abuse aggregate query failed: " +
        aggregateResult.error.message
    );
  }

  const aggregateData =
    aggregateResult.data !== null &&
    typeof aggregateResult.data === "object" &&
    !Array.isArray(aggregateResult.data)
      ? (aggregateResult.data as Record<string, unknown>)
      : {};
  const aggregateCount = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined;
  const signals: PaymentAbuseSignals = {
    ...(aggregateData as PaymentAbuseSignals),
    // The buyer token is a keyed email token, so these fields also cover
    // guest checkouts that have no Stripe Customer ID.
    distinctCardsPerEmail10m: aggregateCount(
      aggregateData.distinctCardsPerBuyer10m
    ),
    distinctEmailsPerCard24h: aggregateCount(
      aggregateData.distinctBuyersPerCard24h
    ),
  };

  const assessment = assessPaymentAbuse(signals);
  const { error } = await store
    .from("payment_abuse_assessments")
    .upsert(
      {
        stripe_event_id: record.stripe_event_id,
        policy_version: PAYMENT_ABUSE_POLICY_VERSION,
        score: assessment.score,
        proposed_action: assessment.action,
        hard_stop: assessment.hardStop,
        reasons: assessment.reasons,
        evaluation_mode: "shadow_only",
        evaluated_at: new Date().toISOString(),
      },
      {
        onConflict: "stripe_event_id",
        ignoreDuplicates: true,
      }
    );

  if (error) {
    throw new Error(
      "Payment-abuse assessment persistence failed: " + error.message
    );
  }

  return assessment;
}
