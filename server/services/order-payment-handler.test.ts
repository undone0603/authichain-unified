import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../db", () => ({ getServiceOrderBySessionId: vi.fn() }));
vi.mock("./order-payment-atomic", () => ({
  settleServiceOrderPaymentAtomic: vi.fn(),
}));

import * as db from "../db";
import { settleServiceOrderPaymentAtomic } from "./order-payment-atomic";
import { handleServiceOrderPayment } from "./order-payment-handler";

const settled = {
  id: "cs_test_paid",
  payment_intent: "pi_test_paid",
  status: "complete",
  payment_status: "paid",
  mode: "payment",
  subscription: null,
  amount_total: 19900,
  currency: "usd",
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(settleServiceOrderPaymentAtomic).mockResolvedValue(true);
});

describe("handleServiceOrderPayment", () => {
  it("uses an injected Workers DB for lookup and settlement without Node DATABASE_URL", async () => {
    const limit = vi.fn().mockResolvedValue([
      {
        id: 52,
        userId: 7,
        status: "pending",
        amount: "19900",
        serviceType: "audit",
      },
    ]);
    const where = vi.fn(() => ({ limit }));
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    const requestDb = { select } as any;
    await expect(
      handleServiceOrderPayment(settled, requestDb)
    ).resolves.toEqual({ handled: true, orderId: 52 });
    expect(db.getServiceOrderBySessionId).not.toHaveBeenCalled();
    expect(select).toHaveBeenCalledTimes(1);
    expect(settleServiceOrderPaymentAtomic).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: 52, paidAmountCents: 19900 }),
      requestDb
    );
  });

  it("propagates an injected Workers DB lookup failure for webhook retry", async () => {
    const requestDb = {
      select: () => {
        throw new Error("Hyperdrive unavailable");
      },
    } as any;
    await expect(handleServiceOrderPayment(settled, requestDb)).rejects.toThrow(
      "Hyperdrive unavailable"
    );
    expect(db.getServiceOrderBySessionId).not.toHaveBeenCalled();
    expect(settleServiceOrderPaymentAtomic).not.toHaveBeenCalled();
  });

  it("ignores an unknown order without attempting settlement", async () => {
    vi.mocked(db.getServiceOrderBySessionId).mockResolvedValue(null as any);
    expect(await handleServiceOrderPayment(settled)).toEqual({
      handled: false,
      reason: "no service order for this session",
    });
    expect(settleServiceOrderPaymentAtomic).not.toHaveBeenCalled();
  });

  it("passes verified cash and identifiers to atomic settlement once", async () => {
    vi.mocked(db.getServiceOrderBySessionId).mockResolvedValue({
      id: 42,
      userId: 7,
      status: "pending",
      amount: "19900",
      serviceType: "authenticity_audit",
    } as any);
    expect(await handleServiceOrderPayment(settled)).toEqual({
      handled: true,
      orderId: 42,
    });
    expect(settleServiceOrderPaymentAtomic).toHaveBeenCalledTimes(1);
    expect(settleServiceOrderPaymentAtomic).toHaveBeenCalledWith({
      orderId: 42,
      sessionId: "cs_test_paid",
      paymentIntentId: "pi_test_paid",
      paidAmountCents: 19900,
      grossAmountCents: 19900,
      taxAmountCents: 0,
    });
  });

  it("settles a tax-exclusive Checkout against subtotal and passes tax separately", async () => {
    vi.mocked(db.getServiceOrderBySessionId).mockResolvedValue({
      id: 48,
      userId: 7,
      status: "pending",
      amount: "19900",
    } as any);
    const taxed = {
      ...settled,
      amount_subtotal: 19900,
      amount_total: 20200,
      total_details: { amount_tax: 300 },
    };
    await expect(handleServiceOrderPayment(taxed)).resolves.toEqual({
      handled: true,
      orderId: 48,
    });
    expect(settleServiceOrderPaymentAtomic).toHaveBeenCalledWith({
      orderId: 48,
      sessionId: "cs_test_paid",
      paymentIntentId: "pi_test_paid",
      paidAmountCents: 19900,
      grossAmountCents: 20200,
      taxAmountCents: 300,
    });
  });

  it("does not settle when Checkout total does not match the expected order price", async () => {
    vi.mocked(db.getServiceOrderBySessionId).mockResolvedValue({
      id: 43,
      userId: 7,
      status: "pending",
      amount: "19900",
      serviceType: "audit",
    } as any);
    expect(
      await handleServiceOrderPayment({ ...settled, amount_total: 1000 })
    ).toEqual({
      handled: false,
      reason: "Checkout amount/currency does not match expected order price",
    });
    expect(settleServiceOrderPaymentAtomic).not.toHaveBeenCalled();
  });

  it("does not settle a paid Checkout discounted below the stored list price", async () => {
    vi.mocked(db.getServiceOrderBySessionId).mockResolvedValue({
      id: 47,
      userId: 7,
      status: "pending",
      amount: "19900",
      serviceType: "audit",
    } as any);
    expect(
      await handleServiceOrderPayment({ ...settled, amount_total: 9900 })
    ).toEqual({
      handled: false,
      reason: "Checkout amount/currency does not match expected order price",
    });
    expect(settleServiceOrderPaymentAtomic).not.toHaveBeenCalled();
  });

  it("does not settle when Checkout currency does not match the expected order currency", async () => {
    vi.mocked(db.getServiceOrderBySessionId).mockResolvedValue({
      id: 43,
      userId: 7,
      status: "pending",
      amount: "19900",
      serviceType: "audit",
    } as any);
    expect(
      await handleServiceOrderPayment({ ...settled, currency: "eur" })
    ).toEqual({
      handled: false,
      reason: "Checkout amount/currency does not match expected order price",
    });
    expect(settleServiceOrderPaymentAtomic).not.toHaveBeenCalled();
  });

  it.each([
    ["completed but unpaid", { payment_status: "unpaid" }],
    ["paid but open", { status: "open" }],
    ["zero-cash discount", { amount_total: 0 }],
    ["foreign currency", { currency: "eur" }],
    ["subscription checkout", { mode: "subscription" }],
    ["no PaymentIntent", { payment_intent: undefined }],
  ])("does not attempt settlement for %s", async (_name, override) => {
    vi.mocked(db.getServiceOrderBySessionId).mockResolvedValue({
      id: 44,
      userId: 7,
      status: "pending",
      amount: "19900",
      serviceType: "audit",
    } as any);
    const result = await handleServiceOrderPayment({ ...settled, ...override });
    expect(result.handled).toBe(false);
    expect(settleServiceOrderPaymentAtomic).not.toHaveBeenCalled();
  });

  it("reports a lost compare-and-swap as ignored, never as fulfilled", async () => {
    vi.mocked(db.getServiceOrderBySessionId).mockResolvedValue({
      id: 45,
      userId: 7,
      status: "pending",
      amount: "19900",
      serviceType: "audit",
    } as any);
    vi.mocked(settleServiceOrderPaymentAtomic).mockResolvedValue(false);
    expect(await handleServiceOrderPayment(settled)).toEqual({
      handled: false,
      reason: "Order already settled or session changed",
    });
  });

  it("propagates transaction failures so the webhook cannot acknowledge missing economic writes", async () => {
    vi.mocked(db.getServiceOrderBySessionId).mockResolvedValue({
      id: 46,
      userId: 7,
      status: "pending",
      amount: "19900",
      serviceType: "audit",
    } as any);
    vi.mocked(settleServiceOrderPaymentAtomic).mockRejectedValue(
      new Error("DB unavailable")
    );
    await expect(handleServiceOrderPayment(settled)).rejects.toThrow(
      "DB unavailable"
    );
  });

  it("ignores already-paid orders without a second settlement attempt", async () => {
    vi.mocked(db.getServiceOrderBySessionId).mockResolvedValue({
      id: 47,
      userId: 7,
      status: "paid",
      amount: "19900",
      serviceType: "audit",
    } as any);
    expect(await handleServiceOrderPayment(settled)).toEqual({
      handled: false,
      reason: "Order already in status: paid",
    });
    expect(settleServiceOrderPaymentAtomic).not.toHaveBeenCalled();
  });
});
