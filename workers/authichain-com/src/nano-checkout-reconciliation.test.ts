import { describe, expect, it } from "vitest";
import type { D1Like } from "./email-optin";
import {
  parseNanoCheckoutStatus,
  tryHandleNanoCheckoutReconciliation,
} from "./nano-checkout-reconciliation";
import type { NanoBlockInfo } from "./nano-settlement";

const REQUEST_ID = "f7e7c1b6-2b14-4e3b-93b0-7bd13c9c2ad0";
const CHECKOUT_ID = "checkout-250";
const HASH = "A".repeat(64);
const RAW = "1000000000000000000000000000000";
const SENDER = "nano_3sender000000000000000000000000000000000000000000000000000000";
const RECEIVE = "nano_1receive0000000000000000000000000000000000000000000000000000";
const CHECK_URL = "https://rpc.nano.to/check/checkout-250";
const NOW = new Date("2026-12-21T20:00:00.000Z");

const order = {
  request_id: REQUEST_ID,
  offer_id: "mcp-a2a-pilot",
  amount_usd_cents: 25_000,
  provider_checkout_id: CHECKOUT_ID,
  check_url: CHECK_URL,
  receive_address: RECEIVE,
  state: "pending_confirmation",
};

function providerStatus(overrides: Record<string, unknown> = {}) {
  return {
    id: CHECKOUT_ID,
    status: "complete",
    block: { hash: HASH, amount_raw: RAW },
    address: RECEIVE,
    currency: "USD",
    fiat_amount: "250.00",
    metadata: {
      request_id: REQUEST_ID,
      offer_id: "mcp-a2a-pilot",
      merchant: "AuthiChain",
    },
    ...overrides,
  };
}

function blockInfo(overrides: Partial<NanoBlockInfo> = {}): NanoBlockInfo {
  return {
    block_account: SENDER,
    amount: RAW,
    confirmed: "true",
    subtype: "send",
    contents: {
      type: "state",
      account: SENDER,
      link: "B".repeat(64),
      link_as_account: RECEIVE,
    },
    ...overrides,
  };
}

function fakeDb() {
  let settlement: Record<string, unknown> | null = null;
  let rateHits = 0;
  const inserted: unknown[][] = [];
  const db: D1Like = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              if (sql.includes("INSERT INTO nano_checkout_rate")) {
                rateHits += 1;
              } else if (sql.includes("INSERT INTO nano_settlements")) {
                inserted.push(args);
                if (!settlement) {
                  const [
                    request_id,
                    checkout_id,
                    block_hash,
                    sender_account,
                    receive_address,
                    amount_raw,
                    proof_json,
                    verified_at,
                  ] = args;
                  settlement = {
                    request_id,
                    checkout_id,
                    block_hash,
                    sender_account,
                    receive_address,
                    amount_raw,
                    proof_json,
                    verified_at,
                  };
                }
              }
              return { meta: { changes: 1 } };
            },
            async first<T>() {
              if (sql.includes("SELECT hits FROM nano_checkout_rate")) {
                return { hits: rateHits } as T;
              }
              if (sql.includes("FROM nano_checkout_orders")) {
                return order as T;
              }
              if (sql.includes("FROM nano_settlements")) {
                return settlement as T | null;
              }
              return null;
            },
          };
        },
      };
    },
  };
  return {
    db,
    inserted,
    get settlement() {
      return settlement;
    },
  };
}

function makeRequest() {
  return new Request("https://authichain.com/api/nano/reconcile", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://authichain.com",
      "cf-connecting-ip": "203.0.113.42",
    },
    body: JSON.stringify({ requestId: REQUEST_ID }),
  });
}

