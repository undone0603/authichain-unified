// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { tryHandleX402, type X402Options } from "./x402-routes";
import { rfc7638Thumbprint, tryHandleX402Receipt } from "./x402-receipt";
import {
  RETAIN_KEY_PREFIX,
  RETAIN_MAX_BYTES,
  RETAIN_PATH,
  RETAIN_PLANS,
  retentionExtension,
  type RetainMetadata,
  type RetainStore,
} from "./x402-retain";
import {
  PRODUCT_LEDGER_PRICES_USD,
  SIGNAL_LEDGER_NAMES,
} from "../../../src/lib/x402-tiers";

const PAY_TO = "0xC0D26735fd9e868eacc60400ef3171Fa4161177f";
const PAYER = "0x1234567890abcdef1234567890abcdef12345678";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const FIXED_ID = "11111111-2222-4333-8444-555555555555";
const NOW = new Date("2026-12-25T21:00:00.000Z");

const EXPECTED_EXTENSION = {
  "authichain-retention": {
    info: {
      endpoint: "https://authichain.com/api/retain",
      plans: [
        { plan: "1y", amount: "10000", max_bytes: 65536 },
        { plan: "8y", amount: "47000", max_bytes: 65536 },
      ],
    },
  },
};

function kvStub() {
  const m = new Map<string, string>();
  return {
    m,
    get: async (k: string) => m.get(k) ?? null,
    put: async (k: string, v: string) => void m.set(k, v),
    delete: async (k: string) => void m.delete(k),
  };
}

function retainStub() {
  const m = new Map<
    string,
    { value: string; ttl: number; metadata: RetainMetadata }
  >();
  const store: RetainStore = {
    put: async (k, value, o) =>
      void m.set(k, { value, ttl: o.expirationTtl, metadata: o.metadata }),
    getWithMetadata: async k => {
      const row = m.get(k);
      return row
        ? { value: row.value, metadata: row.metadata }
        : { value: null, metadata: null };
    },
  };
  return { m, store };
}

let nonce = 0;
function proof(amount: string): string {
  nonce += 1;
  return Buffer.from(
    JSON.stringify({
      scheme: "exact",
      network: "base",
      payer: PAYER,
      amount,
      nonce: `0x${(nonce + 5000).toString(16).padStart(64, "0")}`,
      validBefore: String(Math.floor(Date.now() / 1000) + 600),
    })
  ).toString("base64");
}

