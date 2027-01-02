import { describe, expect, it } from "vitest";
import type Stripe from "stripe";
import {
  normalizeStripePaymentAbuseEvent,
  recordStripePaymentAbuseEvent,
  type PaymentAbuseEventRecord,
  type PaymentAbuseEventStore,
} from "./stripe-payment-event-ledger";

function stripeEvent(
  type: string,
  object: Record<string, unknown>
): Stripe.Event {
  return {
    id: "evt_test_001",
    type,
    created: 1_797_580_000,
    livemode: false,
    data: { object },
  } as unknown as Stripe.Event;
}

describe("normalizeStripePaymentAbuseEvent", () => {
  it("normalizes a failed Charge and stores only keyed entity tokens", () => {
    const event = stripeEvent("charge.failed", {
      id: "ch_sensitive_charge_id",
      object: "charge",
      amount: 100,
      currency: "USD",
      payment_intent: "pi_sensitive_intent_id",
      customer: "cus_sensitive_customer_id",
      payment_method: "pm_sensitive_payment_method_id",
      receipt_email: "buyer@example.invalid",
      payment_method_details: {
        card: { fingerprint: "fp_sensitive_fingerprint" },
      },
      outcome: {
        type: "blocked",
        risk_level: "highest",
        network_status: "not_sent_to_network",
      },
      failure_code: "card_declined",
    });

    const record = normalizeStripePaymentAbuseEvent(event, "unit-test-secret");

    expect(record).toMatchObject({
      stripe_event_id: "evt_test_001",
      event_type: "charge.failed",
      stripe_object_type: "charge",
      livemode: false,
      amount_minor_units: 100,
      currency: "usd",
      outcome_type: "blocked",
      risk_level: "highest",
      network_status: "not_sent_to_network",
      failure_code: "card_declined",
      tokenization_version: "hmac-sha256-v1",
    });
    expect(record?.payment_intent_token).toMatch(/^[a-f0-9]{64}$/);
    expect(record?.charge_token).toMatch(/^[a-f0-9]{64}$/);
    expect(record?.card_fingerprint_token).toMatch(/^[a-f0-9]{64}$/);
    expect(record?.buyer_token).toMatch(/^[a-f0-9]{64}$/);

    const serialized = JSON.stringify(record);
    for (const raw of [
      "ch_sensitive_charge_id",
      "pi_sensitive_intent_id",
      "cus_sensitive_customer_id",
      "pm_sensitive_payment_method_id",
      "fp_sensitive_fingerprint",
      "buyer@example.invalid",
    ]) {
      expect(serialized).not.toContain(raw);
    }
  });

  it("uses stable, namespace-separated tokens for the same identifier", () => {
    const event = stripeEvent("charge.succeeded", {
      id: "ch_1",
      object: "charge",
      payment_intent: "pi_1",
      customer: "cus_1",
      payment_method: "pm_1",
      payment_method_details: {
        card: { fingerprint: "fp_1" },
      },
    });

    const first = normalizeStripePaymentAbuseEvent(event, "same-key");
    const second = normalizeStripePaymentAbuseEvent(event, "same-key");
    const otherKey = normalizeStripePaymentAbuseEvent(event, "different-key");

    expect(first?.card_fingerprint_token).toBe(second?.card_fingerprint_token);
    expect(first?.card_fingerprint_token).not.toBe(
      otherKey?.card_fingerprint_token
    );
    expect(first?.payment_method_token).not.toBe(
      first?.card_fingerprint_token
    );
  });

  it("keeps the event but disables correlation when the HMAC key is missing", () => {
    const event = stripeEvent("charge.failed", {
      id: "ch_1",
      object: "charge",
      payment_intent: "pi_1",
      payment_method_details: {
        card: { fingerprint: "fp_1" },
      },
    });

    const record = normalizeStripePaymentAbuseEvent(event, "");

    expect(record?.tokenization_version).toBe("disabled_missing_key");
    expect(record?.payment_intent_token).toBeNull();
    expect(record?.card_fingerprint_token).toBeNull();
  });

  it("ignores unrelated Stripe events and malformed timestamps", () => {
    const unrelated = stripeEvent("customer.created", { id: "cus_1" });
    const malformed = {
      ...stripeEvent("charge.failed", { id: "ch_1" }),
      created: Number.NaN,
    } as unknown as Stripe.Event;

    expect(normalizeStripePaymentAbuseEvent(unrelated, "secret")).toBeNull();
    expect(normalizeStripePaymentAbuseEvent(malformed, "secret")).toBeNull();
  });
});

describe("recordStripePaymentAbuseEvent", () => {
  it("upserts payment events by Stripe event ID and skips unrelated events", async () => {
    const saved: PaymentAbuseEventRecord[] = [];
    const options: Array<{ onConflict: string; ignoreDuplicates: boolean }> = [];
    const store = {
      from: () => ({
        upsert: async (
          record: PaymentAbuseEventRecord,
          opts: { onConflict: string; ignoreDuplicates: boolean }
        ) => {
          saved.push(record);
          options.push(opts);
          return { error: null };
        },
      }),
    } as unknown as PaymentAbuseEventStore;

    const charge = stripeEvent("charge.failed", {
      id: "ch_1",
      object: "charge",
      payment_intent: "pi_1",
    });
    const unrelated = stripeEvent("customer.created", { id: "cus_1" });

    expect(
      await recordStripePaymentAbuseEvent(store, charge, "test-secret")
    ).toBe(true);
    expect(
      await recordStripePaymentAbuseEvent(store, unrelated, "test-secret")
    ).toBe(false);
    expect(saved).toHaveLength(1);
    expect(options).toEqual([
      { onConflict: "stripe_event_id", ignoreDuplicates: true },
    ]);
  });

  it("surfaces storage failure instead of silently claiming persistence", async () => {
    const store = {
      from: () => ({
        upsert: async () => ({ error: { message: "table unavailable" } }),
      }),
    } as unknown as PaymentAbuseEventStore;

    await expect(
      recordStripePaymentAbuseEvent(
        store,
        stripeEvent("charge.failed", { id: "ch_1" }),
        "test-secret"
      )
    ).rejects.toThrow("table unavailable");
  });
});
