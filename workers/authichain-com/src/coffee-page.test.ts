import { describe, expect, it, vi } from "vitest";
import {
  BUY_HEADING,
  COFFEE_CANONICAL,
  COFFEE_CHECKOUT_PATH,
  COFFEE_JWKS_PATH,
  COFFEE_PATH,
  COFFEE_SAMPLE_RECEIPT_PATH,
  FREE_PREVIEW_V1,
  LIVE_COFFEE_RECEIPT_KID,
  NON_TAX_DEDUCTIBLE_DISCLOSURE,
  RECEIPT_KEY_UNBOUND_COPY,
  SAMPLE_COFFEE_KID,
  SUPPORT_KIND,
  THANKS_COPY,
  generateSupportReceiptKeypair,
  verifyProofOfCoffeeReceipt,
  coffeeReceiptIdForSession,
  mintProofOfCoffeeReceipt,
} from "../../../src/lib/support-coffee";
import {
  isCoffeeHtmlPath,
  isCoffeePath,
  renderCoffeePage,
  tryHandleCoffee,
} from "./coffee-page.ts";

function req(path: string, init: RequestInit = {}): Request {
  return new Request(`https://authichain.com${path}`, init);
}

describe("coffee page paths", () => {
  it("matches HTML, checkout, and artifact paths", () => {
    expect(isCoffeeHtmlPath(COFFEE_PATH)).toBe(true);
    expect(isCoffeeHtmlPath(`${COFFEE_PATH}/`)).toBe(true);
    expect(isCoffeePath(COFFEE_JWKS_PATH)).toBe(true);
    expect(isCoffeePath(COFFEE_SAMPLE_RECEIPT_PATH)).toBe(true);
    expect(isCoffeePath(COFFEE_CHECKOUT_PATH)).toBe(true);
    expect(isCoffeePath("/api/support")).toBe(false);
    expect(isCoffeeHtmlPath("/pricing")).toBe(false);
  });
});

describe("renderCoffeePage", () => {
  it("renders presets, disclosure, FREE-PREVIEW-V1, and lead-capture", () => {
    const html = renderCoffeePage({ mode: "buy" });
    expect(html).toContain(BUY_HEADING);
    expect(html).toContain("1× coffee — $5");
    expect(html).toContain("3× coffee — $15");
    expect(html).toContain("5× coffee — $25");
    expect(html).toContain("rail=x402");
    expect(html).toContain("Proof-of-Coffee");
    expect(html).toContain("Apple Pay");
    expect(html).toContain(FREE_PREVIEW_V1);
    expect(html).toContain(
      'name="authichain:preview" content="FREE-PREVIEW-V1"'
    );
    expect(html).toContain("Not a charity donation");
    expect(html).toContain(NON_TAX_DEDUCTIBLE_DISCLOSURE);
    expect(html).toContain('id="lead-capture"');
    expect(html).toContain("estate-nav");
    expect(html).toContain("estate-footer");
    expect(html).toContain(`action="${COFFEE_CHECKOUT_PATH}"`);
    expect(html).toContain('name="idempotencyKey"');
    expect(html).toContain('name="publicAcknowledgement"');
    expect(html).toContain("Stripe processing fees may apply");
    expect(html).toContain("Agent payments are not enabled");
    expect(html).not.toContain("AuthiChain, Inc.");
    expect(html).not.toContain("501(c)(3)");
    expect(html).not.toContain("50 workspace generations");
    expect(html).not.toContain("never expire");
    expect(html).not.toContain("no expiry");
    expect(html).not.toContain("10 business days");
    expect(html).not.toContain("qron_launch");
    expect(html).not.toContain("strainchain_farm");
    expect(html).toContain(COFFEE_CANONICAL);
  });

  it("paid view shows Thanks for the coffee and the JWS", () => {
    const html = renderCoffeePage({
      mode: "paid_thanks",
      receipt: {
        record: {
          type: "authichain.proof_of_coffee.v1",
          receiptId: "poc_paid1",
          issuedAt: "2026-11-06T12:00:00.000Z",
          brand: "authichain",
          sku: "proof_of_support_coffee",
          rail: "fiat",
          amount: { currency: "USD", cents: 500, display: "$5.00" },
          payment: {
            status: "paid",
            provider: "stripe",
            reference: "cs_test_paid",
            network: null,
          },
          supporter: { handle: null, message: null },
          promises: {
            equity: false,
            tokens: false,
            sla: false,
            productEntitlement: false,
            taxDeductible: false,
            charity: false,
          },
          disclosure: NON_TAX_DEDUCTIBLE_DISCLOSURE,
          note: "thanks",
          signer: {
            kind: "live_secret",
            kid: "coffee-receipt-live-d5f45f56b842581f",
            sample: false,
          },
        },
        jws: "aaa.bbb.ccc",
        sampleSigner: false,
        kid: "coffee-receipt-live-d5f45f56b842581f",
      },
      thanksFlag: { receiptId: "poc_paid1", ts: 1 },
    });
    expect(html).toContain(THANKS_COPY);
    expect(html).toContain("aaa.bbb.ccc");
    expect(html).toContain("Buy another coffee");
  });

  it("paid unbound view still thanks without a JWS", () => {
    const html = renderCoffeePage({
      mode: "paid_thanks",
      receiptUnbound: true,
      thanksFlag: { receiptId: "poc_unbound1", ts: 1 },
    });
    expect(html).toContain(THANKS_COPY);
    expect(html).toContain(RECEIPT_KEY_UNBOUND_COPY);
    expect(html).not.toContain('id="coffee-jws"');
  });
});