function supabase() {
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({
      method,
      url,
      body: init?.body ? String(init.body) : undefined,
    });
    if (url.includes("automation_logs") && method === "POST") {
      return new Response(null, { status: 201 });
    }
    if (url.includes("automation_logs")) return new Response("[]");
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function harness() {
  const sb = supabase();
  const replay = kvStub();
  const kv = retainStub();
  const opts: X402Options = {
    fetchImpl: sb.fetchImpl,
    replayStore: replay,
    idempotencyStore: replay,
    witness: { store: null },
    retain: { store: kv.store, now: () => NOW, newId: () => FIXED_ID },
  };
  const env = {
    X402_PAY_TO: PAY_TO,
    X402_NETWORK: "base",
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-test",
  };
  return { env, opts, sb, kv };
}

function req(
  path: string,
  o: { method?: string; body?: string; headers?: Record<string, string> } = {}
): Request {
  const method = o.method ?? "POST";
  return new Request(`https://authichain.com${path}`, {
    method,
    headers: { "content-type": "application/json", ...(o.headers ?? {}) },
    ...(method === "GET" || method === "HEAD" ? {} : { body: o.body ?? "" }),
  });
}

function decodeHeader(res: Response) {
  return JSON.parse(
    Buffer.from(res.headers.get("PAYMENT-REQUIRED")!, "base64").toString("utf8")
  );
}

afterEach(() => {
  delete process.env.X402_FACILITATOR_URL;
  delete process.env.X402_PAY_TO;
  delete process.env.X402_NETWORK;
});

describe("POST /api/retain unpaid 402 per plan", () => {
  it.each([
    ["1y", "10000"],
    ["8y", "47000"],
  ])(
    "plan=%s answers 402 with one accepts entry at %s",
    async (plan, amount) => {
      const h = harness();
      for (const body of ["", "{}"]) {
        const res = (await tryHandleX402(
          req(`${RETAIN_PATH}?plan=${plan}`, { body }),
          h.env,
          undefined,
          h.opts
        ))!;
        expect(res.status).toBe(402);
        const j = (await res.json()) as any;
        expect(j.x402Version).toBe(2);
        expect(j.accepts).toHaveLength(1);
        expect(j.accepts[0]).toMatchObject({
          scheme: "exact",
          network: "eip155:8453",
          amount,
          asset: USDC,
          payTo: PAY_TO,
          extra: {
            name: "USD Coin",
            version: "2",
            facilitator: "https://facilitator.payai.network",
          },
        });
        expect(j.resource.url).toBe(
          `https://authichain.com${RETAIN_PATH}?plan=${plan}`
        );
        expect(j.extensions["authichain-retention"]).toEqual(
          EXPECTED_EXTENSION["authichain-retention"]
        );
        const header = decodeHeader(res);
        expect(header.accepts).toHaveLength(1);
        expect(header.accepts[0].amount).toBe(amount);
        const { bazaar: hb, ...ho } = header.extensions;
        expect(ho).toEqual(EXPECTED_EXTENSION);
        expect(hb.info.input).toBeTruthy();
        expect(res.headers.get("PAYMENT-REQUIRED")!.length).toBeLessThan(4096);
      }
      expect(h.kv.m.size).toBe(0);
    }
  );

  it("GET/HEAD ?plan= is the quote; GET without plan lists plans (free); no 7y plan", async () => {
    const h = harness();
    const g = (await tryHandleX402(
      req(`${RETAIN_PATH}?plan=8y`, { method: "GET" }),
      h.env,
      undefined,
      h.opts
    ))!;
    expect(g.status).toBe(402);
    const head = (await tryHandleX402(
      req(`${RETAIN_PATH}?plan=1y`, { method: "HEAD" }),
      h.env,
      undefined,
      h.opts
    ))!;
    expect(head.status).toBe(402);
    const list = (await tryHandleX402(
      req(RETAIN_PATH, { method: "GET" }),
      h.env,
      undefined,
      h.opts
    ))!;
    expect(list.status).toBe(200);
    const doc = (await list.json()) as any;
    expect(doc.plans.map((p: any) => p.plan)).toEqual(["1y", "8y"]);
    expect(doc.plans[0].terms).toBe(
      "Kept 365 days from payment; exportable via GET; ends early only if the service shuts down."
    );
    expect(doc.plans[1].terms).toBe(
      "Kept 8 years from payment; exportable via GET; ends early only if the service shuts down."
    );
    for (const bad of ["7y", "", "1Y8"]) {
      const res = (await tryHandleX402(
        req(`${RETAIN_PATH}?plan=${bad}`, { body: "{}" }),
        h.env,
        undefined,
        h.opts
      ))!;
      expect(res.status).toBe(400);
    }
  });

  it("refuses oversize and non-JSON bodies before payment", async () => {
    const h = harness();
    const big = JSON.stringify({ pad: "x".repeat(RETAIN_MAX_BYTES) });
    const tooBig = (await tryHandleX402(
      req(`${RETAIN_PATH}?plan=1y`, { body: big }),
      h.env,
      undefined,
      h.opts
    ))!;
    expect(tooBig.status).toBe(413);
    const bad = (await tryHandleX402(
      req(`${RETAIN_PATH}?plan=1y`, { body: "not json" }),
      h.env,
      undefined,
      h.opts
    ))!;
    expect(bad.status).toBe(400);
    expect(h.sb.calls).toEqual([]);
  });

  it("dry_run validates and quotes without storing", async () => {
    const h = harness();
    const body = JSON.stringify({ receipt_id: "r-1" });
    const res = (await tryHandleX402(
      req(`${RETAIN_PATH}?plan=8y&dry_run=true`, { body }),
      h.env,
      undefined,
      h.opts
    ))!;
    expect(res.status).toBe(200);
    const j = (await res.json()) as any;
    expect(j).toMatchObject({
      dryRun: true,
      charged: false,
      stored: false,
      plan: "8y",
    });
    expect(j.sha256).toBe(createHash("sha256").update(body).digest("hex"));
    expect(j.accepts[0].amount).toBe("47000");
    expect(h.kv.m.size).toBe(0);
  });
});

describe("paid retention + free retrieval", () => {
  it.each([
    ["1y", "10000", 365],
    ["8y", "47000", 2922],
  ])(
    "plan=%s stores the exact bytes with native expiry and returns id + sha256",
    async (plan, amount, days) => {
      const h = harness();
      const body = JSON.stringify({ receipt_id: "rcpt_1", note: "keep me" });
      const res = (await tryHandleX402(
        req(`${RETAIN_PATH}?plan=${plan}`, {
          body,
          headers: { "x-payment": proof(amount) },
        }),
        h.env,
        undefined,
        h.opts
      ))!;
      expect(res.status).toBe(200);
      const j = (await res.json()) as any;
      const sha = createHash("sha256").update(body).digest("hex");
      expect(j).toMatchObject({
        retained: true,
        id: FIXED_ID,
        plan,
        sha256: sha,
        bytes: body.length,
        paid_at: NOW.toISOString(),
        expires_at: new Date(NOW.getTime() + days * 86400000).toISOString(),
        terms: RETAIN_PLANS[plan as "1y" | "8y"].terms,
        retrieval_url: `https://authichain.com${RETAIN_PATH}/${FIXED_ID}`,
      });
      const row = h.kv.m.get(RETAIN_KEY_PREFIX + FIXED_ID)!;
      expect(row.value).toBe(body);
      expect(row.ttl).toBe(days * 86400);
      expect(row.metadata).toMatchObject({ plan, sha256: sha });
      // Ledger row is the plan's product row.
      const ledger = h.sb.calls.find(
        c => c.method === "POST" && c.url.includes("automation_logs")
      );
      expect(JSON.parse(ledger!.body!).workflow_name).toBe(
        `x402_spend_retain_${plan}`
      );

      const got = (await tryHandleX402(
        req(`${RETAIN_PATH}/${FIXED_ID}`, { method: "GET" }),
        h.env,
        undefined,
        h.opts
      ))!;
      expect(got.status).toBe(200);
      const g = (await got.json()) as any;
      expect(g).toMatchObject({
        id: FIXED_ID,
        plan,
        sha256: sha,
        sha256_matches: true,
        record: JSON.parse(body),
      });
    }
  );

  it("an underpaid proof (1y amount on the 8y plan) is refused with the 402", async () => {
    const h = harness();
    const res = (await tryHandleX402(
      req(`${RETAIN_PATH}?plan=8y`, {
        body: "{}",
        headers: { "x-payment": proof("10000") },
      }),
      h.env,
      undefined,
      h.opts
    ))!;
    expect(res.status).toBe(402);
    expect(h.kv.m.size).toBe(0);
  });

  it("a paid call with an empty body is 400 before settlement", async () => {
    const h = harness();
    const res = (await tryHandleX402(
      req(`${RETAIN_PATH}?plan=1y`, {
        headers: { "x-payment": proof("10000") },
      }),
      h.env,
      undefined,
      h.opts
    ))!;
    expect(res.status).toBe(400);
    expect(h.sb.calls).toEqual([]);
  });

  it("unknown or malformed ids are 404 / 400", async () => {
    const h = harness();
    const missing = (await tryHandleX402(
      req(`${RETAIN_PATH}/${FIXED_ID}`, { method: "GET" }),
      h.env,
      undefined,
      h.opts
    ))!;
    expect(missing.status).toBe(404);
    const bad = (await tryHandleX402(
      req(`${RETAIN_PATH}/nope`, { method: "GET" }),
      h.env,
      undefined,
      h.opts
    ))!;
    expect(bad.status).toBe(400);
  });

  it("prices the retention ledger rows for the daily spend cap", () => {
    expect(PRODUCT_LEDGER_PRICES_USD.x402_spend_retain_1y).toBe(0.01);
    expect(PRODUCT_LEDGER_PRICES_USD.x402_spend_retain_8y).toBe(0.047);
    expect(SIGNAL_LEDGER_NAMES).toEqual(
      expect.arrayContaining(["x402_spend_retain_1y", "x402_spend_retain_8y"])
    );
  });
});

describe("existing 402s advertise retention as an extension (prices unchanged)", () => {
  it.each([
    ["/api/x402", "50000"],
    ["/api/v1/agent-verify", "50000"],
    ["/api/v1/case-manifest", "500000"],
  ])(
    "%s keeps one accepts entry at %s and carries extensions.authichain-retention",
    async (path, amount) => {
      const h = harness();
      const res = (await tryHandleX402(
        req(path, { body: "{}" }),
        h.env,
        undefined,
        h.opts
      ))!;
      expect(res.status).toBe(402);
      const j = (await res.json()) as any;
      expect(j.accepts).toHaveLength(1);
      expect(j.accepts[0].amount).toBe(amount);
      expect(j.extensions["authichain-retention"]).toEqual(
        EXPECTED_EXTENSION["authichain-retention"]
      );
      expect(j.extensions.bazaar).toBeTruthy();
      const header = decodeHeader(res);
      expect(header.accepts).toHaveLength(1);
      const { bazaar: hb, ...ho } = header.extensions;
      expect(ho).toEqual(EXPECTED_EXTENSION);
      expect(hb.info.input).toBeTruthy();
      let total = 0;
      res.headers.forEach((v, k) => (total += k.length + v.length + 4));
      expect(total).toBeLessThan(8 * 1024);
    }
  );

  it("/api/x402/receipt keeps 10000 and carries the extension", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const priv = (await crypto.subtle.exportKey(
      "jwk",
      pair.privateKey
    )) as JsonWebKey;
    const kid = await rfc7638Thumbprint(priv.x!);
    const res = (await tryHandleX402Receipt(
      req("/api/x402/receipt", { body: "{}" }),
      {
        X402_PAY_TO: PAY_TO,
        RECEIPT_SIGNING_KEY: JSON.stringify(priv),
        RECEIPT_SIGNING_KID: kid,
        RECEIPT_JWKS_URL: "https://authichain.com/.well-known/jwks.json",
      } as any
    ))!;
    expect(res.status).toBe(402);
    const j = (await res.json()) as any;
    expect(j.accepts).toHaveLength(1);
    expect(j.accepts[0].amount).toBe("10000");
    expect(j.extensions["authichain-retention"]).toEqual(
      EXPECTED_EXTENSION["authichain-retention"]
    );
    const { bazaar: hb, ...ho } = decodeHeader(res).extensions;
    expect(ho).toEqual(EXPECTED_EXTENSION);
    expect(hb.info.input).toBeTruthy();
  });

  it("catalog and openapi list the add-on", async () => {
    const h = harness();
    const cat = (await tryHandleX402(
      req("/api/x402/catalog", { method: "GET" }),
      h.env,
      undefined,
      h.opts
    ))!;
    expect(cat.status).toBe(200);
    const c = (await cat.json()) as any;
    const retain = c.endpoints.filter((e: any) => e.path === RETAIN_PATH);
    expect(retain.map((e: any) => e.priceAtomic)).toEqual(["10000", "47000"]);
    expect(c.extensions["authichain-retention"]).toEqual(
      retentionExtension()["authichain-retention"]
    );
    const oa = (await tryHandleX402(
      req("/openapi.json", { method: "GET" }),
      h.env,
      undefined,
      h.opts
    ))!;
    const doc = (await oa.json()) as any;
    expect(doc.paths[RETAIN_PATH].post).toBeTruthy();
    expect(doc.paths[`${RETAIN_PATH}/{id}`].get).toBeTruthy();
    expect(doc["x-authichain-retention"].info.plans).toHaveLength(2);
  });
});
