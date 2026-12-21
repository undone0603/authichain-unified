import { describe, expect, it } from "vitest";
import { tryHandleNanoPayments, type NanoPaymentsEnv } from "./nano-payments";
import type { D1Like } from "./email-optin";

const RECEIVE = "nano_1111111111111111111111111111111111111111111111111117353trpda";
const REQUEST_ID = "f7e7c1b6-2b14-4e3b-93b0-7bd13c9c2ad0";
const NOW = new Date("2026-12-21T16:00:00.000Z");

function fakeDb(initialHits = 0) {
  const orders = new Map<string, Record<string, any>>();
  let hits = initialHits;
  const calls: { sql: string; args: unknown[] }[] = [];
  const db: D1Like = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              calls.push({ sql, args });
              if (sql.includes("INSERT INTO nano_checkout_rate")) {
                hits += 1;
              } else if (sql.includes("INSERT INTO nano_checkout_orders")) {
                const [request_id, offer_id, title, amount_usd_cents, receive_address, created_at] = args;
                orders.set(String(request_id), {
                  request_id,
                  offer_id,
                  title,
                  amount_usd_cents,
                  receive_address,
                  provider_checkout_id: null,
                  browser_url: null,
                  check_url: null,
                  state: "creating",
                  created_at,
                  updated_at: created_at,
                });
              } else if (sql.includes("UPDATE nano_checkout_orders")) {
                const requestId = String(args[0]);
                const order = orders.get(requestId);
                if (order) {
                  if (sql.includes("provider_checkout_id = ?2")) {
                    order.provider_checkout_id = args[1];
                    order.check_url = args[2];
                    order.state = "reconcile_required";
                    order.updated_at = args[3];
                  } else {
                    order.provider_checkout_id = args[1];
                    order.browser_url = args[2];
                    order.check_url = args[3];
                    order.state = "pending_confirmation";
                    order.updated_at = args[4];
                  }
                }
              }
              return { meta: { changes: 1 } };
            },
            async first<T>() {
              calls.push({ sql, args });
              if (sql.includes("SELECT hits FROM nano_checkout_rate")) {
                return { hits } as T;
              }
              if (sql.includes("WHERE request_id = ?1")) {
                return (orders.get(String(args[0])) ?? null) as T | null;
              }
              return null;
            },
          };
        },
      };
    },
  };
  return { db, calls, orders };
}

function request(
  body: unknown = { requestId: REQUEST_ID, offerId: "mcp-a2a-pilot" }
): Request {
  return new Request("https://authichain.com/api/nano/checkout", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://authichain.com",
      "cf-connecting-ip": "203.0.113.9",
    },
    body: JSON.stringify(body),
  });
}

function env(db?: D1Like): NanoPaymentsEnv {
  return {
    DB: db,
    NANO_RPC_API_KEY: "server-only-test-key",
    NANO_RECEIVE_ADDRESS: RECEIVE,
    IP_HASH_SALT: "unit-test-salt",
  };
}

function providerFetch(counter: { calls: number }) {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    counter.calls += 1;
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer server-only-test-key");
    const sent = JSON.parse(String(init?.body));
    expect(sent.action).toBe("checkout");
    expect(sent.address).toBe(RECEIVE);
    expect(sent.amount).toBe("250.00");
    expect(sent.currency).toBe("USD");
    return new Response(
      JSON.stringify({
        id: "nano-checkout-123",
        browser: "https://rpc.nano.to/pay/nano-checkout-123",
        check: "https://rpc.nano.to/check/nano-checkout-123",
        address: RECEIVE,
        currency: "USD",
        fiat_amount: "250.00",
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }) as typeof fetch;
}

describe("Nano receive-only checkout intake", () => {
  it("reports the rail as disabled until server bindings are configured", async () => {
    const res = await tryHandleNanoPayments(
      new Request("https://authichain.com/api/nano/health"),
      {}
    );
    expect(res?.status).toBe(200);
    expect(await res?.json()).toMatchObject({
      provider: "nano.to",
      rail: "nano",
      configured: false,
      settlementVerification: "not_enabled",
      fulfillment: "disabled",
    });
  });

  it("creates a fixed-price hosted checkout and stores the internal check URL", async () => {
    const { db, orders } = fakeDb();
    const counter = { calls: 0 };
    const res = await tryHandleNanoPayments(request(), env(db), {
      fetchImpl: providerFetch(counter),
      now: NOW,
    });
    expect(res?.status).toBe(200);
    const result = await res?.json() as Record<string, any>;
    expect(result).toMatchObject({
      ok: true,
      rail: "nano",
      provider: "nano.to",
      state: "pending_confirmation",
      offerId: "mcp-a2a-pilot",
      checkoutId: "nano-checkout-123",
      paymentUrl: "https://rpc.nano.to/pay/nano-checkout-123",
      amount: { currency: "USD", value: "250.00" },
    });
    expect(result.paymentUrl).toBeDefined();
    expect(result.check_url).toBeUndefined();
    expect(result.notice).toContain("not settlement proof");
    expect(counter.calls).toBe(1);
    expect(orders.get(REQUEST_ID)?.state).toBe("pending_confirmation");
    expect(orders.get(REQUEST_ID)?.check_url).toBe(
      "https://rpc.nano.to/check/nano-checkout-123"
    );
  });

  it("reuses the existing invoice for the same idempotency key", async () => {
    const { db } = fakeDb();
    const counter = { calls: 0 };
    const fetchImpl = providerFetch(counter);
    const first = await tryHandleNanoPayments(request(), env(db), {
      fetchImpl,
      now: NOW,
    });
    const second = await tryHandleNanoPayments(request(), env(db), {
      fetchImpl,
      now: NOW,
    });
    expect(first?.status).toBe(200);
    expect(second?.status).toBe(200);
    expect(counter.calls).toBe(1);
  });

  it("rejects client-controlled prices and unknown offers", async () => {
    const { db } = fakeDb();
    const res = await tryHandleNanoPayments(
      request({ requestId: REQUEST_ID, offerId: "mcp-a2a-pilot", amount: "0.01" }),
      env(db),
      { fetchImpl: providerFetch({ calls: 0 }), now: NOW }
    );
    expect(res?.status).toBe(400);
  });

  it("refuses a checkout whose provider URL or receive address does not match", async () => {
    const { db, orders } = fakeDb();
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          id: "nano-checkout-123",
          browser: "https://evil.example/pay/nano-checkout-123",
          check: "https://rpc.nano.to/check/nano-checkout-123",
          address: RECEIVE,
          currency: "USD",
          fiat_amount: "250.00",
        }),
        { status: 200 }
      )) as typeof fetch;
    const res = await tryHandleNanoPayments(request(), env(db), {
      fetchImpl,
      now: NOW,
    });
    expect(res?.status).toBe(502);
    expect(orders.get(REQUEST_ID)?.state).toBe("reconcile_required");
  });

  it("rate-limits invoice creation per hashed client IP", async () => {
    const { db } = fakeDb(3);
    const counter = { calls: 0 };
    const res = await tryHandleNanoPayments(request(), env(db), {
      fetchImpl: providerFetch(counter),
      now: NOW,
    });
    expect(res?.status).toBe(429);
    expect(counter.calls).toBe(0);
  });
});