describe("tryHandleCoffee", () => {
  it("serves HTML with security headers matching the sample passport", async () => {
    const res = await tryHandleCoffee(req(COFFEE_PATH));
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    expect(res!.headers.get("Content-Type")).toContain("text/html");
    expect(res!.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res!.headers.get("Content-Security-Policy")).toContain(
      "frame-ancestors 'none'"
    );
    const html = await res!.text();
    expect(html).toContain(BUY_HEADING);
    expect(html).toContain(FREE_PREVIEW_V1);
    expect(html).not.toContain(`>${THANKS_COPY}<`);
  });

  it("fails closed for the unfinished agent payment rail", async () => {
    const json = await tryHandleCoffee(
      req(COFFEE_PATH, { headers: { accept: "application/json" } })
    );
    expect(json!.status).toBe(503);
    expect(json!.headers.get("PAYMENT-REQUIRED")).toBeNull();
    expect(await json!.json()).toMatchObject({ error: "agent_payments_not_enabled" });

    const explicitRail = await tryHandleCoffee(
      req(`${COFFEE_PATH}?rail=x402&units=3`)
    );
    expect(explicitRail!.status).toBe(503);
    expect(await explicitRail!.json()).toMatchObject({ error: "agent_payments_not_enabled" });
  });

  it("POST without Stripe secret fails closed and does not redirect to a static amount", async () => {
    const res = await tryHandleCoffee(
      req(COFFEE_PATH, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "units=1&idempotencyKey=123e4567-e89b-42d3-a456-426614174000",
      })
    );
    expect(res!.status).toBe(503);
    expect(res!.headers.get("location")).toBeNull();
  });

  it("paid return without COFFEE_RECEIPT_PRIVATE_JWK thanks but never signs with the sample kid", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toContain("/v1/checkout/sessions/cs_test_paidcoffee");
      return new Response(
        JSON.stringify({
          id: "cs_test_paidcoffee",
          mode: "payment",
          currency: "usd",
          created: 1797500000,
          payment_status: "paid",
          status: "complete",
          amount_total: 500,
          metadata: { kind: SUPPORT_KIND, sku: "proof_of_support_coffee", amount_cents: "500" },
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;
    const res = await tryHandleCoffee(
      req(`${COFFEE_PATH}?thanks=1&session_id=cs_test_paidcoffee`),
      { STRIPE_SECRET_KEY: "sk_test_x" },
      fetchImpl
    );
    expect(res!.status).toBe(200);
    const html = await res!.text();
    expect(html).toContain(THANKS_COPY);
    expect(html).toContain(RECEIPT_KEY_UNBOUND_COPY);
    expect(html).not.toContain('id="coffee-jws"');
    expect(html).not.toContain(SAMPLE_COFFEE_KID);
    expect(html).not.toMatch(/eyJ[A-Za-z0-9_-]+\.eyJ/);
    const cookie = res!.headers.get("set-cookie") || "";
    expect(cookie).toMatch(/ac_coffee_thanks=/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).not.toMatch(/HttpOnly/i);
  });

  it("paid return with a bound live key mints a non-sample JWS", async () => {
    const keys = await generateSupportReceiptKeypair();
    const fetchImpl = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: "cs_test_paidlive",
          mode: "payment",
          currency: "usd",
          created: 1797500000,
          payment_status: "paid",
          status: "complete",
          amount_total: 500,
          metadata: { kind: SUPPORT_KIND, sku: "proof_of_support_coffee", amount_cents: "500" },
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;
    const res = await tryHandleCoffee(
      req(`${COFFEE_PATH}?thanks=1&session_id=cs_test_paidlive`),
      {
        STRIPE_SECRET_KEY: "sk_test_x",
        COFFEE_RECEIPT_PRIVATE_JWK: JSON.stringify(keys.privateJwk),
      },
      fetchImpl
    );
    expect(res!.status).toBe(200);
    const html = await res!.text();
    expect(html).toContain(THANKS_COPY);
    expect(html).toContain("Proof-of-Coffee receipt");
    expect(html).toContain(keys.kid);
    expect(html).not.toContain(SAMPLE_COFFEE_KID);
    expect(html).toMatch(/eyJ[A-Za-z0-9_-]+\.eyJ/);
    expect(html).not.toContain(RECEIPT_KEY_UNBOUND_COPY);
    const repeated = await tryHandleCoffee(
      req(`${COFFEE_PATH}?thanks=1&session_id=cs_test_paidlive`),
      {
        STRIPE_SECRET_KEY: "sk_test_x",
        COFFEE_RECEIPT_PRIVATE_JWK: JSON.stringify(keys.privateJwk),
      },
      fetchImpl
    );
    const repeatedHtml = await repeated!.text();
    const receiptId = html.split("receipt <code>")[1]?.split("</code>")[0];
    const repeatedReceiptId = repeatedHtml.split("receipt <code>")[1]?.split("</code>")[0];
    expect(receiptId).toBe(repeatedReceiptId);
  });

  it("loads a persisted receipt only after its signed payload is verified", async () => {
    const keys = await generateSupportReceiptKeypair();
    const sessionId = "cs_test_persistedreceipt123";
    const receiptId = await coffeeReceiptIdForSession(sessionId);
    const minted = await mintProofOfCoffeeReceipt({
      rail: "fiat",
      paymentStatus: "paid",
      amountCents: 500,
      paymentReference: sessionId,
      receiptId,
      issuedAt: "2026-12-17T12:00:00.000Z",
      privateJwk: keys.privateJwk,
    });
    const stored = {
      version: 1,
      status: "signed",
      receiptId,
      amountCents: 500,
      issuedAt: minted.record.issuedAt,
      receipt: {
        record: minted.record,
        jws: minted.jws,
        jwks: minted.jwks,
      },
    };
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain("/api/coffee/receipt?receipt_id=");
      return new Response(JSON.stringify(stored), { status: 200 });
    }) as unknown as typeof fetch;
    const response = await tryHandleCoffee(
      req(`${COFFEE_PATH}?thanks=1&receipt_id=${receiptId}`),
      {},
      fetchImpl
    );
    expect(response!.status).toBe(200);
    const html = await response!.text();
    expect(html).toContain("Proof-of-Coffee receipt");
    expect(html).toContain(receiptId);
    expect(html).toContain(minted.jws);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("unpaid or forged session_id does not flip to the paid receipt state", async () => {
    const unpaidFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: "cs_test_unpaidcoffee",
            payment_status: "unpaid",
            status: "open",
            metadata: { kind: SUPPORT_KIND },
          }),
          { status: 200 }
        )
    ) as unknown as typeof fetch;
    const unpaid = await tryHandleCoffee(
      req(`${COFFEE_PATH}?thanks=1&session_id=cs_test_unpaidcoffee`),
      { STRIPE_SECRET_KEY: "sk_test_x" },
      unpaidFetch
    );
    const unpaidHtml = await unpaid!.text();
    expect(unpaidHtml).toContain(BUY_HEADING);
    expect(unpaidHtml).not.toContain("Proof-of-Coffee receipt");
    expect(unpaid!.headers.get("set-cookie")).toBeNull();

    const forged = await tryHandleCoffee(
      req(`${COFFEE_PATH}?thanks=1&session_id=cs_test_forgedcoffee`),
      { STRIPE_SECRET_KEY: "sk_test_x" },
      vi.fn(
        async () => new Response("{}", { status: 404 })
      ) as unknown as typeof fetch
    );
    const forgedHtml = await forged!.text();
    expect(forgedHtml).toContain(BUY_HEADING);
    expect(forgedHtml).not.toContain(`>${THANKS_COPY}<`);

    const bareThanks = await tryHandleCoffee(req(`${COFFEE_PATH}?thanks=1`));
    const bareHtml = await bareThanks!.text();
    expect(bareHtml).toContain(BUY_HEADING);
    expect(bareHtml).not.toContain("Proof-of-Coffee receipt");
  });

  it("serves sample receipt + jwks without live passport keys", async () => {
    const jwksRes = await tryHandleCoffee(req(COFFEE_JWKS_PATH));
    expect(jwksRes!.status).toBe(200);
    const jwks = (await jwksRes!.json()) as {
      keys: Array<{ kid: string; d?: string }>;
      liveBound: boolean;
    };
    expect(jwks.liveBound).toBe(false);
    expect(jwks.keys.map(k => k.kid)).toEqual(
      expect.arrayContaining([LIVE_COFFEE_RECEIPT_KID, SAMPLE_COFFEE_KID])
    );
    expect(jwks.keys.every(k => k.d === undefined)).toBe(true);

    const sampleRes = await tryHandleCoffee(req(COFFEE_SAMPLE_RECEIPT_PATH));
    const sample = (await sampleRes!.json()) as {
      sampleOnly: boolean;
      jws: string;
      jwks: { keys: object[] };
      record: { promises: Record<string, boolean> };
    };
    expect(sample.sampleOnly).toBe(true);
    expect(sample.record.promises.taxDeductible).toBe(false);
    expect(
      (await verifyProofOfCoffeeReceipt(sample.jws, sample.jwks as never)).ok
    ).toBe(true);
  });

  it("ignores unrelated paths so /api/support stays untouched", async () => {
    expect(await tryHandleCoffee(req("/api/support"))).toBeNull();
    expect(await tryHandleCoffee(req("/pricing"))).toBeNull();
  });
});
