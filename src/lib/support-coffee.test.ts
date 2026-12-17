import { describe, expect, it, vi } from "vitest";
function createCoffeeReceiptNamespace() {
  const records = new Map<string, any>();
  const namespace = {
    idFromName: (name: string) => name,
    get: (id: string) => ({
      fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || "{}")) as {
          action?: string;
          receiptId?: string;
          record?: Record<string, unknown>;
        };
        const existing = records.get(id) ?? null;
        if (body.action === "get") {
          return new Response(JSON.stringify({ record: existing }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (body.action !== "put-if-absent" || !body.record || !body.receiptId) {
          return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 });
        }
        if (!existing) {
          records.set(id, body.record);
          return new Response(JSON.stringify({ record: body.record }), { status: 200 });
        }
        if (
          existing.receiptId !== body.receiptId ||
          existing.amountCents !== body.record.amountCents ||
          existing.issuedAt !== body.record.issuedAt
        ) {
          return new Response(JSON.stringify({ error: "receipt_conflict" }), { status: 409 });
        }
        if (existing.status === "paid_unbound" && body.record.status === "signed") {
          records.set(id, body.record);
          return new Response(JSON.stringify({ record: body.record }), { status: 200 });
        }
        return new Response(JSON.stringify({ record: existing }), { status: 200 });
      },
    }),
  };
  return {
    namespace: namespace as any,
    records,
  };
}

import {
  BUY_HEADING,
  COFFEE_PRESETS,
  COFFEE_PRICE_ID,
  COFFEE_PRODUCT_ID,
  COFFEE_PROMISES,
  COFFEE_UNIT_CENTS,
  HANDLE_MAX,
  MAX_SUPPORT_CENTS,
  MESSAGE_MAX,
  MIN_SUPPORT_CENTS,
  NON_TAX_DEDUCTIBLE_DISCLOSURE,
  RECEIPT_TYPE,
  LIVE_COFFEE_RECEIPT_KID,
  LIVE_COFFEE_RECEIPT_PUBLIC_JWK,
  SAMPLE_COFFEE_JWKS,
  SAMPLE_COFFEE_KID,
  SAMPLE_COFFEE_PUBLIC_JWK,
  SAMPLE_COFFEE_RECEIPT,
  SUPPORT_KIND,
  SUPPORT_SKU,
  THANKS_COPY,
  buildStripeCheckoutPayload,
  buildX402SupportChallenge,
  centsToUsdcAtomic,
  coffeeCheckoutResponse,
  createCoffeeCheckoutSession,
  coffeeJwsSigningInput,
  coffeeJwksForEnv,
  generateSupportReceiptKeypair,
  isCoffeePaidSession,
  mintProofOfCoffeeReceipt,
  parseCoffeeReceiptPrivateJwk,
  buildSampleCoffeeReceipt,
  negotiateSupportRail,
  parseCoffeeThanksCookie,
  parseCoffeeThanksFlag,
  resolveCoffeePageMode,
  resolveSupportAmount,
  retrieveCoffeeCheckoutSession,
  sanitizeSupporterFields,
  serializeCoffeeThanksCookie,
  stripUrls,
  verifyProofOfCoffeeReceipt,
  coffeeReceiptIdForSession,
  coffeeReturnResponse,
  coffeeReceiptResponse,
  persistCoffeeReceiptForPaidSession,
} from "./support-coffee";
import { X402_PUBLISHED_PAY_TO } from "./x402";

