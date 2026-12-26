import { describe, it, expect, afterEach } from "vitest";
import { vi } from "vitest";
import {
  usdToAtomic,
  buildPaymentRequired,
  compactPaymentRequiredForHeader,
  headerBazaarCandidates,
  X402_HEADER_BAZAAR_BUDGET_BYTES,
  parsePaymentHeader,
  verifyPaymentProof,
  wouldExceedCap,
  dailyCapUsd,
  settlePayment,
  payaiAuthorization,
  decodeFacilitatorPaymentPayload,
  attachResourceToPaymentPayload,
  resolveX402Asset,
  x402HealthReport,
  x402Catalog,
  x402OpenApiDocument,
  signalOpenApiOverlay,
  x402ScanFanout,
  BASE_USDC_ASSET,
  toFacilitatorV1Payload,
  readPaymentProofHeader,
  X402_PUBLISHED_PAY_TO,
  X402_DISCOVERY_EXAMPLE_SEAL_ID,
  X402_PAID_OUTPUT_EXAMPLE_CHECKED_AT,
  isDiscoveryExampleSealId,
  x402BazaarDiscovery,
  x402PaidOutputExample,
  x402AgentCard,
  type PaymentRequirement,
} from "./x402";
import { planPaymentLink } from "./plans";
import { sealBaseline } from "./seal-baseline";

const PAYER = "0x1234567890abcdef1234567890abcdef12345678";
const req: PaymentRequirement = {
  scheme: "exact",
  network: "polygon",
  maxAmountRequired: usdToAtomic(0.05),
  resource: "https://authichain.govchain.us/api/v1/agent-verify",
  description: "verify",
  payTo: "0xabc",
  asset: "USDC",
  mimeType: "application/json",
};

const proofHeader = (p: Record<string, unknown>) =>
  Buffer.from(JSON.stringify(p)).toString("base64");

afterEach(() => {
  delete process.env.X402_FACILITATOR_URL;
  delete process.env.X402_NETWORK;
  delete process.env.X402_USDC_ASSET;
  delete process.env.X402_PRICE_USD;
  delete process.env.X402_PAY_TO;
  delete process.env.X402_DAILY_CAP_USD;
  vi.restoreAllMocks();
});

describe("usdToAtomic", () => {
  it("converts USD to 6-decimal atomic units", () => {
    expect(usdToAtomic(0.05)).toBe("50000");
    expect(usdToAtomic(1)).toBe("1000000");
  });
  it("rejects negatives", () => {
    expect(() => usdToAtomic(-1)).toThrow();
  });
});

