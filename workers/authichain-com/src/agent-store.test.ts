import { describe, expect, it } from "vitest";
import { x402Catalog } from "../../../src/lib/x402";
import {
  buildAgentStoreCatalog,
  quoteAgentService,
  renderAgentStorePage,
  tryHandleAgentStore,
} from "./agent-store";

async function fixture() {
  const base = await x402Catalog({});
  const live = {
    ...base,
    ready: true,
    status: "ready" as const,
    payTo: "0x1111111111111111111111111111111111111111",
    paidVerify: { ...base.paidVerify, bound: true, status: "bound" as const },
  };
  return { base, live, catalog: buildAgentStoreCatalog(live) };
}

describe("AuthiChain Agent Store", () => {
  it("publishes a bounded catalog with free, paid, and human-reviewed services", async () => {
    const { catalog } = await fixture();
    expect(catalog.status).toBe("limited_live_mvp");
    expect(catalog.services.map(service => service.service_id)).toContain(
      "seal.verify"
    );
    expect(catalog.services.map(service => service.service_id)).toContain(
      "mcp.a2a.review.250"
    );
    expect(catalog.purchaseRules.quotes_are_binding).toBe(false);
    expect(catalog.purchaseRules.budget_is_payment_authorization).toBe(false);
  });

  it("quotes each existing x402 tier using canonical prices and atomic units", async () => {
    const { live, catalog } = await fixture();
    const ping = quoteAgentService(
      { service_id: "seal.verify", tier: "ping", max_budget_usd: 0.01 },
      catalog,
      live
    );
    const verify = quoteAgentService(
      { service_id: "seal.verify", tier: "verify", max_budget_usd: 0.05 },
      catalog,
      live
    );
    const evidence = quoteAgentService(
      { service_id: "seal.verify", tier: "evidence", max_budget_usd: 0.1 },
      catalog,
      live
    );
    expect(ping.body.price_usd).toBe(0.01);
    expect(ping.body.amount_atomic).toBe("10000");
    expect(verify.body.price_usd).toBe(live.pricePerCall.usd);
    expect(verify.body.amount_atomic).toBe(live.pricePerCall.atomic);
    expect(evidence.body.price_usd).toBe(0.1);
    expect(evidence.body.amount_atomic).toBe("100000");
    expect(verify.body.payment_authorized).toBe(false);
    expect(verify.body.settled).toBe(false);
  });

  it("fails closed when the rail is not bound or the budget is insufficient", async () => {
    const { base, live, catalog } = await fixture();
    const unavailable = quoteAgentService(
      { service_id: "seal.verify" },
      buildAgentStoreCatalog(base),
      base
    );
    const underBudget = quoteAgentService(
      { service_id: "seal.verify", tier: "evidence", max_budget_usd: 0.05 },
      catalog,
      live
    );
    expect(unavailable.body.status).toBe("unavailable");
    expect(unavailable.body.payment_authorized).toBe(false);
    expect(underBudget.body.status).toBe("do_not_pay_budget_below_price");
  });

  it("keeps the $250 MCP/A2A review manual and non-binding", async () => {
    const { live, catalog } = await fixture();
    const quote = quoteAgentService(
      { service_id: "mcp.a2a.review.250", max_budget_usd: 250 },
      catalog,
      live
    );
    const service = catalog.services.find(
      item => item.service_id === "mcp.a2a.review.250"
    );
    expect(service).toMatchObject({
      status: "quote_only_manual_acceptance",
      price_usd: 250,
      currency: "USD",
      payment: {
        rail: "stripe",
        checkout: "https://buy.stripe.com/28E8wP3R71gWaCubDC1NE0m",
        human_action_required: true,
      },
      human_action_required: true,
    });
    expect(quote.body.status).toBe("manual_acceptance_required");
    expect(quote.body.price_usd).toBe(250);
    expect(quote.body.checkout).toBe(
      "https://buy.stripe.com/28E8wP3R71gWaCubDC1NE0m"
    );
    expect(quote.body.payment_rail).toBe("stripe");
    expect(quote.body.human_action_required).toBe(true);
    expect(quote.body.checkout_condition).toContain("exact written scope");
    expect(quote.body.payment_authorized).toBe(false);
    expect(quote.body.settled).toBe(false);
    expect(quote.body.side_effects).toBe(false);
  });

  it("keeps human Stripe products human-checkout-only", async () => {
    const { live, catalog } = await fixture();
    const quote = quoteAgentService(
      { service_id: "dpp.workspace", max_budget_usd: 299 },
      catalog,
      live
    );
    expect(quote.body.status).toBe("human_checkout_only");
    expect(quote.body.payment_authorized).toBe(false);
    expect(quote.body.next_action).toContain("human buyer");
  });

  it("publishes and quotes the one-completion $2.99 DPP first-engagement offer without authorizing payment", async () => {
    const { live, catalog } = await fixture();
    const service = catalog.services.find(
      item => item.service_id === "dpp.workspace.first_engagement"
    );
    expect(service).toMatchObject({
      status: "human_checkout_available",
      price_usd: 2.99,
      currency: "USD",
      billing: "one_time",
      buyer: "human_operator",
      payment: {
        rail: "stripe",
        checkout: "https://buy.stripe.com/cNi8wP87nf7M3a2bDC1NE0l",
        price_id: "price_1UovQpGqTruSqV8TZ6DEwjSI",
      },
      offer_limit: { type: "completed_sessions", maximum: 1 },
      human_action_required: true,
    });
    const quote = quoteAgentService(
      { service_id: "dpp.workspace.first_engagement", max_budget_usd: 2.99 },
      catalog,
      live
    );
    expect(quote.body.status).toBe("human_checkout_only");
    expect(quote.body.price_usd).toBe(2.99);
    expect(quote.body.checkout).toBe(
      "https://buy.stripe.com/cNi8wP87nf7M3a2bDC1NE0l"
    );
    expect(quote.body.offer_limit).toEqual({
      type: "completed_sessions",
      maximum: 1,
    });
    expect(quote.body.human_action_required).toBe(true);
    expect(quote.body.payment_authorized).toBe(false);
    expect(quote.body.settled).toBe(false);
    expect(quote.body.side_effects).toBe(false);
  });

  it("rejects unknown services, tiers, extra terms, and invalid budgets", async () => {
    const { live, catalog } = await fixture();
    expect(
      quoteAgentService({ service_id: "unknown" }, catalog, live).isError
    ).toBe(true);
    expect(
      quoteAgentService(
        { service_id: "seal.verify", tier: "rush" },
        catalog,
        live
      ).isError
    ).toBe(true);
    expect(
      quoteAgentService(
        { service_id: "seal.verify", auto_pay: true },
        catalog,
        live
      ).isError
    ).toBe(true);
    expect(
      quoteAgentService(
        { service_id: "seal.verify", max_budget_usd: -1 },
        catalog,
        live
      ).isError
    ).toBe(true);
  });

  it("renders a storefront and serves machine catalog plus quote-only REST", async () => {
    const { catalog } = await fixture();
    const page = renderAgentStorePage(catalog);
    expect(page).toContain("AuthiChain Agent Store");
    expect(page).toContain("Complete $250 pilot checkout");
    expect(page).toContain(
      "https://buy.stripe.com/28E8wP3R71gWaCubDC1NE0m"
    );
    expect(page).toContain("exact written scope");

    const catalogResponse = await tryHandleAgentStore(
      new Request("https://authichain.com/.well-known/ai-store.json"),
      {}
    );
    expect(catalogResponse?.status).toBe(200);

    const quoteResponse = await tryHandleAgentStore(
      new Request("https://authichain.com/api/agent-store/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          service_id: "mcp.a2a.review.250",
          max_budget_usd: 250,
        }),
      }),
      {}
    );
    expect(quoteResponse?.status).toBe(200);
    const quote = (await quoteResponse?.json()) as Record<string, unknown>;
    expect(quote.status).toBe("manual_acceptance_required");
    expect(quote.checkout).toBe(
      "https://buy.stripe.com/28E8wP3R71gWaCubDC1NE0m"
    );
    expect(quote.human_action_required).toBe(true);
  });

  it("enforces request size and method boundaries", async () => {
    const tooLarge = await tryHandleAgentStore(
      new Request("https://authichain.com/api/agent-store/quote", {
        method: "POST",
        body: JSON.stringify({ data: "x".repeat(9000) }),
      })
    );
    expect(tooLarge?.status).toBe(413);

    const wrongMethod = await tryHandleAgentStore(
      new Request("https://authichain.com/api/agent-store/catalog", {
        method: "POST",
      })
    );
    expect(wrongMethod?.status).toBe(405);
  });
});