describe("constants & compliance", () => {
  it("uses $5 coffee unit and 1/3/5 presets", () => {
    expect(COFFEE_UNIT_CENTS).toBe(500);
    expect([...COFFEE_PRESETS]).toEqual([1, 3, 5]);
  });

  it("enforces $3 min and $500 max", () => {
    expect(MIN_SUPPORT_CENTS).toBe(300);
    expect(MAX_SUPPORT_CENTS).toBe(50000);
  });

  it("identifies the existing Stripe account product and price references", () => {
    expect(COFFEE_PRODUCT_ID).toBe("prod_VZzV7sMrcp0RPu");
    expect(COFFEE_PRICE_ID).toBe("price_1UYpWwGqTruSqV8Te1I5kliJ");
  });

  it("disclosure is commercial tip, not charity / not deductible", () => {
    expect(NON_TAX_DEDUCTIBLE_DISCLOSURE).toMatch(/not a charitable donation/i);
    expect(NON_TAX_DEDUCTIBLE_DISCLOSURE).toMatch(/not tax-deductible/i);
    expect(NON_TAX_DEDUCTIBLE_DISCLOSURE).toMatch(/sole proprietor/i);
    expect(NON_TAX_DEDUCTIBLE_DISCLOSURE).not.toMatch(/501\(c\)\(3\)/);
    expect(NON_TAX_DEDUCTIBLE_DISCLOSURE).not.toMatch(/AuthiChain, Inc\./);
    expect(NON_TAX_DEDUCTIBLE_DISCLOSURE).not.toMatch(
      /50 workspace generations/
    );
    expect(NON_TAX_DEDUCTIBLE_DISCLOSURE).not.toMatch(/never expire/);
    expect(NON_TAX_DEDUCTIBLE_DISCLOSURE).not.toMatch(/qron_launch/);
    expect(NON_TAX_DEDUCTIBLE_DISCLOSURE).not.toMatch(/strainchain_farm/);
  });

  it("hard-codes zero promises", () => {
    expect(COFFEE_PROMISES).toEqual({
      equity: false,
      tokens: false,
      sla: false,
      productEntitlement: false,
      taxDeductible: false,
      charity: false,
    });
  });
});

describe("resolveSupportAmount", () => {
  it("resolves 1× / 3× / 5× presets", () => {
    expect(resolveSupportAmount({ units: 1 })).toEqual({
      ok: true,
      cents: 500,
      units: 1,
      label: "1× coffee ($5.00)",
    });
    expect(resolveSupportAmount({ units: 3 })).toMatchObject({ cents: 1500 });
    expect(resolveSupportAmount({ units: 5 })).toMatchObject({ cents: 2500 });
  });

  it("rejects invalid units", () => {
    expect(resolveSupportAmount({ units: 2 }).ok).toBe(false);
    expect(resolveSupportAmount({ units: 0 }).ok).toBe(false);
    expect(resolveSupportAmount({ units: 1.5 }).ok).toBe(false);
  });

  it("accepts custom USD within bounds", () => {
    const r = resolveSupportAmount({ customUsd: 12.5 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.cents).toBe(1250);
      expect(r.units).toBeNull();
    }
  });

  it("honors amount_cents alias", () => {
    expect(resolveSupportAmount({ amount_cents: 300 })).toMatchObject({
      ok: true,
      cents: 300,
    });
  });

  it("rejects below $3 and above $500", () => {
    expect(resolveSupportAmount({ customUsd: 2.99 }).ok).toBe(false);
    expect(resolveSupportAmount({ customCents: 299 }).ok).toBe(false);
    expect(resolveSupportAmount({ customUsd: 500.01 }).ok).toBe(false);
    expect(resolveSupportAmount({ customCents: 50001 }).ok).toBe(false);
  });

  it("accepts exact min and max", () => {
    expect(resolveSupportAmount({ customCents: 300 }).ok).toBe(true);
    expect(resolveSupportAmount({ customCents: 50000 }).ok).toBe(true);
  });

  it("requires units or custom", () => {
    expect(resolveSupportAmount({}).ok).toBe(false);
  });
});