describe("buildPaymentRequired", () => {
  it("returns a 402 with one exact requirement", () => {
    const r = buildPaymentRequired({
      resource: "https://x/y",
      priceUsd: 0.05,
      payTo: "0xabc",
    });
    expect(r.status).toBe(402);
    expect(r.body.accepts).toHaveLength(1);
    expect(r.body.accepts[0].maxAmountRequired).toBe("50000");
    expect(r.body.accepts[0].network).toBe("base");
    expect(r.body.accepts[0].asset).toBe(BASE_USDC_ASSET);
    expect(r.body.accepts[0].extra).toEqual({
      name: "USD Coin",
      version: "2",
    });
  });

  it("declares bazaar discovery on the 402 without a facilitator URL", () => {
    const r = buildPaymentRequired({
      resource: "https://authichain.govchain.us/api/x402",
      priceUsd: 0.05,
      payTo: "0xabc",
    });
    expect(r.body.extensions.bazaar.info.input.method).toBe("POST");
    expect(r.body.extensions.bazaar.info.input.bodyType).toBe("json");
    expect(r.body.extensions.bazaar.schema["required"]).toEqual(["input"]);
    expect(r.body.extensions.bazaar.info.input.body.sealId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(
      isDiscoveryExampleSealId(r.body.extensions.bazaar.info.input.body.sealId)
    ).toBe(true);
    expect(x402BazaarDiscovery().bazaar.info.input.body.sealId).toBe(
      X402_DISCOVERY_EXAMPLE_SEAL_ID
    );
    expect(
      isDiscoveryExampleSealId("11111111-2222-4333-8444-555555555555")
    ).toBe(false);
    expect(isDiscoveryExampleSealId("demo")).toBe(true);
    expect(isDiscoveryExampleSealId("DEMO")).toBe(true);
    expect(isDiscoveryExampleSealId("probe")).toBe(false);
    expect(r.body.accepts[0].outputSchema).toEqual(
      r.body.extensions.bazaar.info
    );
    const blob = JSON.stringify(r.body).toLowerCase();
    expect(blob).not.toContain("facilitator.payai");
    expect(blob).not.toContain("x402_facilitator_url");
  });

  it("puts a v2 PAYMENT-REQUIRED header that matches the unpaid JSON crawlers read", () => {
    const r = buildPaymentRequired({
      resource: "https://authichain.govchain.us/api/x402",
      priceUsd: 0.05,
      payTo: "0xabc0000000000000000000000000000000000001",
      facilitator: "https://facilitator.payai.network",
    });
    expect(r.headers["PAYMENT-REQUIRED"]).toBeTruthy();
    expect(r.body.x402Version).toBe(1);
    expect(r.v2.x402Version).toBe(2);
    expect(r.v2.resource.url).toBe("https://authichain.govchain.us/api/x402");
    expect(r.v2.resource.serviceName).toBe("AuthiChain");
    expect(r.v2.accepts[0].network).toBe("eip155:8453");
    expect(r.v2.accepts[0].amount).toBe("50000");
    expect(r.v2.accepts[0].outputSchema.input.type).toBe("http");
    expect(r.v2.accepts[0].outputSchema.input.method).toBe("POST");
    expect(r.v2.accepts[0]).not.toHaveProperty("resource");
    expect(r.v2.accepts[0]).not.toHaveProperty("description");
    expect(r.v2.accepts[0]).not.toHaveProperty("mimeType");
    expect(r.v2.accepts[0]).not.toHaveProperty("maxAmountRequired");
    expect(r.v2.extensions.bazaar.info.input.method).toBe("POST");
    const decoded = JSON.parse(
      Buffer.from(r.headers["PAYMENT-REQUIRED"], "base64").toString("utf8")
    ) as typeof r.v2;
    // Header = same terms, minus outputSchema, plus a bounded bazaar.
    expect(decoded).toEqual(compactPaymentRequiredForHeader(r.v2));
    expect(decoded.accepts[0]).not.toHaveProperty("outputSchema");
    expect(decoded.extensions.bazaar.info.input.method).toBe("POST");
    expect(r.headers["PAYMENT-REQUIRED"].length).toBeLessThanOrEqual(
      X402_HEADER_BAZAAR_BUDGET_BYTES
    );
    expect(decoded.accepts[0].amount).toBe("50000");
    expect(r.v2.accepts[0].extra?.facilitator).toBe(
      "https://facilitator.payai.network"
    );
    expect(decoded.accepts[0].extra?.facilitator).toBe(
      "https://facilitator.payai.network"
    );
    // v1 settle requirement is unchanged (EIP-712 domain only).
    expect(r.body.accepts[0].extra).toEqual({ name: "USD Coin", version: "2" });
  });

  it("does not advertise a facilitator unless the worker opts in", () => {
    const r = buildPaymentRequired({
      resource: "https://authichain.govchain.us/api/x402",
      priceUsd: 0.05,
      payTo: "0xabc0000000000000000000000000000000000001",
    });
    expect(r.v2.accepts[0].extra).toEqual({ name: "USD Coin", version: "2" });
    expect(JSON.stringify(r.v2).toLowerCase()).not.toContain("facilitator");
  });

  it("compact header keeps non-bazaar extensions and drops only schema-bearing fields", () => {
    const c = compactPaymentRequiredForHeader({
      x402Version: 2,
      accepts: [{ amount: "1", outputSchema: { big: true }, extra: { a: 1 } }],
      extensions: { bazaar: { schema: {} }, other: { info: { x: 1 } } },
    });
    expect(c).toEqual({
      x402Version: 2,
      accepts: [{ amount: "1", extra: { a: 1 } }],
      extensions: { other: { info: { x: 1 } } },
    });
  });

  it("compact header keeps the largest bazaar variant that fits the budget", () => {
    const input = { type: "http", method: "POST", bodyType: "json", body: { a: 1 } };
    const schema = {
      type: "object",
      required: ["input"],
      properties: { input: { type: "object" }, output: { type: "object" } },
    };
    const small = compactPaymentRequiredForHeader({
      x402Version: 2,
      accepts: [{ amount: "1" }],
      extensions: { bazaar: { info: { input, output: { example: { ok: 1 } } }, schema } },
    }) as { extensions: { bazaar: unknown } };
    expect(small.extensions.bazaar).toEqual({
      info: { input, output: { example: { ok: 1 } } },
      schema,
    });
    const big = compactPaymentRequiredForHeader({
      x402Version: 2,
      accepts: [{ amount: "1" }],
      extensions: {
        bazaar: {
          discoverable: true,
          info: { input, output: { example: { blob: "x".repeat(9000) } } },
          schema,
        },
      },
    }) as { accepts: Array<{ amount: string }>; extensions: { bazaar: unknown } };
    expect(big.accepts[0].amount).toBe("1");
    expect(big.extensions.bazaar).toEqual({
      discoverable: true,
      info: { input },
      schema: { ...schema, properties: { input: { type: "object" } }, required: ["input"] },
    });
    const huge = compactPaymentRequiredForHeader({
      x402Version: 2,
      accepts: [{ amount: "1" }],
      extensions: { bazaar: { info: { input: { body: "y".repeat(9000) } } } },
    });
    expect(huge).toEqual({ x402Version: 2, accepts: [{ amount: "1" }] });
    expect(headerBazaarCandidates({ schema: {} })).toEqual([]);
  });

  it("indexes PayAI search words evidence and verification on the unpaid v2 resource", () => {
    const r = buildPaymentRequired({
      resource: "https://authichain.com/api/x402",
      priceUsd: 0.05,
      payTo: "0xabc0000000000000000000000000000000000001",
    });
    const description = r.v2.resource.description.toLowerCase();
    expect(description).toContain("evidence");
    expect(description).toContain("verification");
    expect(description).toContain("not real-world truth");
    expect(r.v2.resource.tags).toEqual(
      expect.arrayContaining(["verification", "authenticity", "evidence"])
    );
    expect(JSON.stringify(r.v2).toLowerCase()).not.toContain(
      "authenticityscore"
    );
    expect(r.v2.accepts[0].amount).toBe("50000");
    expect(r.v2.accepts[0].payTo).toBe(
      "0xabc0000000000000000000000000000000000001"
    );
  });

  it("unpaid v2 JSON has the CDP Bazaar validate preflight fields", () => {
    const r = buildPaymentRequired({
      resource: "https://authichain.govchain.us/api/x402",
      priceUsd: 0.05,
      payTo: "0xabc0000000000000000000000000000000000001",
    });
    const unpaid = r.v2;
    const accept = unpaid.accepts[0];
    expect(unpaid.x402Version).toBe(2);
    expect(unpaid.resource.url).toMatch(/^https:\/\//);
    expect(unpaid.resource.description).toBeTruthy();
    expect(unpaid.resource.mimeType).toBe("application/json");
    expect(accept.scheme).toBe("exact");
    expect(accept.network).toBe("eip155:8453");
    expect(accept.asset).toMatch(/^0x[a-fA-F0-9]{40}$/);
    expect(accept.amount).toMatch(/^[1-9][0-9]*$/);
    expect(accept.payTo).toMatch(/^0x[a-fA-F0-9]{40}$/);
    expect(accept.maxTimeoutSeconds).toBeGreaterThan(0);
    expect(accept.outputSchema.input.type).toBe("http");
    expect(accept.outputSchema.input.method).toBe("POST");
    expect(unpaid.extensions.bazaar.info.input.type).toBe("http");
    expect(unpaid.extensions.bazaar.info.input.method).toBe("POST");
    expect(unpaid.extensions.bazaar.info.output.example).toBeTruthy();
    expect(unpaid.extensions.bazaar.schema).toMatchObject({
      type: "object",
      required: ["input"],
    });
    expect(unpaid.extensions.bazaar.schema.properties).toHaveProperty("input");
  });

  it("advertises the paid HTTP body on v2 outputSchema.output, not the bazaar wrapper", () => {
    const r = buildPaymentRequired({
      resource: "https://authichain.govchain.us/api/x402",
      priceUsd: 0.05,
      payTo: "0xabc0000000000000000000000000000000000001",
    });
    const advertised = r.v2.accepts[0].outputSchema.output;
    const bazaarOut = r.v2.extensions.bazaar.info.output;
    expect(r.body.accepts[0].outputSchema).toEqual(
      r.body.extensions.bazaar.info
    );
    expect(bazaarOut).toEqual({
      type: "json",
      example: x402PaidOutputExample(),
    });
    expect(advertised).toEqual(x402PaidOutputExample());
    expect(advertised).not.toHaveProperty("example");
    expect(advertised).not.toHaveProperty("type");
    expect("authenticityScore" in advertised).toBe(false);
    expect(JSON.stringify(r.v2.accepts[0].outputSchema)).not.toMatch(
      /authenticityScore/i
    );
    expect(JSON.stringify(bazaarOut.example)).not.toMatch(/authenticityScore/i);

    const paid = {
      ...sealBaseline(null, X402_PAID_OUTPUT_EXAMPLE_CHECKED_AT),
      subject: X402_DISCOVERY_EXAMPLE_SEAL_ID,
      settlement: advertised.settlement,
      timestamp: advertised.timestamp,
    };
    const missing = flattenObjectPaths(advertised).filter(
      path => !hasObjectPath(paid, path)
    );
    expect(missing).toEqual([]);
    expect(advertised.verified).toBe(false);
    expect(advertised.baseline.verdict).toBe("unsigned");
    expect(advertised.baseline.evidence.record).toBeNull();
  });
});

function flattenObjectPaths(value: unknown, prefix = ""): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return prefix ? [prefix] : [];
  }
  const keys = Object.keys(value as object);
  const out: string[] = [];
  if (prefix) out.push(prefix);
  if (keys.length === 0 && prefix) return out;
  for (const key of keys) {
    out.push(
      ...flattenObjectPaths(
        (value as Record<string, unknown>)[key],
        prefix ? `${prefix}.${key}` : key
      )
    );
  }
  return out;
}

