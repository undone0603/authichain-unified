import { afterEach, describe, expect, it } from "vitest";
import { tryHandleX402 } from "./x402-routes";
import {
  PROBLEM_JSON,
  parseIdempotencyKey,
  problemBody,
  toProblemResponse,
} from "./agent-readiness";
import type { FreeTierStore } from "../../../src/lib/x402-free-tier";

const SEAL = "11111111-2222-4333-8444-555555555555";
const PAY_TO = "0x5db5000000000000000000000000000000006aa2";
const ENV = {
  X402_PAY_TO: PAY_TO,
  X402_PRICE_USD: "0.05",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-test",
  X402_FREE_IP_SALT: "test-salt",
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

function memStore(): FreeTierStore & { rows: number } {
  const s = {
    rows: 0,
    async reserve(_key: string, _since: Date, limit: number) {
      if (s.rows >= limit) return { granted: false, used: s.rows };
      s.rows += 1;
      return { granted: true, used: s.rows };
    },
  };
  return s as FreeTierStore & { rows: number };
}

let sealReads = 0;
const sealFetch = (async () => {
  sealReads += 1;
  return new Response(
    JSON.stringify([
      {
        id: SEAL,
        product_id: "p",
        batch_id: "b",
        brand: "x",
        created_at: "2026-10-01T00:00:00Z",
      },
    ]),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}) as unknown as typeof fetch;

function post(
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
) {
  return new Request(`https://authichain.com${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": "203.0.113.9",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

afterEach(() => {
  delete process.env.X402_PAY_TO;
  sealReads = 0;
});

describe("RFC 9457 problem details", () => {
  it("keeps the original members and moves a string status to state", () => {
    const body = problemBody(503, {
      error: "payments_not_configured",
      status: "not_configured",
      health: "/api/x402/health",
    });
    expect(body).toMatchObject({
      type: "https://authichain.com/problems/payments_not_configured",
      title: "Payments not configured",
      status: 503,
      error: "payments_not_configured",
      state: "not_configured",
      health: "/api/x402/health",
    });
  });

  it("uses about:blank for a code it does not know", () => {
    expect(problemBody(403, { error: "something_else" }).type).toBe(
      "about:blank"
    );
  });

  it("leaves 402 and success answers untouched", async () => {
    const r402 = new Response("{}", {
      status: 402,
      headers: { "Content-Type": "application/json" },
    });
    expect(await toProblemResponse(r402)).toBe(r402);
    const ok = new Response("{}", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
    expect(await toProblemResponse(ok)).toBe(ok);
  });

  it("a non-UUID sealId is a 400 problem before payment", async () => {
    const res = await tryHandleX402(
      post("/api/v1/agent-verify", { sealId: "nope" }),
      {
        X402_PAY_TO: PAY_TO,
      }
    );
    expect(res!.status).toBe(400);
    expect(res!.headers.get("content-type")).toBe(PROBLEM_JSON);
    expect(await res!.json()).toMatchObject({
      type: "https://authichain.com/problems/seal_id_not_uuid",
      status: 400,
      error: "seal_id_not_uuid",
      settled: false,
    });
  });

  it("an unknown tier is a 400 problem", async () => {
    const res = await tryHandleX402(
      post("/api/v1/agent-verify?tier=bogus", {}),
      {
        X402_PAY_TO: PAY_TO,
      }
    );
    expect(res!.status).toBe(400);
    expect(res!.headers.get("content-type")).toBe(PROBLEM_JSON);
    const body = (await res!.json()) as { error: string; tiers: string[] };
    expect(body.error).toBe("unknown_tier");
    expect(body.tiers).toContain("verify");
  });

  it("missing payTo is a 503 problem, not a free answer", async () => {
    const res = await tryHandleX402(post("/api/v1/agent-verify", {}), {});
    expect(res!.status).toBe(503);
    expect(res!.headers.get("content-type")).toBe(PROBLEM_JSON);
    expect(await res!.json()).toMatchObject({
      status: 503,
      error: "payments_not_configured",
      state: "not_configured",
    });
  });

  it("the unpaid 402 keeps the x402 wire shape", async () => {
    const res = await tryHandleX402(post("/api/v1/agent-verify", {}), {
      X402_PAY_TO: PAY_TO,
    });
    expect(res!.status).toBe(402);
    expect(res!.headers.get("content-type")).toMatch(/^application\/json/);
    const body = (await res!.json()) as Record<string, unknown>;
    expect(body.x402Version).toBe(2);
    expect(Array.isArray(body.accepts)).toBe(true);
    expect(body.type).toBeUndefined();
  });
});

describe("dry_run", () => {
  it("quotes the price without reading the registry, claiming a free call or settling", async () => {
    const store = memStore();
    const res = await tryHandleX402(
      post(
        "/api/v1/agent-verify?dry_run=true",
        { sealId: SEAL },
        { "X-PAYMENT": "e30=" }
      ),
      ENV,
      undefined,
      { freeStore: store, fetchImpl: sealFetch, replayStore: kvStub() }
    );
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      dryRun: true,
      charged: false,
      settled: false,
      registryRead: false,
      tier: "verify",
      priceUsd: 0.05,
      sealId: SEAL,
      sealIdValid: true,
      paymentProofIgnored: true,
    });
    expect((body.accepts as Array<{ amount: string }>)[0].amount).toBe("50000");
    expect(store.rows).toBe(0);
    expect(sealReads).toBe(0);
  });

  it("still refuses a non-UUID sealId with a 400 problem", async () => {
    const res = await tryHandleX402(
      post("/api/x402?dry_run=1", { sealId: "nope" }),
      { X402_PAY_TO: PAY_TO }
    );
    expect(res!.status).toBe(400);
    expect(res!.headers.get("content-type")).toBe(PROBLEM_JSON);
  });
});

describe("Idempotency-Key", () => {
  it("parses tokens and sf-strings, rejects bad ones", () => {
    expect(parseIdempotencyKey("abc-123")).toBe("abc-123");
    expect(parseIdempotencyKey('"abc-123"')).toBe("abc-123");
    expect(parseIdempotencyKey("")).toBeNull();
    expect(parseIdempotencyKey("has space")).toBeNull();
    expect(parseIdempotencyKey("x".repeat(256))).toBeNull();
  });

  it("replays the stored 2xx answer without claiming another free call", async () => {
    const store = memStore();
    const kv = kvStub();
    const opts = {
      freeStore: store,
      fetchImpl: sealFetch,
      replayStore: kv,
      idempotencyStore: kv,
    };
    const first = await tryHandleX402(
      post(
        "/api/v1/agent-verify",
        { sealId: SEAL },
        { "Idempotency-Key": "k-1" }
      ),
      ENV,
      undefined,
      opts
    );
    expect(first!.status).toBe(200);
    expect(first!.headers.get("Idempotent-Replayed")).toBeNull();
    const firstBody = await first!.text();
    const second = await tryHandleX402(
      post(
        "/api/v1/agent-verify",
        { sealId: SEAL },
        { "Idempotency-Key": "k-1" }
      ),
      ENV,
      undefined,
      opts
    );
    expect(second!.status).toBe(200);
    expect(second!.headers.get("Idempotent-Replayed")).toBe("true");
    expect(await second!.text()).toBe(firstBody);
    expect(store.rows).toBe(1);
    expect(sealReads).toBe(1);
  });

  it("the same key with a different body is a 422 problem", async () => {
    const kv = kvStub();
    const opts = {
      freeStore: memStore(),
      fetchImpl: sealFetch,
      replayStore: kv,
      idempotencyStore: kv,
    };
    await tryHandleX402(
      post(
        "/api/v1/agent-verify",
        { sealId: SEAL },
        { "Idempotency-Key": "k-2" }
      ),
      ENV,
      undefined,
      opts
    );
    const other = await tryHandleX402(
      post(
        "/api/v1/agent-verify",
        { sealId: "22222222-2222-4333-8444-555555555555" },
        { "Idempotency-Key": "k-2" }
      ),
      ENV,
      undefined,
      opts
    );
    expect(other!.status).toBe(422);
    expect(other!.headers.get("content-type")).toBe(PROBLEM_JSON);
    expect(await other!.json()).toMatchObject({
      error: "idempotency_key_reused",
      status: 422,
    });
  });

  it("does not store a 402, so the paid retry runs normally", async () => {
    const kv = kvStub();
    const res = await tryHandleX402(
      post("/api/v1/agent-verify", {}, { "Idempotency-Key": "k-3" }),
      { X402_PAY_TO: PAY_TO },
      undefined,
      { idempotencyStore: kv }
    );
    expect(res!.status).toBe(402);
    expect(kv.m.size).toBe(0);
  });

  it("an invalid key is a 400 problem before anything else", async () => {
    const res = await tryHandleX402(
      post(
        "/api/v1/agent-verify",
        { sealId: SEAL },
        { "Idempotency-Key": "bad key" }
      ),
      ENV,
      undefined,
      { idempotencyStore: kvStub() }
    );
    expect(res!.status).toBe(400);
    expect(await res!.json()).toMatchObject({
      error: "invalid_idempotency_key",
    });
  });
});

describe("RateLimit headers", () => {
  it("a free call carries RateLimit-Policy and RateLimit", async () => {
    const res = await tryHandleX402(
      post("/api/v1/agent-verify", { sealId: SEAL }),
      ENV,
      undefined,
      {
        freeStore: memStore(),
        fetchImpl: sealFetch,
        replayStore: kvStub(),
        now: new Date("2026-12-22T23:00:00Z"),
      }
    );
    expect(res!.status).toBe(200);
    expect(res!.headers.get("RateLimit-Policy")).toBe(
      '"free-verify";q=3;w=86400'
    );
    expect(res!.headers.get("RateLimit")).toBe('"free-verify";r=2;t=3600');
    expect(res!.headers.get("Access-Control-Expose-Headers")).toMatch(
      /RateLimit/
    );
  });

  it("no RateLimit headers when the free allowance is not armed", async () => {
    const res = await tryHandleX402(post("/api/v1/agent-verify", {}), {
      X402_PAY_TO: PAY_TO,
    });
    expect(res!.headers.get("RateLimit-Policy")).toBeNull();
    expect(res!.headers.get("RateLimit")).toBeNull();
  });
});

describe("GET /openapi.json agent-readiness contract", () => {
  it("declares problem+json, Idempotency-Key, dry_run, RateLimit and x402 auth", async () => {
    const res = await tryHandleX402(
      new Request("https://authichain.com/openapi.json"),
      { X402_PAY_TO: PAY_TO }
    );
    const spec = (await res!.json()) as {
      paths: Record<string, Record<string, any>>;
      components: Record<string, any>;
    };
    expect(spec.components.schemas.Problem.required).toEqual([
      "type",
      "title",
      "status",
    ]);
    expect(spec.components.securitySchemes.x402Payment).toMatchObject({
      type: "apiKey",
      in: "header",
      name: "X-PAYMENT",
    });
    let ops = 0;
    let withExample = 0;
    for (const [, item] of Object.entries(spec.paths)) {
      for (const [method, op] of Object.entries(item)) {
        if (!["get", "post", "put", "patch", "delete", "head", "options"].includes(method)) continue;
        ops += 1;
        if (JSON.stringify(op).match(/"examples?":/)) withExample += 1;
        for (const [code, r] of Object.entries(
          op.responses as Record<string, any>
        )) {
          const n = Number(code);
          if (n >= 400 && n !== 402 && r.content) {
            expect(r.content[PROBLEM_JSON].schema).toEqual({
              $ref: "#/components/schemas/Problem",
            });
          }
        }
      }
    }
    expect(withExample).toBe(ops);
    const post = spec.paths["/api/v1/agent-verify"].post;
    const params = JSON.stringify(post.parameters);
    expect(params).toContain("IdempotencyKey");
    expect(params).toContain("DryRun");
    expect(spec.components.parameters.IdempotencyKey).toMatchObject({
      name: "Idempotency-Key",
      in: "header",
    });
    expect(spec.components.parameters.DryRun).toMatchObject({
      name: "dry_run",
      in: "query",
    });
    expect(post.responses["402"].content["application/json"].schema).toEqual({
      $ref: "#/components/schemas/PaymentRequired",
    });
    expect(Object.keys(post.responses["402"].headers)).toContain("RateLimit");
    expect(post["x-payment-info"]).toBeDefined();
    expect(post.operationId).toBe("agentVerifyAlias");
    expect(post.security).toBeUndefined();
    expect(spec.paths["/api/x402"].post.security).toBeUndefined();
    expect(spec.paths["/api/x402/receipt"].post.security).toBeUndefined();
    expect(spec.paths["/api/v1/case-manifest"].post.security).toBeUndefined();
    expect(spec.paths["/api/retain"].post.security).toBeUndefined();
    expect(spec.paths["/battery-passport"].get.security).toEqual([]); expect(spec.paths["/battery-passport"].get.operationId).toBe("getBatteryPassport"); expect(spec.paths["/battery-passport"].get.responses["400"]).toBeDefined(); expect(spec.paths["/battery-passport"].get.responses["404"]).toBeDefined();
    expect(spec.paths["/qron/r/{object_id}"].get.security).toEqual([]); expect(spec.paths["/qron/r/{object_id}"].get.description).toBeTruthy();
    expect(spec.paths["/api/x402/receipt"].get.security).toEqual([]);
    expect(spec.paths["/api/x402/receipt"].get["x-payment-info"]).toBeUndefined();
    expect(spec.paths["/api/v1/agent-verify/receipt/{id}"].get.security).toEqual([]);
    expect(spec.paths["/api/retain"].get.security).toEqual([]);
    expect(spec.paths["/api/retain/{id}"].get.security).toEqual([]);
  });
});