describe("sanitizeSupporterFields", () => {
  it("strips URLs and truncates", () => {
    const r = sanitizeSupporterFields({
      handle: "  cool_dev!!! https://spam.example  ",
      message: "Great work visit www.evil.com please " + "x".repeat(200),
    });
    expect(r.handle!.length).toBeLessThanOrEqual(HANDLE_MAX);
    expect(r.handle).not.toMatch(/https?:\/\//);
    expect(r.message).not.toMatch(/www\.evil\.com/);
    expect(r.message!.length).toBeLessThanOrEqual(MESSAGE_MAX);
  });

  it("returns nulls for empty fields", () => {
    const r = sanitizeSupporterFields({ handle: "   ", message: "" });
    expect(r.handle).toBeNull();
    expect(r.message).toBeNull();
  });

  it("stripUrls removes common URL shapes", () => {
    expect(stripUrls("hi https://a.com bye")).toBe("hi bye");
    expect(stripUrls("see www.foo.io now")).toBe("see now");
  });
});

describe("negotiateSupportRail", () => {
  it("defaults browsers to html", () => {
    expect(negotiateSupportRail({})).toBe("html");
    expect(
      negotiateSupportRail({ accept: "text/html,application/xhtml+xml" })
    ).toBe("html");
  });

  it("routes Accept: application/json and ?rail=x402 to x402", () => {
    expect(negotiateSupportRail({ accept: "application/json" })).toBe("x402");
    expect(negotiateSupportRail({ rail: "x402" })).toBe("x402");
    expect(negotiateSupportRail({ rail: "USDC" })).toBe("x402");
    expect(negotiateSupportRail({ rail: "agent" })).toBe("x402");
  });
});

describe("buildStripeCheckoutPayload", () => {
  it("builds mode:payment payload with APMs, pay submit, and disclosure", () => {
    const r = buildStripeCheckoutPayload({
      units: 3,
      handle: "@zac",
      message: "Ship it",
      publicAcknowledgement: true,
      origin: "https://authichain.com",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const session = r.session as {
      mode: string;
      submit_type: string;
      automatic_payment_methods: { enabled: boolean };
      line_items: Array<{
        price_data: {
          unit_amount: number;
          currency: string;
          product_data: { description: string };
        };
      }>;
      metadata: Record<string, string>;
      success_url: string;
      custom_text: { submit: { message: string } };
    };
    expect(session.mode).toBe("payment");
    expect(session.submit_type).toBe("pay");
    expect(session.automatic_payment_methods.enabled).toBe(true);
    expect(session.line_items[0].price_data.unit_amount).toBe(1500);
    expect(session.line_items[0].price_data.currency).toBe("usd");
    expect(session.metadata.sku).toBe(SUPPORT_SKU);
    expect(session.metadata.kind).toBe(SUPPORT_KIND);
    expect(session.metadata.non_tax_deductible).toBe("true");
    expect(session.metadata.supporter_handle).toBe("@zac");
    expect(session.success_url).toContain("/api/coffee/return?session_id=");
    expect(session.line_items[0].price_data.product_data.description).toMatch(
      /not tax-deductible/i
    );
    expect(session.custom_text.submit.message).toMatch(/sole proprietor/i);
    const blob = JSON.stringify(session);
    expect(blob).not.toMatch(/AuthiChain, Inc\./);
    expect(blob).not.toMatch(/501\(c\)\(3\)/);
  });

  it("excludes supporter handle and message unless explicit receipt consent is given", () => {
    const optedOut = buildStripeCheckoutPayload({
      units: 1,
      handle: "@supporter",
      message: "Private note",
    });
    expect(optedOut.ok).toBe(true);
    if (optedOut.ok) {
      expect(optedOut.fields).toEqual({ handle: null, message: null });
      expect(JSON.stringify(optedOut.session)).not.toContain("Private note");
      expect(JSON.stringify(optedOut.session)).not.toContain("@supporter");
    }

    const optedIn = buildStripeCheckoutPayload({
      units: 1,
      handle: "@supporter",
      message: "Public note",
      publicAcknowledgement: "true",
    });
    expect(optedIn.ok).toBe(true);
    if (optedIn.ok) {
      expect(optedIn.fields).toEqual({ handle: "@supporter", message: "Public note" });
      expect(JSON.stringify(optedIn.session)).toContain("Public note");
    }
  });

  it("rejects card-testing $0.50 amounts", () => {
    expect(buildStripeCheckoutPayload({ customUsd: 0.5 }).ok).toBe(false);
  });
});

describe("buildX402SupportChallenge", () => {
  it("returns HTTP 402 descriptor with published Base USDC payTo", () => {
    const r = buildX402SupportChallenge({ units: 1 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.status).toBe(402);
    expect(r.payTo).toBe(X402_PUBLISHED_PAY_TO);
    expect(r.body.x402Version).toBe(1);
    const accepts = r.body.accepts as Array<{
      maxAmountRequired: string;
      network: string;
      description: string;
    }>;
    expect(accepts[0].maxAmountRequired).toBe(centsToUsdcAtomic(500));
    expect(accepts[0].network).toBe("base");
    expect(r.headers["PAYMENT-REQUIRED"]).toBeTruthy();
    expect(accepts[0].description).toMatch(/not tax-deductible/i);
  });

  it("defaults to 1× coffee when no amount given", () => {
    const r = buildX402SupportChallenge({});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.amount.cents).toBe(500);
  });

  it("centsToUsdcAtomic maps correctly", () => {
    expect(centsToUsdcAtomic(100)).toBe("1000000");
    expect(centsToUsdcAtomic(5)).toBe("50000");
    expect(centsToUsdcAtomic(500)).toBe("5000000");
  });
});

describe("Proof-of-Coffee Ed25519 receipts", () => {
  it("generates Ed25519 demo keypair with kid", async () => {
    const keys = await generateSupportReceiptKeypair();
    expect(keys.kid).toMatch(/^support-receipt-/);
    expect(keys.publicJwk.crv).toBe("Ed25519");
    expect(keys.publicJwk.alg).toBe("EdDSA");
    expect(keys.privateJwk.d).toBeTruthy();
  });

  it("mints and verifies a fiat paid receipt", async () => {
    const keys = await generateSupportReceiptKeypair();
    const minted = await mintProofOfCoffeeReceipt({
      rail: "fiat",
      paymentStatus: "paid",
      amountCents: 1500,
      handle: "@friend",
      message: "Keep shipping",
      paymentReference: "cs_test_123",
      brand: "authichain",
      kid: keys.kid,
      issuedAt: "2026-11-06T12:00:00.000Z",
      receiptId: "poc_test_fiat_1",
      privateJwk: keys.privateJwk,
    });
    expect(minted.record.type).toBe(RECEIPT_TYPE);
    expect(minted.record.promises).toEqual(COFFEE_PROMISES);
    expect(minted.record.amount.cents).toBe(1500);
    expect(minted.record.supporter.handle).toBe("@friend");
    expect(minted.jws.split(".").length).toBe(3);
    expect(minted.sampleSigner).toBe(false);
    expect(minted.verification.kid).not.toBe(SAMPLE_COFFEE_KID);
    const verified = await verifyProofOfCoffeeReceipt(minted.jws, minted.jwks);
    expect(verified.ok).toBe(true);
    if (verified.ok) expect(verified.record.receiptId).toBe("poc_test_fiat_1");
    const wrongKid = await verifyProofOfCoffeeReceipt(minted.jws, {
      keys: [{ ...keys.publicJwk, kid: "not-the-signed-kid" }],
    });
    expect(wrongKid.ok).toBe(false);
  });

  it("persists one signed receipt per verified paid Stripe session in the existing KV store", async () => {
    const keys = await generateSupportReceiptKeypair();
    const { namespace: COFFEE_RECEIPTS, records } = createCoffeeReceiptNamespace();
    const session = {
      id: "cs_test_paidcoffee123",
      mode: "payment",
      currency: "usd",
      created: 1797500000,
      payment_status: "paid",
      status: "complete",
      amount_total: 1500,
      metadata: {
        kind: SUPPORT_KIND,
        sku: SUPPORT_SKU,
        amount_cents: "1500",
        supporter_handle: "@consented",
        supporter_message: "Thanks",
      },
    };
    const env = {
      COFFEE_RECEIPTS,
      COFFEE_RECEIPT_PRIVATE_JWK: JSON.stringify(keys.privateJwk),
    };
    const first = await persistCoffeeReceiptForPaidSession(session, env);
    const repeated = await persistCoffeeReceiptForPaidSession(session, env);
    expect(first.status).toBe("signed");
    expect(repeated.status).toBe("signed");
    if (first.status !== "signed" || repeated.status !== "signed") return;
    expect(first.receiptId).toBe(repeated.receiptId);
    expect(first.receipt.jws).toBe(repeated.receipt.jws);
    expect(records.size).toBe(1);

    const fetched = await coffeeReceiptResponse(
      new Request(`https://authichain.com/api/coffee/receipt?receipt_id=${first.receiptId}`),
      { COFFEE_RECEIPTS }
    );
    expect(fetched.status).toBe(200);
    const body = await fetched.json() as typeof first;
    expect(body.status).toBe("signed");
    if (body.status === "signed") {
      expect((await verifyProofOfCoffeeReceipt(body.receipt.jws, body.receipt.jwks)).ok).toBe(true);
      expect(body.receipt.record.supporter.handle).toBe("@consented");
    }
  });

  it("stores a paid-but-unbound status without minting a sample or false live signature", async () => {
    const { namespace: COFFEE_RECEIPTS } = createCoffeeReceiptNamespace();
    const session = {
      id: "cs_test_paidunbound123",
      mode: "payment",
      currency: "usd",
      created: 1797500000,
      payment_status: "paid",
      status: "complete",
      amount_total: 500,
      metadata: {
        kind: SUPPORT_KIND,
        sku: SUPPORT_SKU,
        amount_cents: "500",
      },
    };
    const stored = await persistCoffeeReceiptForPaidSession(session, { COFFEE_RECEIPTS });
    expect(stored.status).toBe("paid_unbound");
    const response = await coffeeReceiptResponse(
      new Request(`https://authichain.com/api/coffee/receipt?receipt_id=${stored.receiptId}`),
      { COFFEE_RECEIPTS }
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "paid_unbound",
      receiptId: stored.receiptId,
    });

    const keys = await generateSupportReceiptKeypair();
    const upgraded = await persistCoffeeReceiptForPaidSession(session, {
      COFFEE_RECEIPTS,
      COFFEE_RECEIPT_PRIVATE_JWK: JSON.stringify(keys.privateJwk),
    });
    expect(upgraded.status).toBe("signed");
    expect(upgraded.receiptId).toBe(stored.receiptId);

    const upgradedResponse = await coffeeReceiptResponse(
      new Request(`https://authichain.com/api/coffee/receipt?receipt_id=${stored.receiptId}`),
      { COFFEE_RECEIPTS }
    );
    expect(upgradedResponse.status).toBe(200);
    const upgradedBody = await upgradedResponse.json() as { status: string; receipt?: { jws: string; jwks: { keys: unknown[] } } };
    expect(upgradedBody.status).toBe("signed");
    expect(upgradedBody.receipt?.jws).toBeTruthy();
  });

  it("verifies Stripe at the return endpoint before storing and redirecting", async () => {
    const keys = await generateSupportReceiptKeypair();
    const { namespace: COFFEE_RECEIPTS, records } = createCoffeeReceiptNamespace();
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      id: "cs_test_paidreturn123",
      mode: "payment",
      currency: "usd",
      created: 1797500000,
      payment_status: "paid",
      status: "complete",
      amount_total: 500,
      metadata: { kind: SUPPORT_KIND, sku: SUPPORT_SKU, amount_cents: "500" },
    }), { status: 200 })) as unknown as typeof fetch;
    const response = await coffeeReturnResponse(
      new Request("https://authichain.com/api/coffee/return?session_id=cs_test_paidreturn123"),
      {
        STRIPE_SECRET_KEY: "sk_test_x",
        COFFEE_RECEIPT_PRIVATE_JWK: JSON.stringify(keys.privateJwk),
        COFFEE_RECEIPTS,
      },
      fetchImpl
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("/coffee?thanks=1&receipt_id=poc_");
    expect(response.headers.get("location")).toMatch(/receipt_id=poc_[a-f0-9]{64}$/);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(records.size).toBe(1);
  });

  it("derives a stable receipt ID from a Stripe session reference", async () => {
    const first = await coffeeReceiptIdForSession("cs_test_receiptstable123");
    const second = await coffeeReceiptIdForSession("cs_test_receiptstable123");
    const other = await coffeeReceiptIdForSession("cs_test_receiptstable124");
    expect(first).toBe(second);
    expect(first).not.toBe(other);
    expect(first).toMatch(/^poc_[a-f0-9]{64}$/);
  });

  it("mints x402 settled receipt", async () => {
    const keys = await generateSupportReceiptKeypair();
    const minted = await mintProofOfCoffeeReceipt({
      rail: "x402",
      paymentStatus: "settled",
      amountCents: 500,
      paymentReference: "0xabc",
      kid: keys.kid,
      privateJwk: keys.privateJwk,
    });
    expect(minted.record.rail).toBe("x402");
    expect(minted.record.amount.currency).toBe("USDC");
    expect(minted.record.payment.network).toBe("base");
    expect(
      (await verifyProofOfCoffeeReceipt(minted.jws, keys.publicJwk)).ok
    ).toBe(true);
  });

  it("refuses unpaid fiat mint", async () => {
    await expect(
      mintProofOfCoffeeReceipt({
        rail: "fiat",
        paymentStatus: "unpaid",
        amountCents: 500,
      })
    ).rejects.toThrow(/paymentStatus === "paid"/);
  });

  it("detects tampered payload", async () => {
    const keys = await generateSupportReceiptKeypair();
    const minted = await mintProofOfCoffeeReceipt({
      rail: "fiat",
      paymentStatus: "paid",
      amountCents: 500,
      receiptId: "poc_tamper",
      privateJwk: keys.privateJwk,
    });
    const parts = minted.jws.split(".");
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString());
    payload.amount.cents = 99999;
    const tampered = `${parts[0]}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${parts[2]}`;
    const verified = await verifyProofOfCoffeeReceipt(tampered, minted.jwks);
    expect(verified.ok).toBe(false);
  });

  it("fails closed when COFFEE_RECEIPT_PRIVATE_JWK is unset", async () => {
    await expect(
      mintProofOfCoffeeReceipt({
        rail: "fiat",
        paymentStatus: "paid",
        amountCents: 500,
        receiptId: "poc_unbound",
      })
    ).rejects.toThrow(/COFFEE_RECEIPT_PRIVATE_JWK is not bound/);
    expect(parseCoffeeReceiptPrivateJwk(undefined)).toBeNull();
    expect(parseCoffeeReceiptPrivateJwk("{not-json")).toBeNull();
    expect(SAMPLE_COFFEE_JWKS.keys[0]?.d).toBeUndefined();
    expect(LIVE_COFFEE_RECEIPT_PUBLIC_JWK.kid).toBe(LIVE_COFFEE_RECEIPT_KID);
    expect(LIVE_COFFEE_RECEIPT_PUBLIC_JWK.d).toBeUndefined();
    const jwks = coffeeJwksForEnv();
    expect(jwks.liveBound).toBe(false);
    expect(jwks.keys.map(k => k.kid)).toEqual(
      expect.arrayContaining([LIVE_COFFEE_RECEIPT_KID, SAMPLE_COFFEE_KID])
    );
    expect(jwks.keys.every(k => !k.d)).toBe(true);
  });

  it("verifies the static pre-signed sample receipt against the public JWKS", async () => {
    const sample = buildSampleCoffeeReceipt();
    expect(sample.sampleOnly).toBe(true);
    expect(sample.signer.kid).toBe(SAMPLE_COFFEE_KID);
    expect(SAMPLE_COFFEE_PUBLIC_JWK.kid).toBe(SAMPLE_COFFEE_KID);
    expect(SAMPLE_COFFEE_PUBLIC_JWK.d).toBeUndefined();
    const verified = await verifyProofOfCoffeeReceipt(
      sample.jws,
      SAMPLE_COFFEE_JWKS
    );
    expect(verified.ok).toBe(true);
  });

  it("RFC 7515 §5.1 WebCrypto verifies minted and sample receipts on header.payload", async () => {
    const keys = await generateSupportReceiptKeypair();
    const minted = await mintProofOfCoffeeReceipt({
      rail: "fiat",
      paymentStatus: "paid",
      amountCents: 500,
      receiptId: "poc_rfc7515",
      kid: keys.kid,
      privateJwk: keys.privateJwk,
    });

    const verifySigningInput = async (
      jws: string,
      publicJwk: { x: string }
    ) => {
      const [h64, p64, s64] = jws.split(".");
      const pubKey = await crypto.subtle.importKey(
        "jwk",
        { kty: "OKP", crv: "Ed25519", x: publicJwk.x },
        { name: "Ed25519" },
        false,
        ["verify"]
      );
      const sigBytes = Buffer.from(s64, "base64url");
      const signingInput = new TextEncoder().encode(`${h64}.${p64}`);
      expect(Buffer.from(coffeeJwsSigningInput(h64, p64))).toEqual(
        Buffer.from(signingInput)
      );
      return crypto.subtle.verify("Ed25519", pubKey, sigBytes, signingInput);
    };

    expect(await verifySigningInput(minted.jws, keys.publicJwk)).toBe(true);
    expect(
      await verifySigningInput(
        SAMPLE_COFFEE_RECEIPT.jws,
        SAMPLE_COFFEE_PUBLIC_JWK
      )
    ).toBe(true);
    expect(
      await verifySigningInput(
        buildSampleCoffeeReceipt().jws,
        SAMPLE_COFFEE_JWKS.keys[0]!
      )
    ).toBe(true);
  });

  it("rejects a tampered protected header with the same payload and signature", async () => {
    const keys = await generateSupportReceiptKeypair();
    const minted = await mintProofOfCoffeeReceipt({
      rail: "fiat",
      paymentStatus: "paid",
      amountCents: 500,
      receiptId: "poc_header_tamper",
      kid: keys.kid,
      privateJwk: keys.privateJwk,
    });
    const [h64, p64, s64] = minted.jws.split(".");
    const header = JSON.parse(
      Buffer.from(h64, "base64url").toString("utf8")
    ) as Record<string, unknown>;
    const swappedKid = Buffer.from(
      JSON.stringify({ ...header, kid: "forged-kid" }),
      "utf8"
    ).toString("base64url");
    const extraField = Buffer.from(
      JSON.stringify({ ...header, cty: "json" }),
      "utf8"
    ).toString("base64url");
    expect(
      (
        await verifyProofOfCoffeeReceipt(
          `${swappedKid}.${p64}.${s64}`,
          minted.jwks
        )
      ).ok
    ).toBe(false);
    expect(
      (
        await verifyProofOfCoffeeReceipt(
          `${extraField}.${p64}.${s64}`,
          minted.jwks
        )
      ).ok
    ).toBe(false);
  });

  it("publishes bound live public key plus the sample kid", async () => {
    const keys = await generateSupportReceiptKeypair();
    const jwks = coffeeJwksForEnv({
      COFFEE_RECEIPT_PRIVATE_JWK: JSON.stringify(keys.privateJwk),
    });
    expect(jwks.liveBound).toBe(true);
    expect(jwks.keys.map(k => k.kid)).toEqual(
      expect.arrayContaining([
        keys.kid,
        LIVE_COFFEE_RECEIPT_KID,
        SAMPLE_COFFEE_KID,
      ])
    );
  });
});