function hasObjectPath(value: unknown, path: string): boolean {
  let cur: unknown = value;
  for (const part of path.split(".")) {
    if (
      cur === null ||
      typeof cur !== "object" ||
      Array.isArray(cur) ||
      !(part in (cur as object))
    ) {
      return false;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return true;
}

describe("resolveX402Asset", () => {
  it("uses official Base USDC when the ticker or nothing is set", () => {
    expect(resolveX402Asset("base")).toBe(BASE_USDC_ASSET);
    expect(resolveX402Asset("base", "USDC")).toBe(BASE_USDC_ASSET);
  });
  it("honors an explicit 0x asset", () => {
    const other = "0x1111111111111111111111111111111111111111";
    expect(resolveX402Asset("base", other)).toBe(other);
    process.env.X402_USDC_ASSET = other;
    expect(resolveX402Asset("base")).toBe(other);
  });
});

describe("parsePaymentHeader", () => {
  it("decodes a valid base64 JSON proof", () => {
    const p = parsePaymentHeader(
      proofHeader({ network: "polygon", payer: PAYER, amount: "50000" })
    );
    expect(p?.payer).toBe(PAYER);
  });
  it("returns null for missing/garbage/incomplete", () => {
    expect(parsePaymentHeader(null)).toBeNull();
    expect(parsePaymentHeader("not-base64-json!!")).toBeNull();
    expect(parsePaymentHeader(proofHeader({ payer: PAYER }))).toBeNull(); // no amount/network
  });
  it("flattens an official x402 exact payload", () => {
    const p = parsePaymentHeader(
      proofHeader({
        x402Version: 1,
        scheme: "exact",
        network: "base",
        payload: {
          signature: "0xabc",
          authorization: { from: PAYER, to: "0xdef", value: "50000" },
        },
      })
    );
    expect(p).toMatchObject({
      scheme: "exact",
      network: "base",
      payer: PAYER,
      amount: "50000",
      signature: "0xabc",
    });
  });
  it("flattens an x402 v2 PAYMENT-SIGNATURE envelope", () => {
    const p = parsePaymentHeader(
      proofHeader({
        x402Version: 2,
        accepted: {
          scheme: "exact",
          network: "eip155:8453",
          amount: "50000",
        },
        payload: {
          signature: "0xabc",
          authorization: { from: PAYER, to: "0xdef", value: "50000" },
        },
      })
    );
    expect(p).toMatchObject({
      scheme: "exact",
      network: "eip155:8453",
      payer: PAYER,
      amount: "50000",
      signature: "0xabc",
    });
  });
});

describe("verifyPaymentProof", () => {
  it("accepts a sufficient, well-formed payment (dev mode)", () => {
    const v = verifyPaymentProof(
      { scheme: "exact", network: "polygon", payer: PAYER, amount: "50000" },
      req
    );
    expect(v.valid).toBe(true);
    expect(v.amount).toBe(50000n);
  });
  it("treats Base CAIP-2 as the same network as v1 base", () => {
    const baseReq = {
      ...req,
      network: "base",
      asset: BASE_USDC_ASSET,
    };
    const v = verifyPaymentProof(
      {
        scheme: "exact",
        network: "eip155:8453",
        payer: PAYER,
        amount: "50000",
      },
      baseReq
    );
    expect(v.valid).toBe(true);
  });
  it("rejects underpayment, wrong network, bad payer", () => {
    expect(
      verifyPaymentProof(
        { scheme: "exact", network: "polygon", payer: PAYER, amount: "40000" },
        req
      ).valid
    ).toBe(false);
    expect(
      verifyPaymentProof(
        { scheme: "exact", network: "base", payer: PAYER, amount: "50000" },
        req
      ).valid
    ).toBe(false);
    expect(
      verifyPaymentProof(
        {
          scheme: "exact",
          network: "polygon",
          payer: "0xbad",
          amount: "50000",
        },
        req
      ).valid
    ).toBe(false);
  });
  it("requires settlement proof when a facilitator is configured", () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    const v = verifyPaymentProof(
      { scheme: "exact", network: "polygon", payer: PAYER, amount: "50000" },
      req
    );
    expect(v.valid).toBe(false);
    expect(v.reason).toMatch(/settlement/);
  });
});

describe("wouldExceedCap", () => {
  it("flags only when over the cap", () => {
    expect(wouldExceedCap(9_000000n, 50000n, 10_000000n)).toBe(false);
    expect(wouldExceedCap(9_990000n, 50000n, 10_000000n)).toBe(true);
  });
});

describe("buildPaymentRequired network", () => {
  it("defaults to base and honors X402_NETWORK", () => {
    expect(
      buildPaymentRequired({ resource: "r", priceUsd: 0.05, payTo: "0xabc" })
        .body.accepts[0].network
    ).toBe("base");
    process.env.X402_NETWORK = "polygon";
    expect(
      buildPaymentRequired({ resource: "r", priceUsd: 0.05, payTo: "0xabc" })
        .body.accepts[0].network
    ).toBe("polygon");
  });
});

describe("settlePayment (facilitator)", () => {
  it("is dev-mode (settled but NOT trustless) when no facilitator is configured", async () => {
    delete process.env.X402_FACILITATOR_URL;
    const s = await settlePayment("proof", req);
    expect(s).toMatchObject({ settled: true, trustless: false });
  });

  it("keeps the facilitator errorReason on a refused settle", async () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          success: false,
          errorReason: "free_tier_exhausted: top up",
          errorMessage: "x",
        }),
        { status: 403, headers: { "content-type": "application/json" } }
      )
    );
    const s = await settlePayment("proof", req);
    expect(s).toMatchObject({
      settled: false,
      trustless: true,
      reason: "facilitator_http_403:free_tier_exhausted_top_up",
    });
  });

  it("labels a non-JSON refusal without echoing the body", async () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html>Attention Required</html>", { status: 403 })
    );
    const s = await settlePayment("proof", req);
    expect(s.reason).toBe("facilitator_http_403:non_json_body");
  });

  it("identifies itself to the facilitator", async () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, txHash: "0xbeef" }),
    } as Response);
    await settlePayment("proof", req);
    const headers = spy.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers["User-Agent"]).toMatch(/^authichain-x402-merchant\//);
  });

  it("settles trustlessly when the facilitator confirms", async () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, txHash: "0xdead" }),
    } as Response);
    const s = await settlePayment("proof", req);
    expect(s).toMatchObject({
      settled: true,
      trustless: true,
      txHash: "0xdead",
    });
  });

  it("sends a decoded paymentPayload object, not the raw base64 header", async () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    const header = proofHeader({
      x402Version: 1,
      scheme: "exact",
      network: "base",
      payer: PAYER,
      amount: "50000",
      signature: "0xsig",
      payload: {
        signature: "0xsig",
        authorization: { from: PAYER, to: "0xabc", value: "50000" },
      },
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, transaction: "0xabc" }),
    } as Response);
    await settlePayment(header, req);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.x402Version).toBe(1);
    expect(body.paymentPayload).toMatchObject({
      scheme: "exact",
      payer: PAYER,
      amount: "50000",
    });
    expect(typeof body.paymentPayload).toBe("object");
    expect(body.paymentPayload.resource).toBe(req.resource);
  });

  it("forwards paymentRequirements.outputSchema.input so PayAI can catalog v1 skills", async () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, txHash: "0xdead" }),
    } as Response);
    const requirement = buildPaymentRequired({
      resource: "https://authichain.govchain.us/api/x402",
      priceUsd: 0.05,
      payTo: "0xabc",
    }).body.accepts[0];
    const header = proofHeader({
      x402Version: 1,
      scheme: "exact",
      network: "base",
      payer: PAYER,
      amount: "50000",
      signature: "0xsig",
    });
    await settlePayment(header, requirement);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as {
      paymentPayload?: { resource?: string };
      paymentRequirements?: {
        resource?: string;
        outputSchema?: { input?: { type?: string; method?: string } };
      };
    };
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://facilitator.example/settle"
    );
    expect(body.paymentRequirements?.outputSchema?.input?.type).toBe("http");
    expect(body.paymentRequirements?.outputSchema?.input?.method).toBe("POST");
    expect(body.paymentPayload?.resource).toBe(requirement.resource);
    expect(body.paymentRequirements?.resource).toBe(
      "https://authichain.govchain.us/api/x402"
    );
  });

  it("copies extensions.bazaar onto the settle body beside resource and omits it when absent", async () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, txHash: "0xdead" }),
    } as Response);
    const requirement = buildPaymentRequired({
      resource: "https://authichain.govchain.us/api/x402",
      priceUsd: 0.05,
      payTo: "0xabc",
    }).body.accepts[0];
    const bazaar = {
      info: { input: { type: "http", method: "POST" } },
    };
    const withBazaar = proofHeader({
      x402Version: 2,
      accepted: { scheme: "exact", network: "eip155:8453" },
      payload: {
        signature: "0xsig",
        authorization: { from: PAYER, to: "0xabc", value: "50000" },
      },
      extensions: { bazaar, other: { ignored: true } },
    });
    await settlePayment(withBazaar, requirement);
    const present = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as {
      paymentPayload?: {
        resource?: string;
        extensions?: { bazaar?: unknown; other?: unknown };
      };
      paymentRequirements?: {
        outputSchema?: { input?: { type?: string; method?: string } };
      };
    };
    expect(present.paymentRequirements?.outputSchema?.input?.type).toBe("http");
    expect(present.paymentRequirements?.outputSchema?.input?.method).toBe(
      "POST"
    );
    expect(present.paymentPayload?.resource).toBe(requirement.resource);
    expect(present.paymentPayload?.extensions?.bazaar).toEqual(bazaar);
    expect(present.paymentPayload?.extensions?.other).toBeUndefined();

    fetchMock.mockClear();
    const withoutBazaar = proofHeader({
      x402Version: 2,
      accepted: { scheme: "exact", network: "base" },
      payload: { signature: "0xsig" },
    });
    await settlePayment(withoutBazaar, requirement);
    const absent = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as {
      paymentPayload?: { extensions?: unknown; resource?: string };
      paymentRequirements?: { outputSchema?: { input?: { method?: string } } };
    };
    expect(absent.paymentRequirements?.outputSchema?.input?.method).toBe(
      "POST"
    );
    expect(absent.paymentPayload?.resource).toBe(requirement.resource);
    expect(absent.paymentPayload?.extensions).toBeUndefined();
  });

  it("attachResourceToPaymentPayload fills a missing resource and keeps a present one", () => {
    expect(attachResourceToPaymentPayload("proof", "https://x/y")).toBe(
      "proof"
    );
    expect(
      attachResourceToPaymentPayload(
        { scheme: "exact" },
        "https://authichain.govchain.us/api/x402"
      )
    ).toEqual({
      scheme: "exact",
      resource: "https://authichain.govchain.us/api/x402",
    });
    expect(
      attachResourceToPaymentPayload(
        { resource: "https://client.example/skill" },
        "https://authichain.govchain.us/api/x402"
      )
    ).toEqual({ resource: "https://client.example/skill" });
  });

  it("decodeFacilitatorPaymentPayload leaves non-JSON as the raw string", () => {
    expect(decodeFacilitatorPaymentPayload("proof")).toBe("proof");
  });

  it("maps a v2 PAYMENT-SIGNATURE envelope onto the v1 facilitator payload", () => {
    const mapped = toFacilitatorV1Payload({
      x402Version: 2,
      accepted: {
        scheme: "exact",
        network: "eip155:8453",
        amount: "50000",
      },
      payload: {
        signature: "0xsig",
        authorization: { from: PAYER, to: "0xabc", value: "50000" },
      },
    }) as {
      x402Version: number;
      network: string;
      payload: { signature: string };
    };
    expect(mapped.x402Version).toBe(1);
    expect(mapped.network).toBe("base");
    expect(mapped.payload.signature).toBe("0xsig");
  });

  it("readPaymentProofHeader prefers X-PAYMENT then PAYMENT-SIGNATURE", () => {
    const headers = new Headers({
      "PAYMENT-SIGNATURE": "sig-only",
    });
    expect(readPaymentProofHeader(n => headers.get(n))).toBe("sig-only");
    headers.set("X-PAYMENT", "v1-proof");
    expect(readPaymentProofHeader(n => headers.get(n))).toBe("v1-proof");
  });

  it("refuses when the facilitator rejects the payment", async () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ success: false, errorReason: "insufficient_funds" }),
    } as Response);
    const s = await settlePayment("proof", req);
    expect(s.settled).toBe(false);
    expect(s.reason).toBe("insufficient_funds");
  });

  it("refuses on a facilitator HTTP/network error", async () => {
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("down"));
    expect((await settlePayment("proof", req)).settled).toBe(false);
  });
});

