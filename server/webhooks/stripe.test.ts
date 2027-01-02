/**
 * Stripe webhook handler unit tests.
 * Stripe SDK, db calls, and email/order handlers are all mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mock Stripe ──────────────────────────────────────────────────────────────

const mockConstructEvent = vi.fn();
const mockCustomersRetrieve = vi.fn();
const mockCheckoutRetrieve = vi.fn();

vi.mock("stripe", () => {
  class MockStripe {
    webhooks = {
      // Live Workers throw if the handler calls the sync API.
      constructEvent: () => {
        throw new Error(
          "SubtleCryptoProvider cannot be used in a synchronous context. Use await constructEventAsync(...) instead of constructEvent(...)"
        );
      },
      constructEventAsync: (...args: unknown[]) =>
        Promise.resolve(mockConstructEvent(...args)),
    };
    customers = { retrieve: mockCustomersRetrieve };
    checkout = { sessions: { retrieve: mockCheckoutRetrieve } };
  }
  return { default: MockStripe };
});

// ─── Mock DB ──────────────────────────────────────────────────────────────────

vi.mock("../db.js", () => ({
  logActivity: vi.fn().mockResolvedValue(undefined),
  logAutomationAudit: vi.fn().mockResolvedValue(undefined),
  recordRevenue: vi.fn().mockResolvedValue(undefined),
  upsertStripeSubscription: vi.fn().mockResolvedValue(undefined),
  setSubscriptionStatusByStripeId: vi.fn().mockResolvedValue(true),
  getSubscriptionByStripeSubscriptionId: vi.fn().mockResolvedValue(null),
  createSystemNotification: vi.fn().mockResolvedValue(undefined),
  hasWebhookEventProcessed: vi.fn().mockResolvedValue(false),
}));

vi.mock("../stripe-products.js", () => ({
  getPlanQuota: vi.fn().mockReturnValue(100),
  STRIPE_PRODUCTS: {
    starter: { name: "Starter", priceMonthly: 4900, features: ["Basic auth"] },
    professional: {
      name: "Professional",
      priceMonthly: 19900,
      features: ["Advanced auth"],
    },
    enterprise: {
      name: "Enterprise",
      priceMonthly: 79900,
      features: ["All features"],
    },
  },
}));

vi.mock("../email-service.js", () => ({
  sendEmail: vi.fn().mockResolvedValue({ status: "sent", provider: "resend" }),
}));

vi.mock("../services/order-payment-handler.js", () => ({
  handleServiceOrderPayment: vi.fn().mockResolvedValue(undefined),
}));

const { fulfillDppPaidSession } = vi.hoisted(() => ({
  fulfillDppPaidSession: vi.fn().mockResolvedValue({
    handled: true,
    profileId: "prof_dpp",
  }),
}));

vi.mock("../../src/lib/dpp-fulfill-checkout", () => ({
  fulfillDppPaidSession,
}));

const { provisionPurchase } = vi.hoisted(() => ({
  provisionPurchase: vi.fn().mockResolvedValue({
    profileId: "prof_pack",
    created: false,
    status: "provisioned",
  }),
}));

vi.mock("../../src/lib/provisioning", () => ({
  provisionPurchase,
}));

const { recordStripeWebhookDelivery } = vi.hoisted(() => ({
  recordStripeWebhookDelivery: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("../../src/lib/stripe-webhook-log", () => ({
  recordStripeWebhookDelivery,
  checkoutSessionIdFromEvent: (event: {
    type?: string;
    data?: { object?: { id?: string } };
  }) => {
    const type = event.type || "";
    if (!type.startsWith("checkout.session.")) return null;
    const id = event.data?.object?.id;
    return typeof id === "string" ? id : null;
  },
}));

const { accrueAffiliateCommission } = vi.hoisted(() => ({
  accrueAffiliateCommission: vi.fn().mockResolvedValue({
    credited: true,
    affiliateId: "aff_1",
    commission: 9.8,
  }),
}));

vi.mock("../../src/lib/affiliate-accrual", () => ({
  accrueAffiliateCommission,
}));

const { growthRecordRpc, growthProfileLookup } = vi.hoisted(() => ({
  growthRecordRpc: vi.fn().mockResolvedValue({ error: null }),
  growthProfileLookup: vi.fn().mockResolvedValue({
    data: { email: "buyer@example.test" },
    error: null,
  }),
}));

// PM-338: the handler now fails closed when the stripe_events claim is
// unavailable, and the fake Supabase client above cannot run the real claim.
// Default to "claimed"; individual tests override it.
const claimStripeEventMock = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/stripe-webhook-claim", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../src/lib/stripe-webhook-claim")
  >()),
  claimStripeEvent: claimStripeEventMock,
}));

vi.mock("@supabase/supabase-js", () => {
  const profileQuery = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: growthProfileLookup,
  };
  profileQuery.select.mockReturnValue(profileQuery);
  profileQuery.eq.mockReturnValue(profileQuery);
  const from = vi.fn(() => profileQuery);
  const client = { from, rpc: growthRecordRpc };
  return {
    createClient: vi.fn().mockReturnValue(client),
  };
});

// The Stripe SDK is mocked above, so these values are never used to reach
// Stripe — they only satisfy the guards in getStripeClient() and
// handleStripeWebhook(), which throw when the secrets are absent. Without them
// both tests fail on configuration rather than on behaviour, which is what they
// were doing. Set lazily-read env before any handler call.
process.env.STRIPE_SECRET_KEY ||= "sk_test_dummy_for_unit_tests";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_dummy_for_unit_tests";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeEvent(type: string, id: string, data: object) {
  return { id, type, data: { object: data } };
}

const RAW_BODY = Buffer.from("{}");
const SIG = "stripe-sig";

// ─── Tests ────────────────────────────────────────────────────────────────────

// Common setup: reset mocks and set required env vars before every test.
// The "prerequisites" suite overrides env vars inside its own test body.
beforeEach(async () => {
  vi.clearAllMocks();
  const db = await import("../db.js");
  vi.mocked(db.hasWebhookEventProcessed).mockResolvedValue(false);
  vi.mocked(db.logActivity).mockResolvedValue(undefined);
  vi.mocked(db.logAutomationAudit).mockResolvedValue(undefined);
  growthRecordRpc.mockResolvedValue({ error: null });
  growthProfileLookup.mockResolvedValue({
    data: { email: "buyer@example.test" },
    error: null,
  });
  const dbMocks = await import("../db.js");
  vi.mocked(dbMocks.setSubscriptionStatusByStripeId).mockResolvedValue(true);
  claimStripeEventMock.mockResolvedValue("claimed");
  // Simulates an independent Stripe read, including expanded line items.
  mockCheckoutRetrieve.mockImplementation(async () => {
    const event = mockConstructEvent.mock.results.at(-1)?.value;
    const source = event?.data?.object ?? {};
    return {
      ...source,
      status: source.status ?? "complete",
      currency: source.currency ?? "usd",
      line_items: source.line_items ?? {
        data: [
          { quantity: 1, price: { id: "price_1TwmD8GqTruSqV8TpAF8dfyA" } },
        ],
        has_more: false,
      },
    };
  });
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  delete process.env.STRIPE_WEBHOOK_AUTHICHAIN_SECRET;
  process.env.STRIPE_SECRET_KEY = "sk_test";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service_role_test";
});

describe("DPP introductory checkout recovery", () => {
  it("quotes the exact $2.99 first-engagement price instead of the standard $299", async () => {
    const { buildCheckoutRecoveryEmail } = await import("./stripe.js");
    const { planById } = await import("../../src/lib/plans.js");
    const session = {
      id: "cs_dpp_intro_expired",
      mode: "payment",
      customer_email: "buyer@example.test",
      metadata: { plan: "dpp_readiness", offer: "dpp_readiness_2026" },
      line_items: {
        data: [{
          price: { id: "price_1UovQpGqTruSqV8TZ6DEwjSI" },
          quantity: 1,
        }],
      },
    } as unknown as Parameters<typeof buildCheckoutRecoveryEmail>[0];
    const message = buildCheckoutRecoveryEmail(
      session,
      planById("dpp_readiness")!,
      "Buyer",
      "https://authichain.com/dpp"
    );
    expect(message.body).toContain("$2.99");
    expect(message.body).not.toContain("$299");
  });
});

describe("handleStripeWebhook — prerequisites", () => {
  it("throws when STRIPE_WEBHOOK_SECRET is not set", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.STRIPE_SECRET_KEY;
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toThrow(
      "STRIPE_WEBHOOK_SECRET not configured"
    );
  });

  it("treats whitespace-only STRIPE_WEBHOOK_SECRET as missing", async () => {
    process.env.STRIPE_WEBHOOK_SECRET = "  \n";
    delete process.env.STRIPE_WEBHOOK_AUTHICHAIN_SECRET;
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toThrow(
      "STRIPE_WEBHOOK_SECRET not configured"
    );
  });
});

describe("handleStripeWebhook — signature verification", () => {
  it("rejects when constructEventAsync cannot verify any candidate secret", async () => {
    mockConstructEvent.mockImplementation(() => {
      throw new Error(
        "No signatures found matching the expected signature for payload."
      );
    });
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toThrow(
      /No signatures found matching the expected signature[\s\S]*STRIPE_WEBHOOK_SECRET=set/
    );
    expect(fulfillDppPaidSession).not.toHaveBeenCalled();
  });

  it("trims wrangler-echo newlines before constructEventAsync", async () => {
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test\n";
    mockConstructEvent.mockReturnValue(
      makeEvent("webhook_endpoint.created", "evt_test_trim", {})
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await handleStripeWebhook(RAW_BODY, SIG);
    expect(mockConstructEvent).toHaveBeenCalledWith("{}", SIG, "whsec_test");
  });
});

describe("handleStripeWebhook — test events", () => {
  it("returns received:true immediately for test verification events", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("webhook_endpoint.created", "evt_test_verify", {})
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
  });
});

describe("handleStripeWebhook — idempotency", () => {
  it("marks duplicate events and skips processing", async () => {
    const { hasWebhookEventProcessed } = await import("../db.js");
    vi.mocked(hasWebhookEventProcessed).mockResolvedValueOnce(true);
    mockConstructEvent.mockReturnValue(
      makeEvent("customer.subscription.created", "evt_001", {})
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.duplicate).toBe(true);
    expect(result.received).toBe(true);
    expect(recordStripeWebhookDelivery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_001",
        eventType: "customer.subscription.created",
        status: "duplicate",
        httpStatus: 200,
      })
    );
  });
});

describe("handleStripeWebhook — subscription events", () => {
  beforeEach(() => {
    mockCustomersRetrieve.mockResolvedValue({
      deleted: false,
      metadata: { user_id: "42" },
    });
  });

  it("handles customer.subscription.created without throwing", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("customer.subscription.created", "evt_sub_001", {
        id: "sub_abc",
        status: "active",
        customer: "cus_123",
        metadata: {},
        items: {
          data: [{ price: { id: "price_starter", unit_amount: 4900 } }],
        },
        current_period_end: Math.floor(Date.now() / 1000) + 2592000,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(result.error).toBeUndefined();
  });

  it("returns a retryable failure when subscription deletion matches no row", async () => {
    const { setSubscriptionStatusByStripeId } = await import("../db.js");
    vi.mocked(setSubscriptionStatusByStripeId).mockResolvedValueOnce(false);
    mockConstructEvent.mockReturnValue(
      makeEvent("customer.subscription.deleted", "evt_sub_del_missing", {
        id: "sub_missing",
        status: "canceled",
        customer: "cus_missing",
        metadata: { user_id: "7" },
        items: { data: [] },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toMatchObject({
      name: "RetryableFulfillmentError",
    });
  });

  it("handles customer.subscription.deleted and cancels subscription", async () => {
    const { setSubscriptionStatusByStripeId } = await import("../db.js");
    mockConstructEvent.mockReturnValue(
      makeEvent("customer.subscription.deleted", "evt_sub_del", {
        id: "sub_del",
        status: "canceled",
        customer: "cus_456",
        metadata: { user_id: "7" },
        items: { data: [] },
        current_period_end: Math.floor(Date.now() / 1000),
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(vi.mocked(setSubscriptionStatusByStripeId)).toHaveBeenCalledWith(
      "sub_del",
      "cancelled",
      expect.any(Date)
    );
  });
});

describe("handleStripeWebhook — invoice events", () => {
  beforeEach(() => {
    mockCustomersRetrieve.mockResolvedValue({
      deleted: false,
      metadata: { user_id: "5" },
    });
  });

  it("invoice.payment_succeeded records revenue", async () => {
    const { recordRevenue } = await import("../db.js");
    mockConstructEvent.mockReturnValue(
      makeEvent("invoice.payment_succeeded", "evt_inv_ok", {
        id: "in_001",
        customer: "cus_abc",
        subscription: "sub_001",
        amount_paid: 4900,
        currency: "usd",
        lines: { data: [{ price: { id: "price_starter_monthly" } }] },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(vi.mocked(recordRevenue)).toHaveBeenCalledWith(
      expect.objectContaining({ source: "stripe", amount: "49.00" })
    );
  });

  it("does not record invoice revenue when the subscription update matches no row", async () => {
    const { setSubscriptionStatusByStripeId, recordRevenue } =
      await import("../db.js");
    vi.mocked(setSubscriptionStatusByStripeId).mockResolvedValueOnce(false);
    mockConstructEvent.mockReturnValue(
      makeEvent("invoice.paid", "evt_inv_paid_missing_sub", {
        id: "in_paid_missing_sub",
        customer: "cus_abc",
        subscription: "sub_missing",
        amount_paid: 4900,
        currency: "usd",
        lines: { data: [{ price: { id: "price_starter_monthly" } }] },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toMatchObject({
      name: "RetryableFulfillmentError",
    });
    expect(recordRevenue).not.toHaveBeenCalled();
  });

  it("invoice.payment_failed sets subscription to past_due and notifies user", async () => {
    const {
      setSubscriptionStatusByStripeId,
      createSystemNotification,
      getSubscriptionByStripeSubscriptionId,
    } = await import("../db.js");
    vi.mocked(getSubscriptionByStripeSubscriptionId).mockResolvedValueOnce({
      userId: 99,
    } as any);
    mockConstructEvent.mockReturnValue(
      makeEvent("invoice.payment_failed", "evt_inv_fail", {
        id: "in_fail_001",
        customer: "cus_abc",
        subscription: "sub_001",
        amount_paid: 0,
        currency: "usd",
        lines: { data: [] },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(vi.mocked(setSubscriptionStatusByStripeId)).toHaveBeenCalledWith(
      "sub_001",
      "past_due"
    );
    expect(vi.mocked(createSystemNotification)).toHaveBeenCalledWith(
      99,
      "Payment Failed",
      expect.any(String),
      "alert",
      "/subscriptions"
    );
  });

  it("does not notify or acknowledge a failed invoice when status matches no row", async () => {
    const { setSubscriptionStatusByStripeId, createSystemNotification } =
      await import("../db.js");
    vi.mocked(setSubscriptionStatusByStripeId).mockResolvedValueOnce(false);
    mockConstructEvent.mockReturnValue(
      makeEvent("invoice.payment_failed", "evt_inv_fail_missing_sub", {
        id: "in_fail_missing_sub",
        customer: "cus_abc",
        subscription: "sub_missing",
        amount_paid: 0,
        currency: "usd",
        lines: { data: [] },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toMatchObject({
      name: "RetryableFulfillmentError",
    });
    expect(createSystemNotification).not.toHaveBeenCalled();
  });
});

describe("handleStripeWebhook — checkout.session.completed", () => {
  it("subscription mode logs audit without throwing", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_checkout_001", {
        id: "cs_test_001",
        mode: "subscription",
        payment_status: "paid",
        customer: "cus_789",
        subscription: "sub_new",
        metadata: { user_id: "10", plan: "professional" },
        amount_total: 19900,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
  });

  it("one_time_service mode calls handleServiceOrderPayment", async () => {
    const { handleServiceOrderPayment } =
      await import("../services/order-payment-handler.js");
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_service_001", {
        id: "cs_service_001",
        mode: "payment",
        payment_status: "paid",
        payment_intent: "pi_service_001",
        customer: "cus_svc",
        metadata: { user_id: "20", type: "one_time_service" },
        amount_total: 49900,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(vi.mocked(handleServiceOrderPayment)).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "cs_service_001",
        payment_intent: "pi_service_001",
      })
    );
  });

  it("does not provision a plan for a certificate fee priced like Starter ($29)", async () => {
    provisionPurchase.mockClear();
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_cert_fee_001", {
        id: "cs_cert_fee_001",
        mode: "payment",
        payment_status: "paid",
        amount_total: 2900,
        livemode: true,
        currency: "usd",
        customer_details: { email: "buyer@example.com" },
        metadata: {
          user_id: "30",
          kind: "evidence",
          certificateNumber: "AC-1",
        },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(provisionPurchase).not.toHaveBeenCalled();
  });

  it("fulfills a paid DPP session even when Drizzle DATABASE_URL is missing", async () => {
    const { hasWebhookEventProcessed, logActivity, logAutomationAudit } =
      await import("../db.js");
    vi.mocked(hasWebhookEventProcessed).mockRejectedValue(
      new Error("DATABASE_URL environment variable is not set")
    );
    vi.mocked(logActivity).mockRejectedValue(
      new Error("DATABASE_URL environment variable is not set")
    );
    vi.mocked(logAutomationAudit).mockRejectedValue(
      new Error("DATABASE_URL environment variable is not set")
    );
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_dpp_edge", {
        id: "cs_live_smoke_check",
        mode: "payment",
        payment_status: "paid",
        status: "complete",
        amount_total: 29900,
        currency: "usd",
        customer_details: { email: "authichain@gmail.com" },
        client_reference_id: "smoke_check_1789786486",
        metadata: {
          offer: "dpp_readiness_2026",
          plan: "dpp_readiness",
          visit_id: "smoke_check_1789786486",
        },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(result.handled).toBe(true);
    expect(mockCheckoutRetrieve).toHaveBeenCalledWith("cs_live_smoke_check", {
      expand: ["line_items"],
    });
    expect(fulfillDppPaidSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "cs_live_smoke_check" }),
      "price_1TwmD8GqTruSqV8TpAF8dfyA"
    );
  });

  it("fulfills a $0 DPP-SMOKE checkout.session.completed (is_demo)", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_dpp_zero", {
        id: "cs_live_a1y4Tu_smoke",
        mode: "payment",
        payment_status: "paid",
        amount_total: 0,
        customer_details: { email: "authichain@gmail.com" },
        client_reference_id: "smoke_check_1789786486",
        metadata: {
          offer: "dpp_readiness_2026",
          plan: "dpp_readiness",
          visit_id: "smoke_check_1789786486",
          is_demo: "true",
          promo: "DPP-SMOKE-E2E",
        },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(fulfillDppPaidSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: "cs_live_a1y4Tu_smoke",
        amount_total: 0,
      }),
      "price_1TwmD8GqTruSqV8TpAF8dfyA"
    );
  });

  it("recognizes the live $299 Payment Link with no metadata and fetches the real Stripe price", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_dpp_link", {
        id: "cs_live_dpp_link",
        mode: "payment",
        status: "complete",
        payment_status: "paid",
        amount_total: 29900,
        currency: "usd",
        metadata: {},
        payment_link: "plink_1UNd1FGqTruSqV8TWahMUQ3l",
        customer_details: { email: "buyer@example.com" },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(mockCheckoutRetrieve).toHaveBeenCalledWith("cs_live_dpp_link", {
      expand: ["line_items"],
    });
    expect(fulfillDppPaidSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "cs_live_dpp_link" }),
      "price_1TwmD8GqTruSqV8TpAF8dfyA"
    );
  });

  it("retries a DPP checkout when its Stripe proof cannot be fetched", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_dpp_proof_down", {
        id: "cs_live_dpp_proof_down",
        mode: "payment",
        status: "complete",
        payment_status: "paid",
        amount_total: 29900,
        metadata: { plan: "dpp_readiness" },
      })
    );
    mockCheckoutRetrieve.mockRejectedValueOnce(
      new Error("Stripe read unavailable")
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toThrow(
      /Stripe read unavailable/
    );
    expect(fulfillDppPaidSession).not.toHaveBeenCalled();
  });
  it("does not fulfill checkout.session.completed until payment_status is paid", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_dpp_unpaid", {
        id: "cs_async_pending",
        mode: "payment",
        payment_status: "unpaid",
        amount_total: 29900,
        metadata: {
          offer: "dpp_readiness_2026",
          plan: "dpp_readiness",
          visit_id: "dpp_async_1",
        },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(fulfillDppPaidSession).not.toHaveBeenCalled();
  });

  it("provisions live $29/$99 catalogue credits from plans.ts", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_starter_pack", {
        id: "cs_starter_pack",
        mode: "payment",
        payment_status: "paid",
        amount_total: 2900,
        currency: "usd",
        livemode: true,
        customer: "cus_pack",
        customer_details: { email: "buyer@example.com" },
        metadata: { brand: "authichain" },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(provisionPurchase).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        plan: "starter",
        email: "buyer@example.com",
        sessionId: "cs_starter_pack",
      })
    );
    expect(growthRecordRpc).toHaveBeenCalledWith(
      "growth_record_event_idempotent",
      expect.objectContaining({
        p_event: "purchase_starter_succeeded",
        p_loop: "loop_03_qron_starter",
        p_sku: "starter",
        p_email_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
        p_idempotency_key: expect.stringMatching(/^[a-f0-9]{64}$/),
      })
    );
    expect(fulfillDppPaidSession).not.toHaveBeenCalled();
  });

  it("resolves an authenticated buyer email from profiles before founder classification", async () => {
    growthProfileLookup.mockResolvedValueOnce({
      data: { email: "undone.k@gmail.com" },
      error: null,
    });
    const session = {
      id: "cs_starter_profile_email",
      mode: "payment",
      payment_status: "paid",
      amount_total: 2900,
      currency: "usd",
      livemode: true,
      customer_details: null,
      customer_email: null,
      metadata: { plan: "starter", user_id: "profile-user-7" },
    };
    mockConstructEvent.mockReturnValue(
      makeEvent(
        "checkout.session.completed",
        "evt_starter_profile_email",
        session
      )
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result).toMatchObject({ received: true, handled: true });
    expect(growthProfileLookup).toHaveBeenCalledTimes(1);
    const { hashEmail } = await import("../../src/lib/growth/emit");
    expect(growthRecordRpc).toHaveBeenCalledWith(
      "growth_record_event_idempotent",
      expect.objectContaining({
        p_event: "purchase_starter_succeeded",
        p_founder: true,
        p_email_hash: await hashEmail("undone.k@gmail.com"),
      })
    );
  });

  it("persists a hold and omits purchase-success when an authenticated profile has no email", async () => {
    growthProfileLookup.mockResolvedValueOnce({
      data: { email: null },
      error: null,
    });
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_starter_no_profile_email", {
        id: "cs_starter_no_profile_email",
        mode: "payment",
        payment_status: "paid",
        amount_total: 2900,
        currency: "usd",
        livemode: true,
        customer_details: null,
        customer_email: null,
        metadata: { plan: "starter", user_id: "profile-user-8" },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result).toMatchObject({
      received: true,
      handled: false,
      reconciliationRequired: true,
    });
    expect(recordStripeWebhookDelivery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        status: "reconciliation_required",
        error: "paid_starter_growth_identity_missing",
      })
    );
    expect(growthRecordRpc).not.toHaveBeenCalled();
  });

  it("retries a failed Starter growth write after the idempotent catalog grant", async () => {
    const session = {
      id: "Cs_Starter_Growth_Retry",
      mode: "payment",
      payment_status: "paid",
      amount_total: 2900,
      currency: "usd",
      livemode: true,
      customer_details: { email: "buyer@example.test" },
      metadata: { plan: "starter" },
    };
    mockConstructEvent.mockReturnValue(
      makeEvent(
        "checkout.session.completed",
        "evt_starter_growth_retry",
        session
      )
    );
    growthRecordRpc.mockResolvedValueOnce({
      error: { message: "temporary growth RPC outage" },
    });

    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toMatchObject({
      name: "RetryableFulfillmentError",
    });
    expect(provisionPurchase).toHaveBeenCalledTimes(1);
    expect(growthRecordRpc).toHaveBeenCalledTimes(1);

    const firstArgs = growthRecordRpc.mock.calls[0]?.[1];
    const { hashEmail } = await import("../../src/lib/growth/emit");
    expect(firstArgs).toMatchObject({
      p_event: "purchase_starter_succeeded",
      p_idempotency_key: await hashEmail(session.id),
    });

    // Stripe may retry an already-claimed event. Provisioning uses the same
    // Checkout Session ID as its receipt, and the growth RPC uses the same
    // deterministic idempotency key, so neither operation duplicates.
    claimStripeEventMock.mockResolvedValueOnce("duplicate");
    const recovered = await handleStripeWebhook(RAW_BODY, SIG);
    expect(recovered).toMatchObject({
      received: true,
      duplicate: true,
      handled: true,
    });
    expect(provisionPurchase).toHaveBeenCalledTimes(2);
    expect(provisionPurchase.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ sessionId: session.id, plan: "starter" })
    );
    expect(provisionPurchase.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({ sessionId: session.id, plan: "starter" })
    );
    expect(growthRecordRpc).toHaveBeenCalledTimes(2);
    expect(growthRecordRpc.mock.calls[1]?.[1]).toMatchObject({
      p_event: "purchase_starter_succeeded",
      p_idempotency_key: firstArgs?.p_idempotency_key,
    });
  });

  it("replays an idempotent Starter grant after an earlier paid webhook fails", async () => {
    const session = {
      id: "cs_starter_catalog_recovery",
      mode: "payment",
      payment_status: "paid",
      amount_total: 2900,
      currency: "usd",
      livemode: true,
      customer_details: { email: "buyer@example.test" },
      metadata: { plan: "starter" },
    };
    mockConstructEvent.mockReturnValue(
      makeEvent(
        "checkout.session.completed",
        "evt_starter_catalog_recovery",
        session
      )
    );
    provisionPurchase
      .mockResolvedValueOnce({
        status: "upsert_failed",
        error: "transient entitlement store failure",
      })
      .mockResolvedValueOnce({
        status: "provisioned",
        profileId: "prof_starter_recovered",
      });
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toMatchObject({
      name: "RetryableFulfillmentError",
    });
    expect(provisionPurchase).toHaveBeenCalledTimes(1);
    expect(growthRecordRpc).not.toHaveBeenCalled();

    // Even when the Stripe event is already claimed, replaying the same
    // Checkout Session must recover via provisionPurchase's session-id guard.
    claimStripeEventMock.mockResolvedValueOnce("duplicate");
    const recovered = await handleStripeWebhook(RAW_BODY, SIG);
    expect(recovered).toMatchObject({
      received: true,
      duplicate: true,
      handled: true,
    });
    expect(provisionPurchase).toHaveBeenCalledTimes(2);
    expect(provisionPurchase.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ sessionId: session.id, plan: "starter" })
    );
    expect(provisionPurchase.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({ sessionId: session.id, plan: "starter" })
    );
    expect(recordStripeWebhookDelivery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "success", httpStatus: 200 })
    );
    expect(growthRecordRpc).toHaveBeenCalledTimes(1);
  });

  it("fails closed if a recognized paid catalog checkout has no entitlement store", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_paid_no_catalog_store", {
        id: "cs_paid_no_catalog_store",
        mode: "payment",
        payment_status: "paid",
        amount_total: 2900,
        currency: "usd",
        livemode: true,
        customer_details: { email: "buyer@example.test" },
        metadata: { plan: "starter" },
      })
    );
    const savedUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const savedFallback = process.env.SUPABASE_URL;
    const savedKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      const { handleStripeWebhook } = await import("./stripe.js");
      await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toMatchObject({
        name: "RetryableFulfillmentError",
      });
      expect(provisionPurchase).not.toHaveBeenCalled();
      // With no Supabase configuration the delivery logger receives a null
      // client. The handler still fails closed; no delivery row can persist.
      expect(recordStripeWebhookDelivery).toHaveBeenLastCalledWith(
        null,
        expect.objectContaining({ status: "error", httpStatus: 500 })
      );
    } finally {
      if (savedUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = savedUrl;
      if (savedFallback === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = savedFallback;
      if (savedKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = savedKey;
    }
  });

  it("does not grant unpaid or demo catalog credits on a duplicate delivery", async () => {
    const { handleStripeWebhook } = await import("./stripe.js");
    for (const [kind, overrides] of [
      ["unpaid", { payment_status: "unpaid" }],
      ["demo", { metadata: { plan: "starter", is_demo: "true" } }],
    ] as const) {
      claimStripeEventMock.mockResolvedValueOnce("duplicate");
      mockConstructEvent.mockReturnValue(
        makeEvent(
          "checkout.session.completed",
          `evt_catalog_duplicate_${kind}`,
          {
            id: `cs_catalog_duplicate_${kind}`,
            mode: "payment",
            payment_status: "paid",
            amount_total: 2900,
            customer_details: { email: "buyer@example.test" },
            metadata: { plan: "starter" },
            ...overrides,
          }
        )
      );
      const result = await handleStripeWebhook(RAW_BODY, SIG);
      expect(result).toMatchObject({ duplicate: true, handled: false });
    }
    expect(provisionPurchase).not.toHaveBeenCalled();
    expect(growthRecordRpc).not.toHaveBeenCalled();
  });

  it("returns a retryable failure when Starter growth recording fails", async () => {
    growthRecordRpc.mockResolvedValue({
      error: { message: "growth store unavailable" },
    });
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_starter_growth_down", {
        id: "cs_starter_growth_down",
        mode: "payment",
        payment_status: "paid",
        amount_total: 2900,
        customer_details: { email: "buyer@example.com" },
        metadata: { plan: "starter" },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toMatchObject({
      name: "RetryableFulfillmentError",
    });
    expect(growthRecordRpc).toHaveBeenCalledWith(
      "growth_record_event_idempotent",
      expect.objectContaining({ p_event: "purchase_starter_succeeded" })
    );
    expect(recordStripeWebhookDelivery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "error", httpStatus: 500 })
    );
  });

  it("uses a stable session key when a Starter purchase webhook is retried", async () => {
    const session = {
      id: "cs_starter_retry",
      mode: "payment",
      payment_status: "paid",
      amount_total: 2900,
      customer_details: { email: "buyer@example.com" },
      metadata: { plan: "starter" },
    };
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_starter_retry", session)
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await handleStripeWebhook(RAW_BODY, SIG);
    const firstKey = growthRecordRpc.mock.calls[0]?.[1]?.p_idempotency_key;

    mockConstructEvent.mockReturnValue(
      makeEvent(
        "checkout.session.async_payment_succeeded",
        "evt_starter_retry_paid",
        session
      )
    );
    await handleStripeWebhook(RAW_BODY, SIG);

    expect(firstKey).toMatch(/^[a-f0-9]{64}$/);
    expect(growthRecordRpc.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({
        p_event: "purchase_starter_succeeded",
        p_idempotency_key: firstKey,
      })
    );
  });

  it("does not classify recurring subscriptions as Starter checkouts by amount", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.expired", "evt_starter_subscription", {
        id: "cs_starter_subscription",
        mode: "subscription",
        customer_email: "buyer@example.com",
        amount_total: 2900,
        metadata: { plan: "starter" },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(growthRecordRpc).not.toHaveBeenCalled();
  });

  it("fulfills checkout.session.async_payment_succeeded for delayed wallets", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.async_payment_succeeded", "evt_dpp_async", {
        id: "cs_async_paid",
        mode: "payment",
        payment_status: "paid",
        amount_total: 29900,
        metadata: {
          offer: "dpp_readiness_2026",
          plan: "dpp_readiness",
          visit_id: "dpp_async_1",
          stripe_price_id: "price_1TwmD8GqTruSqV8TpAF8dfyA",
        },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(fulfillDppPaidSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "cs_async_paid" }),
      "price_1TwmD8GqTruSqV8TpAF8dfyA"
    );
  });

  it("replays DPP fulfill when Drizzle already marked the event processed", async () => {
    const { hasWebhookEventProcessed, upsertStripeSubscription } =
      await import("../db.js");
    vi.mocked(hasWebhookEventProcessed).mockResolvedValue(true);
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_dpp_replay", {
        id: "cs_live_a1y4Tu_replay",
        mode: "payment",
        payment_status: "paid",
        amount_total: 0,
        customer_details: { email: "authichain@gmail.com" },
        client_reference_id: "smoke_check_1789786486",
        metadata: {
          offer: "dpp_readiness_2026",
          plan: "dpp_readiness",
          visit_id: "smoke_check_1789786486",
          is_demo: "true",
          promo: "DPP-SMOKE-E2E",
        },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.duplicate).toBe(true);
    expect(result.handled).toBe(true);
    expect(fulfillDppPaidSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "cs_live_a1y4Tu_replay" }),
      "price_1TwmD8GqTruSqV8TpAF8dfyA"
    );
    expect(vi.mocked(upsertStripeSubscription)).not.toHaveBeenCalled();
    expect(recordStripeWebhookDelivery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_dpp_replay",
        sessionId: "cs_live_a1y4Tu_replay",
        status: "received",
      })
    );
    expect(recordStripeWebhookDelivery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_dpp_replay",
        sessionId: "cs_live_a1y4Tu_replay",
        status: "success",
        httpStatus: 200,
      })
    );
  });

  it("persists stripe_events received then success for a paid $0 DPP session", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_dpp_log", {
        id: "cs_live_a1y4Tu_log",
        mode: "payment",
        payment_status: "paid",
        amount_total: 0,
        metadata: {
          offer: "dpp_readiness_2026",
          plan: "dpp_readiness",
          visit_id: "smoke_check_1789786486",
          promo: "DPP-SMOKE-E2E",
        },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await handleStripeWebhook(RAW_BODY, SIG);
    expect(
      recordStripeWebhookDelivery.mock.calls.map(c => c[1].status)
    ).toEqual(["received", "success"]);
    expect(recordStripeWebhookDelivery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_dpp_log",
        eventType: "checkout.session.completed",
        sessionId: "cs_live_a1y4Tu_log",
        status: "success",
        httpStatus: 200,
      })
    );
  });

  it("persists stripe_events error when DPP fulfill throws", async () => {
    fulfillDppPaidSession.mockRejectedValueOnce(new Error("supabase down"));
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_dpp_fail", {
        id: "cs_live_a1y4Tu_fail",
        mode: "payment",
        payment_status: "paid",
        amount_total: 0,
        metadata: {
          offer: "dpp_readiness_2026",
          plan: "dpp_readiness",
          visit_id: "smoke_check_1789786486",
        },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toThrow(
      "supabase down"
    );
    expect(recordStripeWebhookDelivery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_dpp_fail",
        sessionId: "cs_live_a1y4Tu_fail",
        status: "error",
        httpStatus: 500,
        error: "supabase down",
      })
    );
  });
});

describe("handleStripeWebhook — checkout.session.expired (abandoned cart)", () => {
  it("sends recovery email when customer_email is present", async () => {
    const { sendEmail } = await import("../email-service.js");
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.expired", "evt_expired_001", {
        id: "cs_expired_001",
        mode: "payment",
        customer_email: "lost@example.com",
        metadata: { user_id: "30", plan: "starter", customer_name: "Alex" },
        amount_total: 2900,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(growthRecordRpc).toHaveBeenCalledWith(
      "growth_record_event_idempotent",
      expect.objectContaining({
        p_event: "checkout_abandoned",
        p_loop: "loop_03_qron_starter",
        p_sku: "starter",
        p_email_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
        p_idempotency_key: expect.stringMatching(/^[a-f0-9]{64}$/),
      })
    );
    expect(vi.mocked(sendEmail)).toHaveBeenCalledWith(
      expect.objectContaining({ to: "lost@example.com" })
    );
  });

  it("still sends the recovery email when the audit write fails (no DATABASE_URL on the apex Worker)", async () => {
    const { sendEmail } = await import("../email-service.js");
    const { logAutomationAudit } = await import("../db.js");
    vi.mocked(logAutomationAudit).mockRejectedValue(
      new Error("DATABASE_URL environment variable is not set")
    );
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.expired", "evt_expired_nodb", {
        id: "cs_expired_nodb",
        mode: "payment",
        customer_email: "lost2@example.com",
        metadata: { plan: "starter" },
        amount_total: 2900,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    const call = vi.mocked(sendEmail).mock.calls.at(-1)?.[0] as {
      to: string;
      body: string;
    };
    expect(call.to).toBe("lost2@example.com");
    // No discount code is promised unless it exists in Stripe.
    expect(call.body).not.toMatch(/COMEBACK20/);
    vi.mocked(logAutomationAudit).mockResolvedValue(undefined);
  });

  it("does not send email when no customer_email", async () => {
    const { sendEmail } = await import("../email-service.js");
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.expired", "evt_expired_002", {
        id: "cs_expired_002",
        metadata: { plan: "starter" },
        amount_total: 4900,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
  });

  it("logs after_expiration.recovery.url when present", async () => {
    const { logAutomationAudit } = await import("../db.js");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.expired", "evt_expired_003", {
        id: "cs_expired_003",
        customer_details: { email: "lost@example.com" },
        after_expiration: {
          recovery: { url: "https://buy.stripe.com/r/recover_test" },
        },
        metadata: { plan: "dpp_readiness" },
        amount_total: 29900,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(logAutomationAudit).toHaveBeenCalledWith(
      "checkout_abandoned",
      expect.objectContaining({
        recoveryUrl: "https://buy.stripe.com/r/recover_test",
        email: "lost@example.com",
      }),
      undefined
    );
    expect(log.mock.calls.flat().join("\n")).toContain(
      "https://buy.stripe.com/r/recover_test"
    );
    log.mockRestore();
  });
});

describe("plan detection (via subscription amounts)", () => {
  beforeEach(() => {
    mockCustomersRetrieve.mockResolvedValue({
      deleted: false,
      metadata: { user_id: "1" },
    });
  });

  const cases: Array<{
    priceId: string;
    amount: number;
    expectedPlan: string;
  }> = [
    { priceId: "price_starter_monthly", amount: 4900, expectedPlan: "starter" },
    {
      priceId: "price_professional_monthly",
      amount: 19900,
      expectedPlan: "professional",
    },
    {
      priceId: "price_enterprise_annual",
      amount: 95880,
      expectedPlan: "enterprise",
    },
  ];

  it("does not upsert a B2B starter row for a live Farm Plan subscription", async () => {
    const { upsertStripeSubscription, logAutomationAudit } =
      await import("../db.js");
    const { planByStripePriceId } = await import("../../src/lib/plans.js");
    const farm = planByStripePriceId("price_1UHjJWGqTruSqV8TePctYzO5");
    expect(farm?.id).toBe("strainchain_farm");
    mockConstructEvent.mockReturnValue(
      makeEvent("customer.subscription.created", "evt_farm_plan", {
        id: "sub_farm",
        status: "active",
        customer: "cus_farm",
        metadata: { user_id: "1" },
        items: {
          data: [
            {
              price: {
                id: "price_1UHjJWGqTruSqV8TePctYzO5",
                unit_amount: 14_900,
              },
            },
          ],
        },
        current_period_end: Math.floor(Date.now() / 1000) + 2592000,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await handleStripeWebhook(RAW_BODY, SIG);
    expect(vi.mocked(upsertStripeSubscription)).not.toHaveBeenCalled();
    expect(vi.mocked(logAutomationAudit)).toHaveBeenCalledWith(
      "billing_subscription_created",
      expect.objectContaining({
        plan: "strainchain_farm",
        catalogue: true,
      })
    );
  });

  for (const { priceId, amount, expectedPlan } of cases) {
    it(`detects plan '${expectedPlan}' from priceId '${priceId}'`, async () => {
      const { upsertStripeSubscription } = await import("../db.js");
      mockConstructEvent.mockReturnValue(
        makeEvent("customer.subscription.created", `evt_plan_${expectedPlan}`, {
          id: `sub_${expectedPlan}`,
          status: "active",
          customer: "cus_plan",
          metadata: { user_id: "1" },
          items: { data: [{ price: { id: priceId, unit_amount: amount } }] },
          current_period_end: Math.floor(Date.now() / 1000) + 2592000,
        })
      );
      const { handleStripeWebhook } = await import("./stripe.js");
      await handleStripeWebhook(RAW_BODY, SIG);
      expect(vi.mocked(upsertStripeSubscription)).toHaveBeenCalledWith(
        expect.objectContaining({ plan: expectedPlan })
      );
    });
  }
});

describe("handleStripeWebhook — fulfillment collision guard ($299 recurring vs one-time DPP)", () => {
  // A $299/mo subscription Checkout Session carries no PLANS price ID and no
  // metadata.plan. Without the guard, planByAmountCents(29900) resolves it to
  // the one-time dpp_readiness plan and grants DPP credits for a subscription.
  // No Stripe price may be invented to fix this — the misfulfillment is
  // blocked instead.
  it("recurring $299/mo checkout with no PLANS price ID does NOT provision dpp_readiness", async () => {
    const { logAutomationAudit } = await import("../db.js");
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_collision_sub", {
        id: "cs_collision_sub",
        mode: "subscription",
        payment_status: "paid",
        amount_total: 29900,
        customer: "cus_collision",
        subscription: "sub_collision",
        customer_details: { email: "founder@example.com" },
        metadata: {},
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(fulfillDppPaidSession).not.toHaveBeenCalled();
    expect(provisionPurchase).not.toHaveBeenCalled();
    expect(vi.mocked(logAutomationAudit)).toHaveBeenCalledWith(
      "billing_unfulfillable_subscription",
      expect.objectContaining({ stripeSessionId: "cs_collision_sub" }),
      undefined
    );
  });

  it("recurring $299/mo invoice-billed subscription never reaches the DPP grant path", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_collision_sub2", {
        id: "cs_collision_sub2",
        mode: "subscription",
        payment_status: "paid",
        amount_total: 29900,
        customer: "cus_collision2",
        subscription: "sub_collision2",
        customer_details: { email: "founder2@example.com" },
        metadata: {
          // Even a metadata claim on the DPP offer must not grant DPP
          // credits for a subscription-mode session.
          offer: "dpp_readiness_2026",
          plan: "dpp_readiness",
        },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(fulfillDppPaidSession).not.toHaveBeenCalled();
  });

  it("one-time $299 DPP checkout with the correct price ID still provisions", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_dpp_legit", {
        id: "cs_dpp_legit",
        mode: "payment",
        payment_status: "paid",
        amount_total: 29900,
        customer: "cus_legit",
        customer_details: { email: "buyer@example.com" },
        metadata: {
          offer: "dpp_readiness_2026",
          plan: "dpp_readiness",
          visit_id: "v_legit_1",
          stripe_price_id: "price_1TwmD8GqTruSqV8TpAF8dfyA",
        },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(fulfillDppPaidSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "cs_dpp_legit" }),
      "price_1TwmD8GqTruSqV8TpAF8dfyA"
    );
  });
});

describe("handleStripeWebhook — affiliate accrual", () => {
  it("credits the affiliate on a paid checkout carrying affiliate_code", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_aff_001", {
        id: "cs_aff_001",
        mode: "payment",
        payment_status: "paid",
        metadata: { affiliate_code: "CUP20" },
        amount_total: 4900,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await handleStripeWebhook(RAW_BODY, SIG);
    expect(accrueAffiliateCommission).toHaveBeenCalledWith(expect.anything(), {
      affiliateCode: "CUP20",
      amountCents: 4900,
      conversion: true,
      eventId: "evt_aff_001",
    });
  });

  it("does not credit an unpaid (async) checkout", async () => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_aff_002", {
        id: "cs_aff_002",
        mode: "payment",
        payment_status: "unpaid",
        metadata: { affiliate_code: "CUP20" },
        amount_total: 4900,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await handleStripeWebhook(RAW_BODY, SIG);
    expect(accrueAffiliateCommission).not.toHaveBeenCalled();
  });

  it("credits renewals once, from invoice.paid only", async () => {
    const invoice = {
      id: "in_aff_001",
      billing_reason: "subscription_cycle",
      amount_paid: 19900,
      currency: "usd",
      parent: {
        subscription_details: { metadata: { affiliate_code: "CUP20" } },
      },
      lines: { data: [] },
    };
    const { handleStripeWebhook } = await import("./stripe.js");

    mockConstructEvent.mockReturnValue(
      makeEvent("invoice.payment_succeeded", "evt_aff_003", invoice)
    );
    await handleStripeWebhook(RAW_BODY, SIG);
    expect(accrueAffiliateCommission).not.toHaveBeenCalled();

    mockConstructEvent.mockReturnValue(
      makeEvent("invoice.paid", "evt_aff_004", invoice)
    );
    await handleStripeWebhook(RAW_BODY, SIG);
    expect(accrueAffiliateCommission).toHaveBeenCalledWith(expect.anything(), {
      affiliateCode: "CUP20",
      amountCents: 19900,
      conversion: false,
      eventId: "evt_aff_004",
    });
  });
});

// ─── CFD-251 F3 / F2: recovery email template + honest "sent" log ────────────

describe("handleStripeWebhook — recovery email for the one-time $299 DPP checkout", () => {
  it("uses the DPP template with the one-time $299 price and no monthly Starter copy", async () => {
    const { sendEmail } = await import("../email-service.js");
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.expired", "evt_expired_dpp", {
        id: "cs_expired_dpp",
        mode: "payment",
        customer_email: "dpp@example.com",
        metadata: { plan: "dpp_readiness" },
        amount_total: 29900,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await handleStripeWebhook(RAW_BODY, SIG);
    const call = vi.mocked(sendEmail).mock.calls.at(-1)?.[0] as {
      subject: string;
      body: string;
    };
    expect(call.body).toContain("one-time payment of $299");
    expect(call.body).toContain("not a subscription");
    expect(call.body).not.toMatch(/\/mo\b/);
    expect(call.body).not.toContain("Starter");
    expect(call.subject).not.toContain("Starter");
    expect(call.body).toContain("https://authichain.com/dpp");
  });

  it("detects the DPP checkout by its offer key when plan metadata is absent", async () => {
    const { buildCheckoutRecoveryEmail } = await import("./stripe.js");
    const msg = buildCheckoutRecoveryEmail(
      {
        id: "cs_x",
        mode: "payment",
        amount_total: 29900,
        metadata: { offer: "dpp_readiness_2026" },
      } as never,
      "starter",
      "there",
      "https://example.com/continue"
    );
    expect(msg.template).toBe("dpp_readiness");
    expect(msg.body).not.toMatch(/\/mo\b/);
  });

  it("keeps the monthly template for a Starter checkout", async () => {
    const { buildCheckoutRecoveryEmail } = await import("./stripe.js");
    const msg = buildCheckoutRecoveryEmail(
      {
        id: "cs_y",
        mode: "payment",
        amount_total: 2900,
        metadata: { plan: "starter" },
      } as never,
      "starter",
      "there",
      "https://example.com/continue"
    );
    expect(msg.template).toBe("subscription");
    expect(msg.body).toContain("/mo");
  });
});

describe("handleStripeWebhook — recovery email logging (F2)", () => {
  it("logs FAILED with the status, not 'sent', when sendEmail did not send", async () => {
    const { sendEmail } = await import("../email-service.js");
    vi.mocked(sendEmail).mockResolvedValueOnce({
      status: "skipped",
      reason: "gmail_send_failed:403:forbidden dpp@example.com",
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.expired", "evt_expired_fail", {
        id: "cs_expired_fail",
        mode: "payment",
        customer_email: "dpp@example.com",
        metadata: { plan: "starter" },
        amount_total: 2900,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await handleStripeWebhook(RAW_BODY, SIG);
    const logged = log.mock.calls.flat().join("\n");
    const warned = warn.mock.calls.flat().join("\n");
    expect(logged).not.toContain("recovery email sent");
    expect(warned).toContain(
      "recovery email FAILED (status=skipped reason=gmail_send_failed:403"
    );
    expect(warned + logged).not.toContain("dpp@example.com");
    expect(warned + logged).not.toContain("d***@example.com");
    log.mockRestore();
    warn.mockRestore();
  });

  it("logs FAILED when sendEmail throws", async () => {
    const { sendEmail } = await import("../email-service.js");
    vi.mocked(sendEmail).mockRejectedValueOnce(new TypeError("network"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.expired", "evt_expired_throw", {
        id: "cs_expired_throw",
        mode: "payment",
        customer_email: "x@example.com",
        metadata: { plan: "starter" },
        amount_total: 2900,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result.received).toBe(true);
    expect(warn.mock.calls.flat().join("\n")).toContain(
      "recovery email FAILED (status=error reason=TypeError"
    );
    warn.mockRestore();
  });

  it("logs 'sent' only when the provider accepted it", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.expired", "evt_expired_ok", {
        id: "cs_expired_ok",
        mode: "payment",
        customer_email: "ok@example.com",
        metadata: { plan: "starter" },
        amount_total: 2900,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await handleStripeWebhook(RAW_BODY, SIG);
    expect(log.mock.calls.flat().join("\n")).toContain(
      "Checkout recovery email sent (template=subscription)"
    );
    log.mockRestore();
  });
});

// ─── CFD-251 F1: stripe_events claim when Drizzle/DATABASE_URL is absent ─────

describe("handleStripeWebhook — once-only claim in stripe_events (no DATABASE_URL)", () => {
  it("processes the first delivery and skips the second as a duplicate", async () => {
    // Exercise the real claim against the fake stripe_events table.
    const actualClaim = await vi.importActual<
      typeof import("../../src/lib/stripe-webhook-claim")
    >("../../src/lib/stripe-webhook-claim");
    claimStripeEventMock.mockImplementation(actualClaim.claimStripeEvent);
    const { createClient } = await import("@supabase/supabase-js");
    const client = vi.mocked(createClient)("", "") as unknown as {
      from: ReturnType<typeof vi.fn>;
    };
    const ids = new Set<string>();
    client.from.mockImplementation((table: string) => {
      if (table !== "stripe_events") return {};
      return {
        upsert: (row: { event_id: string }) => ({
          select: async () => {
            if (ids.has(row.event_id)) return { data: [], error: null };
            ids.add(row.event_id);
            return { data: [{ event_id: row.event_id }], error: null };
          },
        }),
        update: () => {
          const chain = {
            eq: () => chain,
            or: () => chain,
            select: async () => ({ data: [], error: null }),
          };
          return chain;
        },
      };
    });
    const db = await import("../db.js");
    vi.mocked(db.hasWebhookEventProcessed).mockRejectedValue(
      new Error("DATABASE_URL environment variable is not set")
    );
    const { sendEmail } = await import("../email-service.js");
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.expired", "evt_claim_once", {
        id: "cs_claim_once",
        mode: "payment",
        customer_email: "claim@example.com",
        metadata: { plan: "starter" },
        amount_total: 2900,
      })
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { handleStripeWebhook } = await import("./stripe.js");

    const first = await handleStripeWebhook(RAW_BODY, SIG);
    expect(first.duplicate).toBeUndefined();
    expect(vi.mocked(sendEmail)).toHaveBeenCalledTimes(1);

    const second = await handleStripeWebhook(RAW_BODY, SIG);
    expect(second.duplicate).toBe(true);
    // Claim happens before any email: the retry must not re-send.
    expect(vi.mocked(sendEmail)).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.flat().join("\n")).toContain(
      "Duplicate event ignored: evt_claim_once"
    );
    expect(recordStripeWebhookDelivery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_claim_once",
        status: "duplicate",
      })
    );

    log.mockRestore();
    client.from.mockReset();
    vi.mocked(db.hasWebhookEventProcessed).mockResolvedValue(false);
  });
});

describe("handleStripeWebhook — stripe_events claim fails closed (PM-338)", () => {
  async function setup(eventId: string) {
    const session = {
      id: "cs_claim_down",
      mode: "payment",
      payment_status: "paid",
      amount_total: 29900,
      customer_email: "buyer@example.test",
      metadata: { offer: "dpp_readiness_2026" },
    };
    const event = makeEvent("checkout.session.completed", eventId, session);
    mockConstructEvent.mockReturnValue(event);
    return event;
  }

  it("throws StripeEventClaimUnavailableError (route -> 500) and runs no side effects", async () => {
    await setup("evt_claim_down");
    claimStripeEventMock.mockResolvedValueOnce("unavailable");
    const { handleStripeWebhook } = await import("./stripe.js");
    const { StripeEventClaimUnavailableError } =
      await import("../../src/lib/stripe-webhook-claim");
    const err = await handleStripeWebhook(RAW_BODY, SIG).catch(e => e);
    expect(err).toBeInstanceOf(StripeEventClaimUnavailableError);
    expect(err.httpStatus).toBe(500);
    const { fulfillDppPaidSession } =
      await import("../../src/lib/dpp-fulfill-checkout");
    expect(fulfillDppPaidSession).not.toHaveBeenCalled();
    const { sendEmail } = await import("../email-service.js");
    expect(sendEmail).not.toHaveBeenCalled();
    const { recordStripeWebhookDelivery } =
      await import("../../src/lib/stripe-webhook-log");
    expect(recordStripeWebhookDelivery).not.toHaveBeenCalled();
  });

  it("still lets Stripe dashboard evt_test_ events through", async () => {
    await setup("evt_test_claim_down");
    claimStripeEventMock.mockResolvedValueOnce("unavailable");
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).resolves.toMatchObject({
      received: true,
    });
  });
});

describe("handleStripeWebhook — paid Starter missing-identity hold (#2122)", () => {
  it("durably holds a paid Starter checkout with no buyer identity and does not report a grant", async () => {
    provisionPurchase.mockResolvedValueOnce({
      profileId: null,
      created: false,
      status: "no_identity",
    });
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_starter_missing_identity", {
        id: "cs_starter_missing_identity",
        mode: "payment",
        payment_status: "paid",
        amount_total: 2900,
        currency: "usd",
        livemode: true,
        customer_details: null,
        customer_email: null,
        metadata: { plan: "starter" },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result).toMatchObject({
      received: true,
      handled: false,
      reconciliationRequired: true,
    });
    expect(provisionPurchase).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        email: null,
        userId: null,
        sessionId: "cs_starter_missing_identity",
      })
    );
    expect(recordStripeWebhookDelivery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_starter_missing_identity",
        sessionId: "cs_starter_missing_identity",
        status: "reconciliation_required",
        httpStatus: 200,
        error: "paid_catalog_missing_buyer_identity",
      })
    );
    expect(growthRecordRpc).not.toHaveBeenCalled();

    // A duplicate tries the idempotent grant again, but an unresolved
    // missing identity must still stay held rather than being marked success.
    provisionPurchase.mockResolvedValueOnce({
      profileId: null,
      created: false,
      status: "no_identity",
    });
    claimStripeEventMock.mockResolvedValueOnce("duplicate");
    const duplicate = await handleStripeWebhook(RAW_BODY, SIG);
    expect(duplicate).toMatchObject({
      received: true,
      duplicate: true,
      handled: false,
      reconciliationRequired: true,
    });
    expect(recordStripeWebhookDelivery).toHaveBeenCalledTimes(3);
    expect(recordStripeWebhookDelivery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        status: "reconciliation_required",
        error: "paid_catalog_missing_buyer_identity",
      })
    );
    expect(provisionPurchase).toHaveBeenCalledTimes(2);
  });

  it("does not acknowledge a missing-identity hold when only legacy base columns persist", async () => {
    provisionPurchase.mockResolvedValueOnce({
      profileId: null,
      created: false,
      status: "no_identity",
    });
    recordStripeWebhookDelivery
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true, detail: "base_columns_only" });
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_starter_hold_legacy", {
        id: "cs_starter_hold_legacy",
        mode: "payment",
        payment_status: "paid",
        amount_total: 2900,
        customer_details: null,
        metadata: { plan: "starter" },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toMatchObject({
      name: "RetryableFulfillmentError",
    });
    expect(recordStripeWebhookDelivery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_starter_hold_legacy",
        status: "reconciliation_required",
      })
    );
  });

  it("still returns a retryable failure for a paid Starter profile-write error", async () => {
    provisionPurchase.mockResolvedValueOnce({
      profileId: null,
      created: false,
      status: "upsert_failed",
      error: "profiles update failed",
    });
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_starter_write_failure", {
        id: "cs_starter_write_failure",
        mode: "payment",
        payment_status: "paid",
        amount_total: 2900,
        currency: "usd",
        livemode: true,
        customer_details: { email: "buyer@example.test" },
        metadata: { plan: "starter" },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toMatchObject({
      name: "RetryableFulfillmentError",
    });
    expect(recordStripeWebhookDelivery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_starter_write_failure",
        status: "error",
        httpStatus: 500,
      })
    );
    expect(growthRecordRpc).not.toHaveBeenCalled();
  });
});

describe("handleStripeWebhook — DPP ineligible-settlement hold", () => {
  const refusedGrant = {
    handled: true,
    profileId: null,
    activationEmail: "skipped",
    refused: "ineligible_settlement",
  };
  function discountedEvent(eventId: string) {
    return makeEvent("checkout.session.completed", eventId, {
      id: "cs_dpp_discounted",
      mode: "payment",
      payment_status: "paid",
      status: "complete",
      amount_total: 0,
      currency: "usd",
      customer_details: { email: "buyer@example.test" },
      metadata: { offer: "dpp_readiness_2026", plan: "dpp_readiness" },
    });
  }

  it("persists a reconciliation hold and never reports success for a refused payment", async () => {
    fulfillDppPaidSession.mockResolvedValueOnce(refusedGrant);
    mockConstructEvent.mockReturnValue(discountedEvent("evt_dpp_refused"));
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result).toMatchObject({
      received: true,
      handled: false,
      reconciliationRequired: true,
    });
    expect(recordStripeWebhookDelivery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_dpp_refused",
        sessionId: "cs_dpp_discounted",
        status: "reconciliation_required",
        httpStatus: 200,
        error: "dpp_ineligible_settlement",
      })
    );
    expect(recordStripeWebhookDelivery).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "success" })
    );
    expect(provisionPurchase).not.toHaveBeenCalled();
  });

  it("fails closed and retryable when only legacy base columns persist", async () => {
    fulfillDppPaidSession.mockResolvedValueOnce(refusedGrant);
    recordStripeWebhookDelivery
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true, detail: "base_columns_only" });
    mockConstructEvent.mockReturnValue(
      discountedEvent("evt_dpp_refused_legacy")
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toMatchObject({
      name: "RetryableFulfillmentError",
    });
    expect(provisionPurchase).not.toHaveBeenCalled();
  });

  it("keeps the hold on a replayed duplicate delivery without a false success", async () => {
    fulfillDppPaidSession.mockResolvedValueOnce(refusedGrant);
    claimStripeEventMock.mockResolvedValueOnce("duplicate");
    mockConstructEvent.mockReturnValue(discountedEvent("evt_dpp_refused_dup"));
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result).toMatchObject({
      received: true,
      duplicate: true,
      handled: false,
      reconciliationRequired: true,
    });
    expect(recordStripeWebhookDelivery).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "success" })
    );
  });
});

describe("handleStripeWebhook — Starter amount fallback gate (#1890 parity, edge-router)", () => {
  const base = {
    mode: "payment",
    payment_status: "paid",
    amount_total: 2900,
    amount_subtotal: 2900,
    currency: "usd",
    livemode: true,
    total_details: { amount_discount: 0 },
    customer: "cus_gate",
    customer_details: { email: "gate@example.com" },
    metadata: {},
  };
  const run = async (id: string, over: Record<string, unknown>) => {
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", `evt_${id}`, {
        ...base,
        id: `cs_${id}`,
        ...over,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    return handleStripeWebhook(RAW_BODY, SIG);
  };
  const starterCalls = () =>
    provisionPurchase.mock.calls.filter(
      c => (c[1] as { plan?: string })?.plan === "starter"
    );

  it("paid + livemode + USD + $29 undiscounted grants Starter by amount", async () => {
    await run("gate_ok", {});
    expect(starterCalls().length).toBe(1);
  });

  it.each([
    ["not livemode", { livemode: false }],
    ["unpaid", { payment_status: "unpaid" }],
    ["non-USD", { currency: "eur" }],
    ["wrong amount", { amount_total: 2800, amount_subtotal: 2800 }],
    [
      "discounted to $29",
      { amount_subtotal: 4900, total_details: { amount_discount: 2000 } },
    ],
  ])("%s grants nothing from the amount", async (_l, over) => {
    await run(`gate_${String(_l).replace(/\W+/g, "_")}`, over);
    expect(starterCalls().length).toBe(0);
  });

  it.each([
    ["Starter metadata", { metadata: { plan: "starter" } }, "starter"],
    ["Creator metadata", { metadata: { plan: "creator" } }, "creator"],
    [
      "known Starter price",
      { metadata: { stripe_price_id: "price_1UIoEVGqTruSqV8T61lp48wB" } },
      "starter",
    ],
  ])(
    "paid + amount_total 0 grants catalog credits for a 100%% promo (%s)",
    async (label, over, plan) => {
      await run(`gate_zero_${String(label).replace(/\W+/g, "_")}`, {
        amount_total: 0,
        amount_subtotal: 2900,
        total_details: { amount_discount: 2900 },
        ...over,
      });
      expect(provisionPurchase).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          plan,
          sessionId: `cs_gate_zero_${String(label).replace(/\W+/g, "_")}`,
        })
      );
      expect(growthRecordRpc).not.toHaveBeenCalled();
    }
  );

  it("does not grant catalog credits for a paid demo / is_demo session, including $0", async () => {
    await run("gate_zero_demo", {
      amount_total: 0,
      amount_subtotal: 2900,
      total_details: { amount_discount: 2900 },
      metadata: { plan: "starter", is_demo: "true" },
    });
    await run("gate_paid_demo", {
      amount_total: 2900,
      metadata: { plan: "starter", is_demo: "true" },
    });
    await run("gate_paid_demo_flag", {
      amount_total: 2900,
      metadata: { plan: "starter", demo: "true" },
    });
    expect(provisionPurchase).not.toHaveBeenCalled();
  });

  it("does not grant catalog credits when payment_status is unpaid, including $0", async () => {
    await run("gate_zero_unpaid", {
      payment_status: "unpaid",
      amount_total: 0,
      amount_subtotal: 2900,
      total_details: { amount_discount: 2900 },
      metadata: { plan: "starter" },
    });
    expect(provisionPurchase).not.toHaveBeenCalled();
  });

  it("unknown total with explicit Starter metadata never grants credits", async () => {
    await run("gate_null_total", {
      amount_total: null,
      metadata: { plan: "starter" },
    });
    expect(provisionPurchase).not.toHaveBeenCalled();
  });

  it("explicit metadata.plan=starter still grants in test mode", async () => {
    await run("gate_meta", { livemode: false, metadata: { plan: "starter" } });
    expect(starterCalls().length).toBe(1);
  });
});

describe("service-order webhook retry and product isolation", () => {
  const session = {
    id: "cs_test_service_atomic",
    status: "complete",
    payment_status: "paid",
    mode: "payment",
    payment_intent: "pi_test_service_atomic",
    currency: "usd",
    amount_total: 2900,
    livemode: true,
    customer: "cus_service_atomic",
    customer_details: { email: "buyer@example.test" },
    metadata: { type: "one_time_service", plan: "starter", user_id: "7" },
  };

  it("replays a claimed service-order event through the atomic settlement handler", async () => {
    const { handleServiceOrderPayment } =
      await import("../services/order-payment-handler.js");
    claimStripeEventMock.mockResolvedValue("duplicate");
    vi.mocked(handleServiceOrderPayment).mockResolvedValue({
      handled: true,
      orderId: 42,
    });
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_service_replay", session)
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result).toEqual(
      expect.objectContaining({
        received: true,
        duplicate: true,
        handled: true,
      })
    );
    expect(handleServiceOrderPayment).toHaveBeenCalledTimes(1);
    expect(handleServiceOrderPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        id: session.id,
        payment_intent: session.payment_intent,
        amount_total: 2900,
        currency: "usd",
      })
    );
  });

  it("preserves an expanded PaymentIntent ID when replaying a claimed service order", async () => {
    const { handleServiceOrderPayment } =
      await import("../services/order-payment-handler.js");
    claimStripeEventMock.mockResolvedValue("duplicate");
    vi.mocked(handleServiceOrderPayment).mockResolvedValue({
      handled: true,
      orderId: 42,
    });
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_service_expanded_pi", {
        ...session,
        payment_intent: { id: "pi_test_service_expanded" },
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await handleStripeWebhook(RAW_BODY, SIG);
    expect(handleServiceOrderPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        id: session.id,
        payment_intent: "pi_test_service_expanded",
        amount_total: 2900,
      })
    );
  });

  it("returns a retryable failure when atomic service-order settlement fails", async () => {
    const { handleServiceOrderPayment } =
      await import("../services/order-payment-handler.js");
    vi.mocked(handleServiceOrderPayment).mockRejectedValue(
      new Error("database transaction failed")
    );
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_service_tx_failure", session)
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toThrow(
      "database transaction failed"
    );
    expect(recordStripeWebhookDelivery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_service_tx_failure",
        status: "error",
        httpStatus: 500,
      })
    );
  });

  it("does not provision catalog credits for a service checkout even when amount and plan mimic Starter", async () => {
    const { handleServiceOrderPayment } =
      await import("../services/order-payment-handler.js");
    vi.mocked(handleServiceOrderPayment).mockResolvedValue({
      handled: true,
      orderId: 42,
    });
    mockConstructEvent.mockReturnValue(
      makeEvent(
        "checkout.session.completed",
        "evt_service_catalog_collision",
        session
      )
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await handleStripeWebhook(RAW_BODY, SIG);
    expect(handleServiceOrderPayment).toHaveBeenCalledTimes(1);
    expect(provisionPurchase).not.toHaveBeenCalled();
  });
  it("persists a reconciliation hold when paid service checkout has no matching order", async () => {
    const { handleServiceOrderPayment } =
      await import("../services/order-payment-handler.js");
    vi.mocked(handleServiceOrderPayment).mockResolvedValue({
      handled: false,
      reason: "no service order for this session",
    });
    mockConstructEvent.mockReturnValue(
      makeEvent(
        "checkout.session.completed",
        "evt_service_missing_order",
        session
      )
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result).toMatchObject({
      received: true,
      handled: false,
      reconciliationRequired: true,
    });
    expect(recordStripeWebhookDelivery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_service_missing_order",
        status: "reconciliation_required",
        error: "paid_service_order_missing_order",
      })
    );
    expect(provisionPurchase).not.toHaveBeenCalled();
  });

  it("rechecks unmatched paid service orders on duplicate signed events", async () => {
    const { handleServiceOrderPayment } =
      await import("../services/order-payment-handler.js");
    claimStripeEventMock.mockResolvedValue("duplicate");
    vi.mocked(handleServiceOrderPayment).mockResolvedValue({
      handled: false,
      reason: "no service order for this session",
    });
    mockConstructEvent.mockReturnValue(
      makeEvent(
        "checkout.session.completed",
        "evt_service_missing_replay",
        session
      )
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result).toMatchObject({
      received: true,
      duplicate: true,
      handled: false,
      reconciliationRequired: true,
    });
    expect(recordStripeWebhookDelivery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_service_missing_replay",
        status: "reconciliation_required",
      })
    );
  });

  it("fails retryably if the missing-order hold can only write legacy base columns", async () => {
    const { handleServiceOrderPayment } =
      await import("../services/order-payment-handler.js");
    vi.mocked(handleServiceOrderPayment).mockResolvedValue({
      handled: false,
      reason: "no service order for this session",
    });
    recordStripeWebhookDelivery
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true, detail: "base_columns_only" });
    mockConstructEvent.mockReturnValue(
      makeEvent(
        "checkout.session.completed",
        "evt_service_hold_legacy",
        session
      )
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    await expect(handleStripeWebhook(RAW_BODY, SIG)).rejects.toMatchObject({
      name: "RetryableFulfillmentError",
    });
    expect(recordStripeWebhookDelivery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_service_hold_legacy",
        status: "reconciliation_required",
      })
    );
  });

  it("flags a paid service checkout whose amount_total does not match the order price", async () => {
    const { handleServiceOrderPayment } =
      await import("../services/order-payment-handler.js");
    vi.mocked(handleServiceOrderPayment).mockResolvedValue({
      handled: false,
      reason: "Checkout amount/currency does not match expected order price",
    });
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_service_amount_mismatch", {
        ...session,
        amount_total: 1000,
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result).toMatchObject({
      received: true,
      handled: false,
      reconciliationRequired: true,
    });
    expect(recordStripeWebhookDelivery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_service_amount_mismatch",
        status: "reconciliation_required",
        error: "paid_service_order_amount_mismatch",
      })
    );
    expect(provisionPurchase).not.toHaveBeenCalled();
  });

  it("flags a paid service checkout discounted below list price and does not settle the order", async () => {
    const { handleServiceOrderPayment } =
      await import("../services/order-payment-handler.js");
    vi.mocked(handleServiceOrderPayment).mockResolvedValue({
      handled: false,
      reason: "Checkout amount/currency does not match expected order price",
    });
    const discountedSession = {
      ...session,
      amount_subtotal: 19900,
      amount_total: 9900,
      total_details: { amount_discount: 10000 },
    };
    mockConstructEvent.mockReturnValue(
      makeEvent(
        "checkout.session.completed",
        "evt_service_discounted_session",
        discountedSession
      )
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result).toMatchObject({
      received: true,
      handled: false,
      reconciliationRequired: true,
    });
    expect(handleServiceOrderPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        id: session.id,
        payment_intent: session.payment_intent,
        amount_total: 9900,
        currency: "usd",
      })
    );
    expect(recordStripeWebhookDelivery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_service_discounted_session",
        status: "reconciliation_required",
        error: "paid_service_order_amount_mismatch",
      })
    );
    expect(provisionPurchase).not.toHaveBeenCalled();
  });

  it("flags a paid service checkout whose currency does not match the expected order currency", async () => {
    const { handleServiceOrderPayment } =
      await import("../services/order-payment-handler.js");
    vi.mocked(handleServiceOrderPayment).mockResolvedValue({
      handled: false,
      reason: "Checkout amount/currency does not match expected order price",
    });
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_service_currency_mismatch", {
        ...session,
        currency: "eur",
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result).toMatchObject({
      received: true,
      handled: false,
      reconciliationRequired: true,
    });
    expect(recordStripeWebhookDelivery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventId: "evt_service_currency_mismatch",
        status: "reconciliation_required",
        error: "paid_service_order_amount_mismatch",
      })
    );
  });

  it("does not call an unpaid service checkout fulfilled or create a paid hold", async () => {
    const { handleServiceOrderPayment } =
      await import("../services/order-payment-handler.js");
    vi.mocked(handleServiceOrderPayment).mockResolvedValue({
      handled: false,
      reason: "no service order for this session",
    });
    mockConstructEvent.mockReturnValue(
      makeEvent("checkout.session.completed", "evt_service_unpaid_no_hold", {
        ...session,
        payment_status: "unpaid",
      })
    );
    const { handleStripeWebhook } = await import("./stripe.js");
    const result = await handleStripeWebhook(RAW_BODY, SIG);
    expect(result).toMatchObject({ received: true, handled: false });
    expect(result.reconciliationRequired).toBeUndefined();
    expect(recordStripeWebhookDelivery).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "reconciliation_required" })
    );
  });
});