describe("paid session gate & thanks state", () => {
  it("isCoffeePaidSession requires paid + complete + coffee_support", () => {
    expect(
      isCoffeePaidSession({
        payment_status: "paid",
        status: "complete",
        metadata: { kind: SUPPORT_KIND },
      })
    ).toBe(true);
    expect(
      isCoffeePaidSession({
        payment_status: "unpaid",
        status: "complete",
        metadata: { kind: SUPPORT_KIND },
      })
    ).toBe(false);
    expect(
      isCoffeePaidSession({
        payment_status: "paid",
        status: "open",
        metadata: { kind: SUPPORT_KIND },
      })
    ).toBe(false);
    expect(
      isCoffeePaidSession({
        payment_status: "paid",
        status: "complete",
        metadata: { kind: "starter" },
      })
    ).toBe(false);
  });

  it("thanks=1 alone does not flip to paid receipt state", () => {
    expect(resolveCoffeePageMode({ thanksQuery: true, sessionId: null })).toBe(
      "buy"
    );
    expect(
      resolveCoffeePageMode({
        thanksQuery: true,
        sessionId: "cs_test_forged",
        paidSession: false,
      })
    ).toBe("buy");
  });

  it("verified paid session flips to Thanks for the coffee", () => {
    expect(
      resolveCoffeePageMode({
        thanksQuery: true,
        sessionId: "cs_test_paid",
        paidSession: true,
      })
    ).toBe("paid_thanks");
    expect(THANKS_COPY).toBe("Thanks for the coffee");
    expect(BUY_HEADING).toMatch(/Buy AuthiChain a coffee/i);
  });

  it("returning cookie is UX-only and ignored when a session_id is present", () => {
    expect(
      resolveCoffeePageMode({
        cookieFlag: { receiptId: "poc_abc", ts: 1 },
      })
    ).toBe("returning_thanks");
    expect(
      resolveCoffeePageMode({
        sessionId: "cs_test_forged",
        paidSession: false,
        cookieFlag: { receiptId: "poc_abc", ts: 1 },
      })
    ).toBe("buy");
  });

  it("serializes a non-PII thanks cookie", () => {
    const cookie = serializeCoffeeThanksCookie({
      receiptId: "poc_abc123",
      ts: 1730000000000,
    });
    expect(cookie).toContain("ac_coffee_thanks=");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Secure");
    expect(cookie.toLowerCase()).not.toContain("httponly");
    expect(cookie).not.toMatch(/@/);
    expect(parseCoffeeThanksCookie(cookie)).toEqual({
      receiptId: "poc_abc123",
      ts: 1730000000000,
    });
    expect(parseCoffeeThanksFlag("not-a-flag")).toBeNull();
  });
});

