import { describe, expect, it } from "vitest";
import type Stripe from "stripe";
import {
  evaluateStripePaymentAbuseEvent,
  type PaymentAbuseMonitorStore,
} from "./stripe-payment-abuse-monitor";

function stripeEvent(type: string): Stripe.Event {
  return {
    id: "evt_shadow_001",
    type,
    created: 1_797_580_000,
    livemode: false,
    data: {
      object: {
        id: type.startsWith("charge.") ? "ch_1" : "pi_1",
        object: type.startsWith("charge.") ? "charge" : "payment_intent",
        amount: 100,
        currency: "usd",
        payment_intent: "pi_1",
        customer: "cus_1",
        payment_method: "pm_1",
        receipt_email: "buyer@example.invalid",
        payment_method_details: {
          card: { fingerprint: "fp_1" },
        },
        outcome: {
          type: "blocked",
          risk_level: "highest",
          network_status: "not_sent_to_network",
        },
      },
    },
  } as unknown as Stripe.Event;
}

describe("evaluateStripePaymentAbuseEvent", () => {
  it("persists a shadow assessment from aggregate card-churn signals", async () => {
    const writes: Array<{
      table: string;
      values: Record<string, unknown>;
    }> = [];
    const calls: string[] = [];
    const store = {
      from: (table: string) => ({
        upsert: async (values: Record<string, unknown>) => {
          writes.push({ table, values });
          return { error: null };
        },
      }),
      rpc: async (name: string, args: Record<string, unknown>) => {
        calls.push(name);
        expect(args.p_payment_intent_token).toMatch(/^[a-f0-9]{64}$/);
        expect(args.p_card_fingerprint_token).toMatch(/^[a-f0-9]{64}$/);
        return {
          data: {
            attemptsPerPaymentIntent10m: 10,
            distinctCardsPerPaymentIntent10m: 10,
            highRiskRadarBlocks10m: 9,
          },
          error: null,
        };
      },
    } as unknown as PaymentAbuseMonitorStore;

    const result = await evaluateStripePaymentAbuseEvent(
      store,
      stripeEvent("charge.failed"),
      "monitor-test-secret"
    );

    expect(result?.score).toBe(90);
    expect(result?.action).toBe("block_attempt");
    expect(result?.hardStop).toBe(true);
    expect(calls).toEqual(["get_payment_abuse_aggregates"]);
    expect(writes.map((write) => write.table)).toEqual([
      "payment_abuse_events",
      "payment_abuse_assessments",
    ]);
    expect(writes[1]?.values).toMatchObject({
      stripe_event_id: "evt_shadow_001",
      policy_version: "payment-abuse-rules-v1",
      score: 90,
      proposed_action: "block_attempt",
      hard_stop: true,
      evaluation_mode: "shadow_only",
    });
  });

  it("maps guest buyer identity aggregates into card-reuse signals", async () => {
    let storedAssessment: Record<string, unknown> | null = null;
    const store = {
      from: (table: string) => ({
        upsert: async (values: Record<string, unknown>) => {
          if (table === "payment_abuse_assessments") storedAssessment = values;
          return { error: null };
        },
      }),
      rpc: async (_name: string, args: Record<string, unknown>) => {
        expect(args.p_buyer_token).toMatch(/^[a-f0-9]{64}$/);
        return {
          data: {
            distinctCardsPerBuyer10m: 3,
            distinctBuyersPerCard24h: 3,
          },
          error: null,
        };
      },
    } as unknown as PaymentAbuseMonitorStore;

    const result = await evaluateStripePaymentAbuseEvent(
      store,
      stripeEvent("charge.failed"),
      "monitor-test-secret"
    );

    expect(result?.score).toBe(37);
    expect(result?.action).toBe("challenge");
    expect(result?.hardStop).toBe(false);
    expect(result?.reasons.map((reason) => reason.code)).toEqual(
      expect.arrayContaining(["email_card_churn", "card_identity_spread"])
    );
    expect(storedAssessment).toMatchObject({
      score: 37,
      proposed_action: "challenge",
      evaluation_mode: "shadow_only",
    });
  });

  it("retains PaymentIntent events without counting them as another attempt", async () => {
    const writes: string[] = [];
    let aggregateCalls = 0;
    const store = {
      from: (table: string) => ({
        upsert: async () => {
          writes.push(table);
          return { error: null };
        },
      }),
      rpc: async () => {
        aggregateCalls += 1;
        return { data: {}, error: null };
      },
    } as unknown as PaymentAbuseMonitorStore;

    const result = await evaluateStripePaymentAbuseEvent(
      store,
      stripeEvent("payment_intent.payment_failed"),
      "monitor-test-secret"
    );

    expect(result).toBeNull();
    expect(writes).toEqual(["payment_abuse_events"]);
    expect(aggregateCalls).toBe(0);
  });

  it("surfaces aggregate failures rather than writing an invented zero score", async () => {
    const store = {
      from: () => ({
        upsert: async () => ({ error: null }),
      }),
      rpc: async () => ({
        data: null,
        error: { message: "aggregate function unavailable" },
      }),
    } as unknown as PaymentAbuseMonitorStore;

    await expect(
      evaluateStripePaymentAbuseEvent(
        store,
        stripeEvent("charge.failed"),
        "monitor-test-secret"
      )
    ).rejects.toThrow("aggregate function unavailable");
  });
});