describe("published rail identity", () => {
  it("documents payTo / tokenomics EOA and Base USDC without rebinding env", () => {
    expect(X402_PUBLISHED_PAY_TO.toLowerCase()).toBe(
      "0x5db511706fb6317cd23a7655f67450c5ac6e6aa2" // pragma: allowlist secret
    );
    // $QRON ERC-20 contract (Polygon) — never a payTo.
    expect(X402_PUBLISHED_PAY_TO.toLowerCase()).not.toBe(
      "0xaebfa6b08fb25b59748c93273ab8880e20ffe437" // pragma: allowlist secret
    );
    expect(BASE_USDC_ASSET).toBe("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
    expect(X402_PUBLISHED_PAY_TO.toLowerCase()).not.toBe(
      "0xbad4e580ce467a4b22237ed4ad9746e718ed2b0d"
    );
    expect(X402_PUBLISHED_PAY_TO.toLowerCase()).not.toBe(
      "0xc0d26735fd9e868eacc60400ef3171fa4161177f"
    );
  });

  it("does not put $QRON in accepts[]", async () => {
    const { QRON_ERC20 } = await import("../../scripts/lib/evm-chains");
    const r = buildPaymentRequired({
      resource: "https://authichain.govchain.us/api/x402",
      priceUsd: 0.05,
      payTo: X402_PUBLISHED_PAY_TO,
    });
    expect(r.body.accepts.map(a => a.asset.toLowerCase())).not.toContain(
      QRON_ERC20.toLowerCase()
    );
  });
});

describe("dailyCapUsd", () => {
  it("defaults to 10 and honors the env override", () => {
    delete process.env.X402_DAILY_CAP_USD;
    expect(dailyCapUsd()).toBe(10);
    process.env.X402_DAILY_CAP_USD = "25";
    expect(dailyCapUsd()).toBe(25);
    delete process.env.X402_DAILY_CAP_USD;
  });
});

describe("x402HealthReport", () => {
  it("reports not_configured when the facilitator is unset", async () => {
    delete process.env.X402_FACILITATOR_URL;
    const report = await x402HealthReport({});
    expect(report.status).toBe("not_configured");
    expect(report.ready).toBe(false);
    expect(report.ok).toBe(false);
    expect(report.facilitator.configured).toBe(false);
    expect(report.asset).toBe(BASE_USDC_ASSET);
    expect(report.catalog).toBe("/api/x402/catalog");
    expect(report.docs).toBe("/x402");
    expect(report.payTo).toBeNull();
  });
});

describe("x402Catalog", () => {
  it("copies price, payTo, and asset from the health report", async () => {
    const env = {
      X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
      X402_PRICE_USD: "0.10",
      X402_NETWORK: "base",
    };
    const health = await x402HealthReport(env);
    const catalog = await x402Catalog(env);
    expect(catalog.pricePerCall).toEqual(health.pricePerCall);
    expect(catalog.pricePerCall.usd).toBe(0.1);
    expect(catalog.pricePerCall.atomic).toBe("100000");
    expect(catalog.payTo).toBe(health.payTo);
    expect(catalog.asset).toBe(health.asset);
    expect(catalog.dailyCapUsd).toBe(health.dailyCapUsd);
    expect(catalog.protocol).toBe("x402");
    expect(catalog.x402Version).toBe(2);
    expect(catalog.network).toBe("eip155:8453");
    expect(catalog.unitOfAccount).toBe("USDC");
    expect(catalog.identity).toContain("WEB3_IDENTITY.md");
    expect(catalog.tokenomics).toContain("AGENT_TOKENOMICS_x402.md");
    expect(catalog.endpoints.some(e => e.paid && e.path === "/api/x402")).toBe(
      true
    );
    expect(
      catalog.endpoints.find(e => e.path === "/api/x402" && e.paid)?.priceUsd
    ).toBe(0.1);
    expect(
      catalog.endpoints.some(
        e => e.path === "/api/x402" && e.method === "GET" && e.paid
      )
    ).toBe(true);
    expect(
      catalog.endpoints.some(
        e => e.path === "/api/v1/agent-verify" && e.method === "GET" && e.paid
      )
    ).toBe(true);
    expect(
      catalog.endpoints.some(
        e => e.path === "/api/x402" && e.method === "GET" && !e.paid
      )
    ).toBe(false);
    expect(
      catalog.endpoints.find(
        e => e.path === "/api/x402/health" && e.method === "GET"
      )?.paid
    ).toBe(false);
    expect(catalog.endpoints.some(e => e.paid && e.path === "/mcp")).toBe(true);
    expect(catalog.discovery.bazaarDeclared).toBe(true);
    expect(catalog.discovery.paymentRequiredHeader).toBe(true);
    expect(catalog.humanCheckout.passportPaymentLink).toBe(
      planPaymentLink("strainchain_passport")
    );
    expect(catalog.humanCheckout.dppPaymentLink).toBe(
      planPaymentLink("dpp_readiness")
    );
    expect(catalog.humanCheckout.dppFirstEngagementUsd).toBe(2.99);
    expect(catalog.humanCheckout.dppFirstEngagementPriceId).toBe(
      "price_1UovQpGqTruSqV8TZ6DEwjSI"
    );
    expect(catalog.humanCheckout.dppFirstEngagementPaymentLink).toBe(
      "https://buy.stripe.com/cNi8wP87nf7M3a2bDC1NE0l"
    );
    expect(catalog.humanCheckout.dppFirstEngagementMaxCompletedSessions).toBe(
      1
    );
    expect(catalog.humanCheckout).not.toHaveProperty("farmPaymentLink");
    expect(catalog.humanCheckout.starterPaymentLink).toBe(
      planPaymentLink("starter")
    );
    expect(catalog.humanCheckout.creatorPaymentLink).toBe(
      planPaymentLink("creator")
    );
    expect(catalog.humanCheckout.offers.map(offer => offer.id)).toContain(
      "starter"
    );
    expect(catalog.humanCheckout.offers.map(offer => offer.id)).toContain(
      "musa_audit_bundle"
    );
    expect(catalog.humanCheckout.offers.map(offer => offer.id)).not.toContain(
      "qron_launch"
    );
    expect(catalog.humanCheckout.offers.map(offer => offer.id)).not.toContain(
      "qron_launch_annual"
    );
    expect(catalog.humanCheckout.offers.map(offer => offer.id)).not.toContain(
      "theater_1"
    );
    expect(catalog.humanCheckout.offers.map(offer => offer.id)).not.toContain(
      "theater_3"
    );
    expect(catalog.humanCheckout.offers.map(offer => offer.id)).not.toContain(
      "strainchain_farm"
    );
    expect(catalog.humanCheckout.offers.map(offer => offer.id)).not.toContain(
      "gov_provenance_pilot"
    );
    expect(JSON.stringify(catalog)).not.toContain("/checkout/qron_launch");
    expect(JSON.stringify(catalog)).not.toContain("/checkout/theater_1");
    expect(JSON.stringify(catalog)).not.toContain("/checkout/theater_3");
    expect(JSON.stringify(catalog)).not.toContain("/checkout/strainchain_farm");
    expect(JSON.stringify(catalog)).not.toContain(
      "/checkout/gov_provenance_pilot"
    );
    expect(catalog.humanCheckout).not.toHaveProperty("farmUsd");
    expect(JSON.stringify(catalog.humanCheckout)).not.toContain("farmUsd");
    expect(JSON.stringify(catalog.humanCheckout)).not.toContain(
      "strainchain_farm"
    );
    expect(JSON.stringify(catalog)).not.toContain("/api/checkout");
    expect(JSON.stringify(catalog).toLowerCase()).not.toContain(
      "facilitator.payai"
    );
  });

  it("puts Saylor/CDP accepts[] on paid catalog endpoints so a 200 well-known lists", async () => {
    const env = {
      X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
      X402_PRICE_USD: "0.05",
      X402_NETWORK: "base",
    };
    const catalog = await x402Catalog(env);
    const paid = catalog.endpoints.filter(e => e.paid);
    expect(paid.length).toBeGreaterThan(0);
    for (const e of paid) {
      const url = e.url || e.resource;
      expect(url).toMatch(
        /^https:\/\/authichain\.com\/api\/|^https:\/\/authichain\.com\/mcp$/
      );
      expect(e.accepts?.length).toBeGreaterThan(0);
      for (const a of e.accepts ?? []) {
        expect(a.scheme).toBe("exact");
        expect(a.network).toBe("eip155:8453");
        expect(a.payTo).toBe(env.X402_PAY_TO);
        expect(a.amount).toBe("50000");
      }
    }
    const x402 = paid.find(e => e.path === "/api/x402" && e.method === "POST");
    expect(x402?.description.toLowerCase()).toContain("evidence");
    expect(x402?.tags).toEqual(
      expect.arrayContaining(["verification", "authenticity", "evidence"])
    );
    expect(JSON.stringify(catalog).toLowerCase()).not.toContain(
      "authenticityscore"
    );
  });
});

describe("x402 Ontario manifest", () => {
  it("publishes both paid REST routes as Ontario-compatible manifest services", async () => {
    const env = {
      X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
      X402_PRICE_USD: "0.05",
      X402_NETWORK: "base",
    };
    const catalog = await x402Catalog(env);
    expect(catalog.manifest_version).toBe("1.0");
    expect(catalog.services).toHaveLength(2);
    expect(
      catalog.services.map(service => `${service.method} ${new URL(service.endpoint).pathname}`)
    ).toEqual([
      "POST /api/v1/agent-verify",
      "POST /api/x402",
    ]);

    for (const service of catalog.services) {
      expect(service.name).toBeTruthy();
      expect(service.description).toBeTruthy();
      expect(service.category).toBe("trust");
      expect(service.buyer_query).toBeTruthy();
      expect(service.price_usdc).toBe("0.05");
      expect(service.price_atomic).toBe(50000);
      expect(service.network).toBe("base");
      expect(service.network_id).toBe("eip155:8453");
      expect(service.chain_id).toBe("8453");
      expect(service.asset).toBe(BASE_USDC_ASSET);
      expect(service.pay_to).toBe(env.X402_PAY_TO);
      expect(service.owner_url).toBe("https://authichain.com");
      expect(service.owner_contact).toBe("hello@authichain.com");
      expect(service.owner).toEqual({
        name: "AuthiChain",
        url: "https://authichain.com",
        contact: "hello@authichain.com",
      });
      expect(service.tags.length).toBeGreaterThan(0);
      expect(service.catalog_url).toBe(
        "https://authichain.com/api/x402/catalog"
      );
      expect(service.health_url).toBe(
        "https://authichain.com/api/x402/health"
      );
      expect(service.manifest_url).toBe(
        "https://authichain.com/.well-known/x402.json"
      );
      expect(service.catalog_metadata.updated_at).toBe(catalog.timestamp);
      expect(service.accepts).toHaveLength(1);
      expect(service.accepts[0]).toMatchObject({
        scheme: "exact",
        network: "eip155:8453",
        asset: BASE_USDC_ASSET,
        payTo: env.X402_PAY_TO,
        amount: "50000",
        resource: service.endpoint,
        maxTimeoutSeconds: 60,
      });
      expect(service.settlement).toEqual({
        scheme: "exact",
        challenge_header: "PAYMENT-REQUIRED",
        signature_header: "PAYMENT-SIGNATURE",
        receipt_header: "PAYMENT-RESPONSE",
        max_timeout_seconds: 60,
      });
      expect(service.facilitator).toMatchObject({
        configured: false,
        reachable: false,
        http_status: null,
      });
    }

    expect(catalog.owner_url).toBe("https://authichain.com");
    expect(catalog.owner_contact).toBe("hello@authichain.com");
    expect(catalog.catalog_metadata.manifest_url).toBe(
      "https://authichain.com/.well-known/x402.json"
    );
    expect(catalog.settlement.challenge_header).toBe("PAYMENT-REQUIRED");
  });
});

describe("x402AgentCard", () => {
  it("publishes an A2A Agent Card with skills and live x402 payment metadata", async () => {
    const env = {
      X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
      X402_PRICE_USD: "0.05",
      X402_NETWORK: "base",
    };
    const card = await x402AgentCard(env);
    expect(card.name).toBe("AuthiChain");
    expect(card.description.toLowerCase()).toContain("evidence");
    expect(card.description).toContain(
      "A valid signature is not real-world truth"
    );
    expect(card.description).toContain(
      "The public demo seal is still a placeholder, so a call that uses it isn't a registered-seal result."
    );
    const cardText = JSON.stringify(card);
    expect(cardText).not.toContain("is law from");
    expect(cardText).toContain(
      "battery passport required from 18 February 2027"
    );
    const paid = card.skills.find(s => s.id === "paid-evidence-check");
    expect(paid?.description).toContain(
      "The public demo seal is still a placeholder, so a call that uses it isn't a registered-seal result."
    );
    expect(card.provider.url).toBe("https://authichain.com");
    expect(card.documentationUrl).toBe("https://authichain.com/x402");
    expect(card.url).toBe("https://authichain.com/api/a2a");
    expect(card.supportedInterfaces[0]).toEqual({
      url: "https://authichain.com/api/a2a",
      protocolBinding: "JSONRPC",
      protocolVersion: "1.0",
    });
    expect(card.skills.length).toBeGreaterThan(0);
    const introDppSkill = card.skills.find(
      s => s.id === "dpp-workspace-first-engagement"
    );
    expect(introDppSkill?.examples).toContain(
      "https://buy.stripe.com/cNi8wP87nf7M3a2bDC1NE0l"
    );
    expect(introDppSkill?.description).toMatch(/human buyer.*Stripe Checkout/i);
    expect(introDppSkill?.description).toMatch(/one completed checkout/i);
    const launchSkill = card.skills.find(
      s => s.id === "qron-launch-subscription"
    );
    expect(launchSkill).toBeUndefined();
    expect(JSON.stringify(card)).not.toContain("/checkout/qron_launch");
    const skill = card.skills.find(s => s.id === "paid-evidence-check");
    expect(skill?.tags).toEqual(
      expect.arrayContaining(["verification", "authenticity", "evidence"])
    );
    expect(card.x402.scheme).toBe("exact");
    expect(card.x402.network).toBe("eip155:8453");
    expect(card.x402.payTo).toBe(env.X402_PAY_TO);
    expect(card.x402.amount).toBe("50000");
    expect(card.x402.priceUsd).toBe(0.05);
    expect(card.x402.accepts?.length).toBeGreaterThan(0);
    expect(card.x402.resources).toEqual(
      expect.arrayContaining([
        "https://authichain.com/api/v1/agent-verify",
        "https://authichain.com/api/x402",
      ])
    );
    const raw = JSON.stringify(card).toLowerCase();
    expect(raw).not.toContain("authenticityscore");
    expect(raw).not.toContain("@");
    expect(raw).not.toContain("erc8004");
    expect(card).not.toHaveProperty("info");
  });
});

describe("x402ScanFanout", () => {
  it("is the x402scan version+resources document, not the catalog", () => {
    const doc = x402ScanFanout();
    expect(doc.version).toBe(1);
    expect(doc.resources).toEqual([
      "https://authichain.com/api/v1/agent-verify",
      "https://authichain.com/api/x402",
    ]);
    expect(JSON.stringify(doc)).not.toContain("/api/checkout");
    // "Not the catalog": exactly the two x402scan fields. (This line used to
    // assert the document never mentions authichain.com, which contradicts
    // the resources assertion above and could never pass.)
    expect(Object.keys(doc).sort()).toEqual(["resources", "version"]);
  });
});

describe("x402OpenApiDocument", () => {
  it("serves the Research-gated info.description (sha256 fd6949e5) and contact email when bound", async () => {
    const spec = await x402OpenApiDocument({
      X402_PAID_VERIFY_PATH: "seal_lookup",
    });
    const { createHash } = await import("node:crypto");
    expect(
      createHash("sha256").update(spec.info.description, "utf8").digest("hex")
    ).toBe("fd6949e551c6eb8928ab8f3e5f3e41edc719280444a4af26f9b215c79eca9a0b");
    expect(spec.info.contact).toEqual({ email: "authichain@mail.grokbot.com" });
  });

  it("copies price from health and marks POST /api/x402 as x402", async () => {
    const spec = await x402OpenApiDocument(
      { X402_PRICE_USD: "0.10", X402_NETWORK: "base" },
      "https://authichain.govchain.us"
    );
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.servers[0].url).toBe("https://authichain.govchain.us");
    const post = (
      spec.paths["/api/x402"] as {
        post: {
          "x-payment-info": {
            protocols: string[];
            price: { mode: string; currency: string; amount: string };
          };
          responses: Record<string, unknown>;
        };
      }
    ).post;
    expect(post["x-payment-info"].protocols).toEqual(["x402"]);
    expect(post["x-payment-info"].price).toEqual({
      mode: "fixed",
      currency: "USD",
      amount: "0.1",
    });
    expect(post.responses["400"]).toBeTruthy();
    expect(post.responses["402"]).toBeTruthy();
    const getOp = (
      spec.paths["/api/x402"] as {
        get: {
          "x-payment-info": {
            protocols: string[];
            price: { amount: string };
          };
          responses: Record<string, unknown>;
        };
      }
    ).get;
    expect(getOp["x-payment-info"].protocols).toEqual(["x402"]);
    expect(getOp.responses["402"]).toBeTruthy();
    expect(JSON.stringify(getOp)).not.toContain("Rail health");
    const getAlias = (
      spec.paths["/api/v1/agent-verify"] as {
        get: { "x-payment-info": { protocols: string[] } };
      }
    ).get;
    expect(getAlias["x-payment-info"].protocols).toEqual(["x402"]);
    const postAlias = (
      spec.paths["/api/v1/agent-verify"] as {
        post: {
          "x-payment-info": { protocols: string[] };
          responses: Record<string, unknown>;
        };
      }
    ).post;
    expect(postAlias["x-payment-info"].protocols).toEqual(["x402"]);
    expect(postAlias.responses["402"]).toBeTruthy();
    const signal = spec.paths["/api/x402/signal"] as {
      servers: Array<{ url: string }>;
      get: {
        "x-payment-info": {
          protocols: string[];
          price: { mode: string; min: string; max: string };
        };
      };
    };
    expect(signal.servers[0].url).toBe("https://signal.authichain.com");
    expect(signal.get["x-payment-info"].protocols).toEqual(["x402"]);
    expect(signal.get["x-payment-info"].price).toEqual({
      mode: "dynamic",
      currency: "USD",
      min: "0.01",
      max: "0.10",
    });
    const pass = spec.paths["/api/x402/pass"] as {
      servers: Array<{ url: string }>;
      get: {
        "x-payment-info": {
          protocols: string[];
          price: { mode: string; amount: string };
        };
      };
    };
    expect(pass.servers[0].url).toBe("https://signal.authichain.com");
    expect(pass.get["x-payment-info"].protocols).toEqual(["x402"]);
    expect(pass.get["x-payment-info"].price).toEqual({
      mode: "fixed",
      currency: "USD",
      amount: "0.10",
    });
    const overlay = signalOpenApiOverlay() as {
      overlay: string;
      extends: string;
      actions: Array<{ target: string; update: Record<string, unknown> }>;
    };
    expect(overlay.overlay).toBe("1.0.0");
    expect(overlay.extends).toBe("https://signal.authichain.com/openapi.json");
    expect(overlay.actions[0].update["/api/x402/pass"]).toBeTruthy();
    const schema = (
      spec.paths["/api/x402"] as {
        post: {
          requestBody: {
            content: {
              "application/json": {
                schema: { properties: Record<string, { format?: string }> };
              };
            };
          };
        };
      }
    ).post.requestBody.content["application/json"].schema;
    expect(Object.keys(schema.properties)).toEqual(["sealId"]);
    expect(schema.properties.sealId.format).toBe("uuid");
    expect(spec.info.description).toContain("POST /api/v1/agent-verify");
    expect(spec.info.description).toContain("HTTP 400 before payment");
    const battery = spec.paths["/battery-passport"] as {
      get: { description: string };
    };
    expect(battery.get.description).toContain("18 February 2027");
    expect(battery.get.description).toContain("LMT");
    expect(battery.get.description).toContain("e-bike");
    const scan = spec.paths["/qron/r/{object_id}"] as {
      get: {
        summary: string;
        parameters: Array<{ name: string; in: string; required: boolean }>;
        responses: Record<string, unknown>;
        "x-payment-info"?: unknown;
      };
    };
    expect(scan.get.summary).toContain("This host verifies the signature");
    expect(scan.get.summary).toContain("Not an x402 payment endpoint");
    expect(scan.get.parameters[0]).toMatchObject({
      name: "object_id",
      in: "path",
      required: true,
    });
    expect(scan.get.responses["200"]).toBeTruthy();
    expect(scan.get.responses["404"]).toBeTruthy();
    expect(scan.get["x-payment-info"]).toBeUndefined();
    expect(JSON.stringify(spec)).not.toContain("/api/checkout");
    expect(JSON.stringify(spec)).not.toContain("farmUsd");
    expect(JSON.stringify(spec)).not.toContain("strainchain_farm");
    expect(JSON.stringify(spec).toLowerCase()).not.toContain(
      "facilitator.payai"
    );
  });
});