describe("Stripe checkout create / retrieve fail closed", () => {
  it("fails closed without Stripe credentials instead of changing the selected amount", async () => {
    const r = await createCoffeeCheckoutSession({
      units: 1,
      idempotencyKey: "123e4567-e89b-42d3-a456-426614174000",
    });
    expect(r).toMatchObject({ ok: false, status: 503 });
    if (!r.ok) expect(r.error).toMatch(/no payment link fallback/i);
  });

  it("returns the Checkout URL when Stripe succeeds", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            url: "https://checkout.stripe.com/c/pay/cs_test_x",
          }),
          { status: 200 }
        )
    );
    const r = await createCoffeeCheckoutSession({
      units: 5,
      stripeSecretKey: "sk_test_x",
      idempotencyKey: "123e4567-e89b-42d3-a456-426614174000",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(r).toMatchObject({
      ok: true,
      url: "https://checkout.stripe.com/c/pay/cs_test_x",
      via: "stripe",
      amountCents: 2500,
    });
    const init = fetchImpl.mock.calls[0][1] as { body: URLSearchParams; headers: Record<string, string> };
    expect(init.headers["Idempotency-Key"]).toBe("123e4567-e89b-42d3-a456-426614174000");
    const body = decodeURIComponent(String(init.body));
    expect(body).toContain("metadata[kind]=coffee_support");
    expect(body).toContain("submit_type=pay");
    expect(body).not.toContain("automatic_payment_methods");
    expect(body).toContain(
      "success_url=https://authichain.com/api/coffee/return?session_id={CHECKOUT_SESSION_ID}"
    );
    expect(body).not.toContain("/coffee/coffee");
  });

  it("returns 503 on Stripe network errors without opening a different payment link", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    const r = await createCoffeeCheckoutSession({
      units: 1,
      stripeSecretKey: "sk_test_x",
      idempotencyKey: "123e4567-e89b-42d3-a456-426614174000",
      fetchImpl,
    });
    expect(r).toMatchObject({ ok: false, status: 503 });
  });

  it("GET checkout health never creates a session", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const res = await coffeeCheckoutResponse(
      new Request("https://authichain.com/api/coffee/checkout"),
      { STRIPE_SECRET_KEY: "sk_test_x" },
      fetchImpl
    );
    expect(res.status).toBe(200);
    expect(fetchImpl).not.toHaveBeenCalled();
    const body = (await res.json()) as { methods: string[] };
    expect(body.methods).toContain("POST");
  });

  it("form and JSON checkout both fail closed when Stripe is unavailable", async () => {
    const idempotencyKey = "123e4567-e89b-42d3-a456-426614174000";
    const resForm = await coffeeCheckoutResponse(
      new Request("https://authichain.com/api/coffee/checkout", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ units: "1", idempotencyKey }).toString(),
      })
    );
    expect(resForm.status).toBe(503);
    expect(resForm.headers.get("location")).toBeNull();

    const resJson = await coffeeCheckoutResponse(
      new Request("https://authichain.com/api/coffee/checkout", {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({ units: 1, idempotencyKey }),
      })
    );
    expect(resJson.status).toBe(503);
    expect(await resJson.json()).toMatchObject({ error: expect.stringMatching(/checkout is temporarily unavailable/i) });
  });

  it("POST invalid amount is 400 not 500", async () => {
    const res = await coffeeCheckoutResponse(
      new Request("https://authichain.com/api/coffee/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ customUsd: 0.5 }),
      })
    );
    expect(res.status).toBe(400);
  });

  it("retrieveCoffeeCheckoutSession fail-closes on a forged id", async () => {
    expect(
      await retrieveCoffeeCheckoutSession("sk_test", "not-a-session")
    ).toBeNull();
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: "nope" } }), {
          status: 404,
        })
    ) as unknown as typeof fetch;
    expect(
      await retrieveCoffeeCheckoutSession(
        "sk_test",
        "cs_test_forgedabc",
        fetchImpl
      )
    ).toBeNull();
  });
});
