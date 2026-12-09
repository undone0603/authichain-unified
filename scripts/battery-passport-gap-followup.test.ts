import { describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { maskEmail, paidBuyerEmails, renderReport, run, stripeCheckoutEmails } from "./battery-passport-gap-followup";

describe("battery gap follow-up sender helpers", () => {
  it("extracts only buyerEmail from paid-order audit payloads", () => {
    expect([...paidBuyerEmails([
      { details: JSON.stringify({ buyerEmail: " Buyer@Example.com ", plan: "battery_gap_report" }) },
      { payload: { buyerEmail: "buyer2@example.com" } },
      { payload: JSON.stringify({ email: "not-a-buyer-field@example.com" }) },
      { payload: "not json" },
    ])]).toEqual(["buyer@example.com", "buyer2@example.com"]);
  });
  it("masks recipient addresses in operator reports", () => {
    expect(maskEmail("buyer@example.com")).toBe("bu***@example.com");
    expect(renderReport("dry-run", 0, [])).toContain("Nothing due.");
    expect(renderReport("dry-run", 0, [])).not.toContain("buyer@example.com");
  });
  it("paginates Stripe read-only sessions and excludes only exact battery SKUs", async () => {
    const list = vi.fn()
      .mockResolvedValueOnce({ data: [
        { id: "cs_1", metadata: { plan: "battery_gap_report" }, customer_details: { email: "buyer@example.com" } },
        { id: "cs_2", metadata: { plan: "starter" }, customer_details: { email: "other@example.com" } },
      ], has_more: true })
      .mockResolvedValueOnce({ data: [
        { id: "cs_3", metadata: { stripe_price_id: "price_1UREviGqTruSqV8T04Pr9DR1" }, customer_email: "EXTRA@example.com" },
      ], has_more: false });
    const stripe = { checkout: { sessions: { list } } } as unknown as Pick<Stripe, "checkout">;
    const emails = await stripeCheckoutEmails(stripe, new Date("2026-12-09T12:00:00Z"));
    expect([...emails]).toEqual(["buyer@example.com", "extra@example.com"]);
    expect(list).toHaveBeenCalledTimes(2);
    expect(list.mock.calls[1][0]).toHaveProperty("starting_after", "cs_2");
  });
  it("passes a 15-day created-at cutoff to Stripe", async () => {
    const list = vi.fn().mockResolvedValue({ data: [], has_more: false });
    await stripeCheckoutEmails({ checkout: { sessions: { list } } } as unknown as Pick<Stripe, "checkout">, new Date("2026-12-09T12:00:00Z"));
    expect(list.mock.calls[0][0].created.gte).toBe(Math.floor(new Date("2026-11-24T12:00:00Z").getTime() / 1000));
  });
});

describe("battery follow-up fail-closed behavior", () => {
  it("aborts before any recipient processing when Stripe checkout history is unavailable", async () => {
    const resultFor = (table: string) => table === "lead_captures"
      ? { data: [], error: null }
      : { data: [], error: null };
    const admin = {
      from(table: string) {
        const result = resultFor(table);
        const q: any = {
          select: () => q, eq: () => q, gte: () => q, order: () => q, limit: () => q,
          then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(result).then(resolve, reject),
        };
        return q;
      },
    };
    const stripe = {
      checkout: { sessions: { list: vi.fn().mockRejectedValue(new Error("Stripe read unavailable")) } },
    } as unknown as Pick<Stripe, "checkout">;
    const result = await run(admin, stripe, { DRY_RUN: "true" }, new Date("2026-12-09T12:00:00Z"));
    expect(result.code).toBe(1);
    expect(result.report).toBe("");
    expect(result.outcomes).toEqual([]);
  });
});