function makeFetch(options: {
  status?: Record<string, unknown>;
  block?: NanoBlockInfo;
}) {
  const calls: Array<{ url: string; method: string; body?: any }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || "GET";
    const sent = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body: sent });
    if (url === CHECK_URL) {
      return new Response(JSON.stringify(options.status ?? providerStatus()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "https://rpc.nano.to" && sent?.action === "block_info") {
      return new Response(JSON.stringify(options.block ?? blockInfo()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error("unexpected_network_target");
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("Nano checkout reconciliation", () => {
  it("requires provider checkout, metadata, fixed fiat amount, address, block hash and raw amount to match", () => {
    const valid = parseNanoCheckoutStatus(providerStatus(), order);
    expect(valid).toEqual({ ok: true, blockHash: HASH, amountRaw: RAW });

    const changed = [
      providerStatus({ id: "another-checkout" }),
      providerStatus({ address: SENDER }),
      providerStatus({ fiat_amount: "249.99" }),
      providerStatus({ metadata: { request_id: "other", offer_id: "mcp-a2a-pilot" } }),
      providerStatus({ block: { hash: "not-a-hash", amount_raw: RAW } }),
      providerStatus({ block: { hash: HASH } }),
    ];
    for (const value of changed) {
      expect(parseNanoCheckoutStatus(value, order).ok).toBe(false);
    }
  });

  it("records settlement only after the provider status and Nano block_info both match", async () => {
    const { db, inserted } = fakeDb();
    const { fetchImpl, calls } = makeFetch({});
    const response = await tryHandleNanoCheckoutReconciliation(
      makeRequest(),
      { DB: db, NANO_RPC_API_KEY: "server-only-test-key", X402_FREE_IP_SALT: "unit-test-salt" },
      { fetchImpl, now: NOW }
    );
    expect(response?.status).toBe(200);
    expect(await response?.json()).toMatchObject({
      ok: true,
      state: "settled",
      requestId: REQUEST_ID,
      checkoutId: CHECKOUT_ID,
      blockHash: HASH,
      amountRaw: RAW,
      fulfillment: "disabled",
    });
    expect(calls.map(call => call.url)).toEqual([
      CHECK_URL,
      "https://rpc.nano.to",
    ]);
    expect(calls[1].body).toEqual({
      action: "block_info",
      json_block: "true",
      hash: HASH,
    });
    expect(inserted).toHaveLength(1);
    expect(db.settlement).toMatchObject({
      request_id: REQUEST_ID,
      checkout_id: CHECKOUT_ID,
      block_hash: HASH,
      receive_address: RECEIVE,
      amount_raw: RAW,
    });
  });

  it("accepts the official Nano SDK check shape with top-level block hash and amount_raw", () => {
    const sdkShape = {
      id: CHECKOUT_ID,
      status: "complete",
      block: HASH,
      amount_raw: RAW,
    };
    expect(parseNanoCheckoutStatus(sdkShape, order)).toEqual({
      ok: true,
      blockHash: HASH,
      amountRaw: RAW,
    });
  });

  it("keeps a block in the intermediate detected state pending", () => {
    const detected = {
      id: CHECKOUT_ID,
      status: "detected",
      block: HASH,
      amount_raw: RAW,
    };
    expect(parseNanoCheckoutStatus(detected, order)).toEqual({
      ok: false,
      reason: "block_not_confirmed",
    });
  });

  it("does not persist a pending or detected payment", async () => {
    const { db, inserted } = fakeDb();
    const { fetchImpl, calls } = makeFetch({
      status: providerStatus({ status: "detected" }),
    });
    const response = await tryHandleNanoCheckoutReconciliation(
      makeRequest(),
      { DB: db, NANO_RPC_API_KEY: "server-only-test-key", X402_FREE_IP_SALT: "unit-test-salt" },
      { fetchImpl, now: NOW }
    );
    expect(response?.status).toBe(202);
    expect(await response?.json()).toMatchObject({
      state: "pending_confirmation",
      reason: "block_not_confirmed",
      fulfillment: "disabled",
    });
    expect(calls).toHaveLength(1);
    expect(inserted).toHaveLength(0);
  });

  it("keeps a provider-complete payment pending until Nano confirms the send block", async () => {
    const { db, inserted } = fakeDb();
    const notConfirmed = blockInfo({ confirmed: "false" });
    const { fetchImpl } = makeFetch({ block: notConfirmed });
    const response = await tryHandleNanoCheckoutReconciliation(
      makeRequest(),
      { DB: db, NANO_RPC_API_KEY: "server-only-test-key", X402_FREE_IP_SALT: "unit-test-salt" },
      { fetchImpl, now: NOW }
    );
    expect(response?.status).toBe(202);
    expect(await response?.json()).toMatchObject({
      state: "pending_confirmation",
      reason: "block_not_confirmed",
      fulfillment: "disabled",
    });
    expect(inserted).toHaveLength(0);
  });

  it("does not persist a provider payment whose Nano block targets another account", async () => {
    const { db, inserted } = fakeDb();
    const wrongDestination = blockInfo({
      contents: {
        type: "state",
        account: SENDER,
        link: "B".repeat(64),
        link_as_account: SENDER,
      },
    });
    const { fetchImpl } = makeFetch({ block: wrongDestination });
    const response = await tryHandleNanoCheckoutReconciliation(
      makeRequest(),
      { DB: db, NANO_RPC_API_KEY: "server-only-test-key", X402_FREE_IP_SALT: "unit-test-salt" },
      { fetchImpl, now: NOW }
    );
    expect(response?.status).toBe(409);
    expect(await response?.json()).toMatchObject({
      state: "reconcile_required",
      reason: "wrong_destination",
      fulfillment: "disabled",
    });
    expect(inserted).toHaveLength(0);
  });

  it("returns the stored proof on replay without querying provider or chain again", async () => {
    const { db } = fakeDb();
    const { fetchImpl } = makeFetch({});
    const first = await tryHandleNanoCheckoutReconciliation(
      makeRequest(),
      { DB: db, NANO_RPC_API_KEY: "server-only-test-key", X402_FREE_IP_SALT: "unit-test-salt" },
      { fetchImpl, now: NOW }
    );
    expect(first?.status).toBe(200);

    const shouldNotFetch = (async () => {
      throw new Error("unexpected_refetch");
    }) as typeof fetch;
    const replay = await tryHandleNanoCheckoutReconciliation(
      makeRequest(),
      { DB: db, NANO_RPC_API_KEY: "server-only-test-key", X402_FREE_IP_SALT: "unit-test-salt" },
      { fetchImpl: shouldNotFetch, now: new Date("2026-12-21T20:01:00.000Z") }
    );
    expect(replay?.status).toBe(200);
    expect(await replay?.json()).toMatchObject({
      idempotentReplay: true,
      state: "settled",
      blockHash: HASH,
    });
  });
});