describe("x402PaidVerifyPathBound", () => {
  it("accepts only the two real registry paths", async () => {
    const { x402PaidVerifyPathBound } = await import("./x402");
    expect(x402PaidVerifyPathBound("seal_lookup")).toBe(true);
    expect(x402PaidVerifyPathBound("verify_app")).toBe(true);
    expect(x402PaidVerifyPathBound("yes")).toBe(false);
    expect(x402PaidVerifyPathBound(undefined)).toBe(false);
  });
});

describe("payaiAuthorization (PayAI merchant JWT)", () => {
  async function keyPair() {
    const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const pkcs8 = new Uint8Array(
      await crypto.subtle.exportKey("pkcs8", kp.privateKey)
    );
    return {
      publicKey: kp.publicKey,
      secret: "payai_sk_" + Buffer.from(pkcs8).toString("base64"),
    };
  }
  const part = (s: string) =>
    JSON.parse(Buffer.from(s, "base64url").toString("utf8"));

  it("returns null without both credentials", async () => {
    expect(await payaiAuthorization(undefined, "x")).toBeNull();
    expect(await payaiAuthorization("id", "  ")).toBeNull();
  });

  it("signs an EdDSA JWT that verifies with the key's public half", async () => {
    const { publicKey, secret } = await keyPair();
    const auth = await payaiAuthorization("key-123", secret, 1_800_000_000);
    expect(auth).toMatch(/^Bearer /);
    const [h, p, sig] = auth!.slice(7).split(".");
    expect(part(h)).toEqual({ alg: "EdDSA", typ: "JWT", kid: "key-123" });
    const claims = part(p);
    expect(claims).toMatchObject({
      sub: "key-123",
      iss: "payai-merchant",
      iat: 1_800_000_000,
      exp: 1_800_000_120,
    });
    expect(claims.jti).toMatch(/^[0-9a-f-]{36}$/);
    const ok = await crypto.subtle.verify(
      "Ed25519",
      publicKey,
      Buffer.from(sig, "base64url"),
      new TextEncoder().encode(`${h}.${p}`)
    );
    expect(ok).toBe(true);
  });

  it("mints a fresh jti per call because PayAI consumes it", async () => {
    const { secret } = await keyPair();
    const a = part(
      (await payaiAuthorization("k", secret))!.slice(7).split(".")[1]
    ).jti;
    const b = part(
      (await payaiAuthorization("k", secret))!.slice(7).split(".")[1]
    ).jti;
    expect(a).not.toBe(b);
  });

  it("settlePayment sends Authorization only when credentials are configured", async () => {
    const { secret } = await keyPair();
    process.env.X402_FACILITATOR_URL = "https://facilitator.example";
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, txHash: "0x1" }),
    } as Response);
    delete process.env.PAYAI_API_KEY_ID;
    delete process.env.PAYAI_API_KEY_SECRET;
    await settlePayment("proof", req);
    expect(
      (spy.mock.calls[0][1]?.headers as Record<string, string>).Authorization
    ).toBeUndefined();
    process.env.PAYAI_API_KEY_ID = "key-123";
    process.env.PAYAI_API_KEY_SECRET = secret;
    await settlePayment("proof", req);
    expect(
      (spy.mock.calls[1][1]?.headers as Record<string, string>).Authorization
    ).toMatch(/^Bearer ey/);
    delete process.env.PAYAI_API_KEY_ID;
    delete process.env.PAYAI_API_KEY_SECRET;
  });
});
