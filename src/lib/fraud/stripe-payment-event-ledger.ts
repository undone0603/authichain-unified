import { createHmac } from "node:crypto";
import type Stripe from "stripe";

type JsonObject = Record<string, unknown>;

const PAYMENT_EVENT_TYPES = new Set([
  "charge.failed",
  "charge.succeeded",
  "payment_intent.payment_failed",
  "payment_intent.succeeded",
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
]);

export interface PaymentAbuseEventRecord {
  stripe_event_id: string;
  event_type: string;
  stripe_object_type: string;
  occurred_at: string;
  livemode: boolean;
  amount_minor_units: number | null;
  currency: string | null;
  payment_intent_token: string | null;
  charge_token: string | null;
  checkout_session_token: string | null;
  customer_token: string | null;
  payment_method_token: string | null;
  card_fingerprint_token: string | null;
  buyer_token: string | null;
  outcome_type: string | null;
  risk_level: string | null;
  network_status: string | null;
  failure_code: string | null;
  issuer_advice_code: string | null;
  tokenization_version: "hmac-sha256-v1" | "disabled_missing_key";
}

type UpsertResult = { error: { message: string } | null };

export interface PaymentAbuseEventStore {
  from(
    table: "payment_abuse_events"
  ): {
    upsert(
      values: PaymentAbuseEventRecord,
      options: { onConflict: "stripe_event_id"; ignoreDuplicates: true }
    ): PromiseLike<UpsertResult>;
  };
}

function object(value: unknown): JsonObject {
  return value !== null && typeof value === "object"
    ? (value as JsonObject)
    : {};
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function objectId(value: unknown): string | null {
  if (typeof value === "string") return value;
  return stringValue(object(value).id);
}

function safeInteger(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
    ? value
    : null;
}

function token(
  secret: string | undefined,
  namespace: string,
  value: string | null
): string | null {
  if (!secret || !value) return null;
  return createHmac("sha256", secret)
    .update(namespace + ":" + value.trim().toLowerCase())
    .digest("hex");
}

/**
 * Convert verified Stripe webhook data into a privacy-minimized event row.
 *
 * Raw card data, email addresses, IPs, payment-method IDs, customer IDs and
 * card fingerprints are never stored. Entity joins use keyed HMAC tokens.
 * A missing key disables entity correlation rather than falling back to an
 * unkeyed hash. This function is observation-only and makes no payment decision.
 */
export function normalizeStripePaymentAbuseEvent(
  input: Stripe.Event,
  hmacSecret = process.env.PAYMENT_ABUSE_HMAC_SECRET
): PaymentAbuseEventRecord | null {
  const event = input as unknown as {
    id?: string;
    type?: string;
    created?: number;
    livemode?: boolean;
    data?: { object?: unknown };
  };

  if (
    !event.id ||
    !event.type ||
    !PAYMENT_EVENT_TYPES.has(event.type) ||
    typeof event.created !== "number" ||
    !Number.isSafeInteger(event.created) ||
    typeof event.livemode !== "boolean"
  ) {
    return null;
  }

  const payload = object(event.data?.object);
  const cardDetails = object(object(payload.payment_method_details).card);
  const outcome = object(payload.outcome);
  const lastError = object(payload.last_payment_error);
  const customerDetails = object(payload.customer_details);
  const billingDetails = object(payload.billing_details);

  const paymentIntentId =
    objectId(payload.payment_intent) ??
    (event.type.startsWith("payment_intent.") ? objectId(payload.id) : null);
  const chargeId = event.type.startsWith("charge.")
    ? stringValue(payload.id)
    : null;
  const sessionId = event.type.startsWith("checkout.session.")
    ? stringValue(payload.id)
    : null;
  const customerId = objectId(payload.customer);
  const paymentMethodId = objectId(payload.payment_method);
  const fingerprint = stringValue(cardDetails.fingerprint);
  const email =
    stringValue(customerDetails.email) ??
    stringValue(payload.customer_email) ??
    stringValue(payload.receipt_email) ??
    stringValue(billingDetails.email);

  const amount =
    safeInteger(payload.amount_total) ??
    safeInteger(payload.amount_received) ??
    safeInteger(payload.amount);
  const currency = stringValue(payload.currency)?.toLowerCase() ?? null;

  return {
    stripe_event_id: event.id,
    event_type: event.type,
    stripe_object_type:
      stringValue(payload.object) ?? event.type.split(".")[0] ?? "unknown",
    occurred_at: new Date(event.created * 1000).toISOString(),
    livemode: event.livemode,
    amount_minor_units: amount,
    currency,
    payment_intent_token: token(hmacSecret, "payment_intent", paymentIntentId),
    charge_token: token(hmacSecret, "charge", chargeId),
    checkout_session_token: token(hmacSecret, "checkout_session", sessionId),
    customer_token: token(hmacSecret, "customer", customerId),
    payment_method_token: token(hmacSecret, "payment_method", paymentMethodId),
    card_fingerprint_token: token(
      hmacSecret,
      "card_fingerprint",
      fingerprint
    ),
    buyer_token: token(hmacSecret, "buyer_email", email),
    outcome_type: stringValue(outcome.type),
    risk_level: stringValue(outcome.risk_level),
    network_status: stringValue(outcome.network_status),
    failure_code:
      stringValue(payload.failure_code) ??
      stringValue(lastError.decline_code) ??
      stringValue(lastError.code),
    issuer_advice_code:
      stringValue(outcome.advice_code) ??
      stringValue(lastError.advice_code) ??
      stringValue(lastError.network_advice_code),
    tokenization_version: hmacSecret
      ? "hmac-sha256-v1"
      : "disabled_missing_key",
  };
}

/**
 * Idempotently persist a normalized, verified Stripe event.
 * Non-payment events return false and do not touch storage.
 */
export async function recordStripePaymentAbuseEvent(
  store: PaymentAbuseEventStore,
  event: Stripe.Event,
  hmacSecret = process.env.PAYMENT_ABUSE_HMAC_SECRET
): Promise<boolean> {
  const record = normalizeStripePaymentAbuseEvent(event, hmacSecret);
  if (!record) return false;

  const { error } = await store
    .from("payment_abuse_events")
    .upsert(record, {
      onConflict: "stripe_event_id",
      ignoreDuplicates: true,
    });

  if (error) {
    throw new Error("Payment-abuse event persistence failed: " + error.message);
  }

  return true;
}
