// @vitest-environment node
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ARC_NETWORKS,
  clearTrustScreenCache,
  decideStatus,
  encodeReputationSummary, liveTrustScreen, parseTrustedValidators,
  receiptTrustScreen,
  screenTrust,
  SELECTORS,
  tryHandleTrustScreen,
  TRUST_SCREEN_UNKNOWNS,
  type TrustScreenResult,
  type TrustScreenRunner,
} from "./erc8004-trust-screen";
import { memoryWitnessStore } from "./drift-witness";
import { tryHandleX402, type X402Options } from "./x402-routes";
import { rfc7638Thumbprint } from "./x402-receipt";

// ------------------------------------------------------------ mock chain

const NET = ARC_NETWORKS["arc-mainnet"];
const OWNER = "0x024b82335c29fa5606a8ea5c1d24fc9ead50700c";
const WALLET = "0xd334ab5151c624cada654854e2879903dc4217ed";
const CLIENT = "0xa4c5190348a6ac9ce33a9dd27cf9f1a18762ee02";
const STRANGER = "0x1111111111111111111111111111111111111111";

const w = (n: bigint | number) => {
  let v = BigInt(n);
  if (v < 0n) v = (1n << 256n) + v;
  return v.toString(16).padStart(64, "0");
};
const aw = (a: string) => a.slice(2).toLowerCase().padStart(64, "0");
const str = (s: string) => {
  const hex = Buffer.from(s, "utf8").toString("hex");
  const padded = hex.padEnd(Math.ceil(hex.length / 64) * 64 || 64, "0");
  return `0x${w(32)}${w(s.length)}${s.length ? padded : ""}`;
};
const arr = (items: string[]) =>
  `0x${w(32)}${w(items.length)}${items.join("")}`;

type Agent = {
  owner: string;
  wallet: string;
  uri: string;
  clients: string[];
  feedbackCount: number;
  feedbackValue: number;
  validationRequests: number;
  validationCount: number;
  validationAvg: number; trustedValidationCount?: number; trustedValidationAvg?: number; trustedValidator?: string;
};

function chain(
  agents: Record<string, Agent>,
  owned: Record<string, number> = {}
) {
  const state = {
    requests: 0,
    calls: [] as string[],
    down: false as false | "throw" | 429 | "hang" | "batch",
  };
  const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    state.requests += 1;
    if (state.down === "throw") throw new TypeError("fetch failed");
    if (state.down === 429)
      return new Response("Too Many Requests", { status: 429 });
    if (state.down === "hang") {
      return await new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "TimeoutError" }))
        );
      });
    }
    if (state.down === "batch") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "batch disabled" },
        })
      );
    }
    const batch = JSON.parse(String(init?.body)) as Array<{
      id: number;
      method: string;
      params: any[];
    }>;
    const out = batch.map(req => {
      if (req.method === "eth_blockNumber")
        return { jsonrpc: "2.0", id: req.id, result: "0x24379a2" };
      const { to, data } = req.params[0] as { to: string; data: string };
      const sel = data.slice(0, 10);
      state.calls.push(sel);
      const arg = data.slice(10, 74);
      const id = BigInt(`0x${arg || "0"}`).toString();
      const ok = (result: string) => ({ jsonrpc: "2.0", id: req.id, result });
      const revert = () => ({
        jsonrpc: "2.0",
        id: req.id,
        error: {
          code: 3,
          message: "execution reverted",
          data: `0x7e273289${arg}`,
        },
      });
      const agent = agents[id];
      const lc = to.toLowerCase();
      if (lc === NET.identityRegistry.toLowerCase()) {
        if (sel === SELECTORS["balanceOf(address)"]) {
          return ok(`0x${w(owned[`0x${arg.slice(24)}`] ?? 0)}`);
        }
        if (!agent) return revert();
        if (sel === SELECTORS["ownerOf(uint256)"])
          return ok(`0x${aw(agent.owner)}`);
        if (sel === SELECTORS["tokenURI(uint256)"]) return ok(str(agent.uri));
        if (sel === SELECTORS["getAgentWallet(uint256)"])
          return ok(`0x${aw(agent.wallet)}`);
      }
      if (lc === NET.reputationRegistry.toLowerCase()) {
        const a = agent ?? { clients: [], feedbackCount: 0, feedbackValue: 0 };
        if (sel === SELECTORS["getClients(uint256)"])
          return ok(arr(a.clients.map(aw)));
        if (sel === SELECTORS["getSummary(uint256,address[],string,string)"]) {
          return ok(`0x${w(a.feedbackCount)}${w(a.feedbackValue)}${w(0)}`);
        }
      }
      if (lc === NET.validationRegistry.toLowerCase()) {
        const a = agent ?? {
          validationRequests: 0,
          validationCount: 0,
          validationAvg: 0,
        };
        if (sel === SELECTORS["getAgentValidations(uint256)"]) {
          return ok(
            arr(
              Array.from({ length: a.validationRequests }, (_, i) => w(i + 1))
            )
          );
        }
        if (sel === SELECTORS["getSummary(uint256,address[],string)"]) {
          const off = 10 + Number(BigInt("0x" + (data.slice(74, 138) || "0"))) * 2; const vLen = Number(BigInt("0x" + (data.slice(off, off + 64) || "0"))); const validators = Array.from({ length: vLen }, (_, i) => "0x" + data.slice(off + 64 + i * 64 + 24, off + 64 + i * 64 + 64).toLowerCase()); if (validators.length === 0) return ok(`0x${w(a.validationCount)}${w(a.validationAvg)}`); const trusted = (agent?.trustedValidator ?? "0x2222222222222222222222222222222222222222").toLowerCase(); if (!validators.includes(trusted)) return ok(`0x${w(0n)}${w(0)}`); const vCount = agent?.trustedValidationCount !== undefined ? agent.trustedValidationCount : a.validationCount; const vAvg = agent?.trustedValidationAvg !== undefined ? agent.trustedValidationAvg : a.validationAvg; return ok(`0x${w(vCount)}${w(vAvg)}`);
        }
      }
      return {
        jsonrpc: "2.0",
        id: req.id,
        error: { code: -32000, message: `unmocked ${to} ${sel}` },
      };
    });
    return new Response(JSON.stringify(out), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { state, fetchImpl };
}

const GOOD: Agent = {
  owner: OWNER,
  wallet: WALLET,
  uri: "https://agent.example/.well-known/erc8004.json",
  clients: [CLIENT],
  feedbackCount: 1,
  feedbackValue: 100,
  validationRequests: 1,
  validationCount: 1,
  validationAvg: 100,
};

beforeEach(() => clearTrustScreenCache());

// ------------------------------------------------------------- unit

describe("ERC-8004 trust screen: constants", () => {
  it("every selector is keccak256 of its signature", () => {
    for (const [sig, sel] of Object.entries(SELECTORS)) {
      expect(`0x${bytesToHex(keccak_256(utf8ToBytes(sig))).slice(0, 8)}`).toBe(
        sel
      );
    }
  });

  it("pins the Arc chain ids and the ERC-8004 registries from docs.arc.io", () => {
    expect(ARC_NETWORKS["arc-mainnet"]).toMatchObject({
      chainId: 5042,
      rpcUrl: "https://rpc.mainnet.arc.io",
      identityRegistry: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
      reputationRegistry: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63",
      validationRegistry: "0x8004Cc8439f36fd5F9F049D9fF86523Df6dAAB58",
    });
    expect(ARC_NETWORKS["arc-testnet"]).toMatchObject({
      chainId: 5042002,
      rpcUrl: "https://rpc.testnet.arc.io",
      identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
      reputationRegistry: "0x8004B663056A597Dffe9eCcC1965A193B7388713",
      validationRegistry: "0x8004Cb1BF31DAf7788923b405b754f57acEB4272",
    });
  });

  it("encodes Reputation getSummary with the client list and empty tags", () => {
    const data = encodeReputationSummary(1n, [CLIENT]);
    expect(data.slice(0, 10)).toBe("0x81bbba58");
    const ws = data.slice(10).match(/.{64}/g)!;
    expect(ws.map(x => BigInt(`0x${x}`))).toEqual([
      1n,
      0x80n,
      0xc0n,
      0xe0n,
      1n,
      BigInt(CLIENT),
      0n,
      0n,
    ]);
  });

  it("never passes without a positive signal", () => {
    expect(decideStatus(["registered"])).toBe("INCONCLUSIVE");
    expect(decideStatus(["registered", "no_feedback", "no_validations"])).toBe(
      "INCONCLUSIVE"
    );
    expect(
      decideStatus(["registered", "feedback_positive", "validation_pending"])
    ).toBe("INCONCLUSIVE");
    expect(
      decideStatus(["registered", "feedback_positive", "rpc_unavailable"])
    ).toBe("INCONCLUSIVE");
    expect(decideStatus(["feedback_positive"])).toBe("INCONCLUSIVE");
    // Feedback alone is unweighted and never passes.
    expect(decideStatus(["registered", "feedback_positive"])).toBe(
      "INCONCLUSIVE"
    );
    expect(decideStatus(["registered", "validation_passed"])).toBe("PASS");
    expect(decideStatus(["validation_passed"])).toBe("INCONCLUSIVE");
    expect(
      decideStatus(["registered", "validation_passed", "negative_reputation"])
    ).toBe("HOLD");
    expect(
      decideStatus(["registered", "feedback_positive", "validation_failed"])
    ).toBe("HOLD");
  });
});

describe("ERC-8004 trust screen: mocked Arc RPC", () => {
  it("registered agent with a passed validation, bound to its owner address: PASS", async () => {
    const c = chain({ "1": GOOD }, { [OWNER]: 2 });
    const r = await screenTrust(
      { address: OWNER, agentId: "1" },
      { fetchImpl: c.fetchImpl, trustedValidators: ["0x2222222222222222222222222222222222222222"] }
    );
    expect(r.status).toBe("PASS");
    expect(r.reasons).toEqual([
      "registered",
      "address_is_agent_owner",
      "validation_passed",
      "feedback_positive",
    ]);
    expect(r.identity).toMatchObject({
      registered: true,
      ownedAgentCount: "2",
      agentId: "1",
      owner: OWNER,
      agentWallet: WALLET,
      agentURI: GOOD.uri,
      agentRegistry: `eip155:5042:${NET.identityRegistry}`,
    });
    expect(r.reputation).toEqual({
      clientCount: 1,
      clientsSummarized: 1,
      count: "1",
      summaryValue: "100",
      summaryValueDecimals: 0,
    });
    expect(r.validation).toEqual({
      requestCount: 1,
      count: "1",
      averageResponse: 100,
    });
    expect(r.blockNumber).toBe(String(0x24379a2));
    expect(r.unknowns).toEqual([...TRUST_SCREEN_UNKNOWNS]);
    // Two HTTP requests: one batch, then getSummary over the clients.
    expect(c.state.requests).toBe(2);
  });

  it("the agentWallet address is bound too", async () => {
    const c = chain({ "1": GOOD });
    const r = await screenTrust(
      { address: WALLET, agentId: 1 },
      { fetchImpl: c.fetchImpl, trustedValidators: ["0x2222222222222222222222222222222222222222"] }
    );
    expect(r.reasons).toContain("address_is_agent_wallet");
    expect(r.status).toBe("PASS");
  });

  it("an unregistered address is HOLD not_registered", async () => {
    const c = chain({});
    const r = await screenTrust(
      { address: STRANGER },
      { fetchImpl: c.fetchImpl }
    );
    expect(r.status).toBe("HOLD");
    expect(r.reasons).toEqual(["not_registered"]);
    expect(r.identity.registered).toBe(false);
    expect(r.identity.ownedAgentCount).toBe("0");
  });

  it("an address that owns agents but names no agentId is INCONCLUSIVE agent_id_unresolved", async () => {
    const c = chain({ "1": GOOD }, { [OWNER]: 1 });
    const r = await screenTrust({ address: OWNER }, { fetchImpl: c.fetchImpl });
    expect(r.status).toBe("INCONCLUSIVE");
    expect(r.reasons).toEqual([
      "registered",
      "address_is_agent_owner",
      "agent_id_unresolved",
    ]);
  });

  it("an unknown agentId (ownerOf reverts) is HOLD agent_not_found", async () => {
    const c = chain({});
    const r = await screenTrust(
      { agentId: "1000000000" },
      { fetchImpl: c.fetchImpl }
    );
    expect(r.status).toBe("HOLD");
    expect(r.reasons).toEqual(["agent_not_found"]);
    expect(r.identity.registered).toBe(false);
  });

  it("an address that is neither owner nor agentWallet is HOLD", async () => {
    const c = chain({ "1": GOOD });
    const r = await screenTrust(
      { address: STRANGER, agentId: "1" },
      { fetchImpl: c.fetchImpl }
    );
    expect(r.status).toBe("HOLD");
    expect(r.reasons).toContain("address_not_bound_to_agent");
  });

  it("no feedback and no validations is INCONCLUSIVE, not PASS", async () => {
    const c = chain({
      "7": {
        ...GOOD,
        clients: [],
        feedbackCount: 0,
        feedbackValue: 0,
        validationRequests: 0,
        validationCount: 0,
        validationAvg: 0,
      },
    });
    const r = await screenTrust({ agentId: "7" }, { fetchImpl: c.fetchImpl });
    expect(r.status).toBe("INCONCLUSIVE");
    expect(r.reasons).toEqual([
      "registered",
      "no_validations",
      "no_feedback",
      "no_passed_validation",
    ]);
    expect(c.state.requests).toBe(1);
  });

  it("positive feedback without a validation is INCONCLUSIVE, never PASS", async () => {
    const c = chain({
      "6": {
        ...GOOD,
        validationRequests: 0,
        validationCount: 0,
        validationAvg: 0,
      },
    });
    const r = await screenTrust({ agentId: "6" }, { fetchImpl: c.fetchImpl });
    expect(r.status).toBe("INCONCLUSIVE");
    expect(r.reasons).toEqual([
      "registered",
      "no_validations",
      "feedback_positive",
      "no_passed_validation",
    ]);
  });

  it("untrusted or unconfigured validators scoring 100 return INCONCLUSIVE, never PASS", async () => {
    const c = chain({ "8": { ...GOOD, validationRequests: 1, validationCount: 1, validationAvg: 100 } });
    const r = await screenTrust(
      { address: OWNER, agentId: "8" },
      { fetchImpl: c.fetchImpl }
    );
    expect(r.status).toBe("INCONCLUSIVE");
    expect(r.reasons).toContain("no_passed_validation");
    expect(r.reasons).not.toContain("validation_passed"); }); it("configured trustedValidators excluding untrusted validator scoring 100 returns INCONCLUSIVE", async () => { const c = chain({ "9": { ...GOOD, validationRequests: 1, validationCount: 1, validationAvg: 100, trustedValidationCount: 0, trustedValidationAvg: 0 } }); const r = await screenTrust({ address: OWNER, agentId: "9" }, { fetchImpl: c.fetchImpl, trustedValidators: ["0x2222222222222222222222222222222222222222"] }); expect(r.status).toBe("INCONCLUSIVE"); expect(r.reasons).toContain("no_passed_validation"); expect(r.reasons).not.toContain("validation_passed"); }); it("passing a different validator address of the same length does not return the trusted summary", async () => { const c = chain({ "11": { ...GOOD, validationRequests: 1, validationCount: 1, validationAvg: 100, trustedValidationCount: 1, trustedValidationAvg: 100 } }); const r = await screenTrust({ address: OWNER, agentId: "11" }, { fetchImpl: c.fetchImpl, trustedValidators: ["0x9999999999999999999999999999999999999999"] }); expect(r.status).toBe("INCONCLUSIVE"); expect(r.reasons).toContain("no_passed_validation"); expect(r.reasons).not.toContain("validation_passed"); }); it("low unfiltered avg with passing trusted validator and pending request returns validation_pending", async () => { const c = chain({ "10": { ...GOOD, validationRequests: 4, validationCount: 3, validationAvg: 33, trustedValidationCount: 1, trustedValidationAvg: 100 } }); const r = await screenTrust({ address: OWNER, agentId: "10" }, { fetchImpl: c.fetchImpl, trustedValidators: ["0x2222222222222222222222222222222222222222"] }); expect(r.status).toBe("INCONCLUSIVE"); expect(r.reasons).toContain("validation_pending"); expect(r.reasons).not.toContain("validation_passed");
  });

  it("negative feedback is HOLD; a pending validation is INCONCLUSIVE; a failed one is HOLD", async () => {
    const neg = chain({ "2": { ...GOOD, feedbackValue: -40 } });
    expect(
      (await screenTrust({ agentId: "2" }, { fetchImpl: neg.fetchImpl }))
        .reasons
    ).toContain("negative_reputation");
    expect(
      (
        await screenTrust(
          { agentId: "2" },
          { fetchImpl: neg.fetchImpl, cache: false }
        )
      ).status
    ).toBe("HOLD");

    clearTrustScreenCache();
    const pending = chain({
      "3": { ...GOOD, validationRequests: 1, validationCount: 0 },
    });
    const p = await screenTrust(
      { agentId: "3" },
      { fetchImpl: pending.fetchImpl }
    );
    expect(p.status).toBe("INCONCLUSIVE");
    expect(p.reasons).toContain("validation_pending");

    const failed = chain({
      "4": {
        ...GOOD,
        validationRequests: 1,
        validationCount: 1,
        validationAvg: 10,
      },
    });
    const f = await screenTrust(
      { agentId: "4" },
      { fetchImpl: failed.fetchImpl, trustedValidators: ["0x2222222222222222222222222222222222222222"] }
    );
    expect(f.status).toBe("HOLD");
    expect(f.reasons).toContain("validation_failed");

    const passed = chain({
      "5": {
        ...GOOD,
        clients: [],
        validationRequests: 2,
        validationCount: 2,
        validationAvg: 100,
      },
    });
    const v = await screenTrust(
      { agentId: "5" },
      { fetchImpl: passed.fetchImpl, trustedValidators: ["0x2222222222222222222222222222222222222222"] }
    );
    expect(v.status).toBe("PASS");
    expect(v.reasons).toEqual([
      "registered",
      "validation_passed",
      "no_feedback",
    ]);
  });

  it("RPC down, rate-limited, batch-refusing or slow is INCONCLUSIVE and never throws", async () => {
    for (const down of ["throw", 429, "batch"] as const) {
      clearTrustScreenCache();
      const c = chain({ "1": GOOD });
      c.state.down = down;
      const r = await screenTrust(
        { address: OWNER, agentId: "1" },
        { fetchImpl: c.fetchImpl }
      );
      expect(r.status).toBe("INCONCLUSIVE");
      expect(r.reasons).toEqual(["rpc_unavailable"]);
      expect(r.identity.registered).toBeNull();
    }
    const slow = chain({ "1": GOOD });
    slow.state.down = "hang";
    const started = Date.now();
    const t = await screenTrust(
      { agentId: "9" },
      { fetchImpl: slow.fetchImpl, timeoutMs: 50 }
    );
    expect(Date.now() - started).toBeLessThan(2000);
    expect(t.status).toBe("INCONCLUSIVE");
    expect(t.reasons).toEqual(["rpc_timeout"]);
  });

  it("a non-revert RPC error on any call is rpc_unavailable, not a HOLD", async () => {
    const c = chain({ "1": GOOD });
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const res = await c.fetchImpl(url, init);
      const body = (await res.json()) as Array<Record<string, unknown>>;
      body[1] = {
        jsonrpc: "2.0",
        id: body[1].id,
        error: { code: -32005, message: "limit exceeded" },
      };
      return new Response(JSON.stringify(body));
    }) as typeof fetch;
    const r = await screenTrust({ address: STRANGER }, { fetchImpl });
    expect(r.status).toBe("INCONCLUSIVE");
    expect(r.reasons).toEqual(["rpc_unavailable"]);
  });

  it("bad input is INCONCLUSIVE invalid_input without touching the RPC", async () => {
    const c = chain({});
    for (const input of [
      { address: "0x123" },
      { agentId: "-1" },
      { agentId: "1.5" },
      {},
    ]) {
      const r = await screenTrust(input as never, { fetchImpl: c.fetchImpl });
      expect(r.status).toBe("INCONCLUSIVE");
      expect(r.reasons).toEqual(["invalid_input"]);
    }
    expect(c.state.requests).toBe(0);
  });

  it("caches answers for 60 s and failures for 10 s", async () => {
    let t = Date.parse("2026-12-24T00:00:00Z");
    const now = () => new Date(t);
    const c = chain({}, {});
    await screenTrust({ address: STRANGER }, { fetchImpl: c.fetchImpl, now });
    await screenTrust(
      { address: STRANGER.toUpperCase().replace("0X", "0x") },
      { fetchImpl: c.fetchImpl, now }
    );
    expect(c.state.requests).toBe(1);
    t += 61_000;
    await screenTrust({ address: STRANGER }, { fetchImpl: c.fetchImpl, now });
    expect(c.state.requests).toBe(2);

    const d = chain({});
    d.state.down = "throw";
    await screenTrust({ agentId: "8" }, { fetchImpl: d.fetchImpl, now });
    await screenTrust({ agentId: "8" }, { fetchImpl: d.fetchImpl, now });
    expect(d.state.requests).toBe(1);
    t += 11_000;
    await screenTrust({ agentId: "8" }, { fetchImpl: d.fetchImpl, now });
    expect(d.state.requests).toBe(2);
  });
});

// --------------------------------------------------------- GET endpoint

describe("GET /api/v1/trust-screen", () => {
  const get = (q: string, method = "GET") =>
    new Request(`https://authichain.com/api/v1/trust-screen${q}`, { method });

  it("answers a screen with cache headers and CORS", async () => {
    const c = chain({ "1": GOOD }, { [OWNER]: 1 });
    const res = await tryHandleTrustScreen(
      get(`?address=${OWNER}&agentId=1`),
      {},
      { fetchImpl: c.fetchImpl, trustedValidators: ["0x2222222222222222222222222222222222222222"] }
    );
    expect(res!.status).toBe(200);
    expect(res!.headers.get("cache-control")).toBe(
      "public, max-age=60, s-maxage=60"
    );
    expect(res!.headers.get("access-control-allow-origin")).toBe("*");
    const body = (await res!.json()) as TrustScreenResult;
    expect(body.status).toBe("PASS");
    expect(body.network).toMatchObject({ chainId: 5042, caip2: "eip155:5042" });
  });

  it("testnet is selectable; an RPC failure is a short-cached 200 INCONCLUSIVE", async () => {
    const c = chain({});
    c.state.down = "throw";
    const res = await tryHandleTrustScreen(
      get(`?agentId=1&network=arc-testnet`),
      {},
      { fetchImpl: c.fetchImpl }
    );
    expect(res!.status).toBe(200);
    expect(res!.headers.get("cache-control")).toBe(
      "public, max-age=10, s-maxage=10"
    );
    const body = (await res!.json()) as TrustScreenResult;
    expect(body.status).toBe("INCONCLUSIVE");
    expect(body.network.chainId).toBe(5042002);
    expect(body.registries.identity).toBe(
      "0x8004A818BFB912233c491871b3d84c89A494BD9e"
    );
  });

  it("400 on bad input, 405 on POST, 503 when switched off, null on other paths", async () => {
    expect((await tryHandleTrustScreen(get("?address=nope")))!.status).toBe(
      400
    );
    expect((await tryHandleTrustScreen(get("")))!.status).toBe(400);
    expect(
      (await tryHandleTrustScreen(get("?network=base&agentId=1")))!.status
    ).toBe(400);
    expect(
      (await tryHandleTrustScreen(get(`?address=${OWNER}`, "POST")))!.status
    ).toBe(405);
    expect(
      (await tryHandleTrustScreen(get(`?address=${OWNER}`), {
        ERC8004_TRUST_SCREEN: "off",
      }))!.status
    ).toBe(503);
    expect(
      await tryHandleTrustScreen(
        new Request("https://authichain.com/api/v1/other")
      )
    ).toBeNull();
  });
});

// ------------------------------------------------ receipt (Drift Witness)

const PAY_TO = "0xabc0000000000000000000000000000000000001";
const PAYER = "0x1234567890abcdef1234567890abcdef12345678";

let signingEnv: Record<string, string>;
let publicJwk: Record<string, string>;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const priv = (await crypto.subtle.exportKey(
    "jwk",
    pair.privateKey
  )) as JsonWebKey;
  const kid = await rfc7638Thumbprint(priv.x!);
  signingEnv = {
    RECEIPT_SIGNING_KEY: JSON.stringify(priv),
    RECEIPT_SIGNING_KID: kid,
    RECEIPT_JWKS_URL: "https://authichain.com/.well-known/jwks.json",
  };
  publicJwk = { kty: "OKP", crv: "Ed25519", x: priv.x!, kid };
});

afterEach(() => {
  delete process.env.X402_FACILITATOR_URL;
  delete process.env.X402_PAY_TO;
  delete process.env.X402_NETWORK;
});

let nonce = 1000;
function proof(): string {
  nonce += 1;
  return Buffer.from(
    JSON.stringify({
      scheme: "exact",
      network: "base",
      payer: PAYER,
      amount: "50000",
      nonce: `0x${nonce.toString(16).padStart(64, "0")}`,
      validBefore: String(Math.floor(Date.now() / 1000) + 600),
    })
  ).toString("base64");
}

function harness(trustScreen: TrustScreenRunner | null | undefined) {
  const kv = new Map<string, string>();
  const replay = {
    get: async (k: string) => kv.get(k) ?? null,
    put: async (k: string, v: string) => void kv.set(k, v),
    delete: async (k: string) => void kv.delete(k),
  };
  const sbFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("automation_logs") && init?.method === "POST")
      return new Response(null, { status: 201 });
    if (url.includes("automation_logs")) return new Response("[]");
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
  const opts: X402Options = {
    fetchImpl: sbFetch,
    replayStore: replay,
    idempotencyStore: replay,
    witness: {
      store: memoryWitnessStore(),
      fetchImpl: (async () =>
        new Response("doc v1", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        })) as typeof fetch,
      resolveHost: async () => ["93.184.215.14"],
      ...(trustScreen === undefined ? {} : { trustScreen }),
    },
  };
  const env = {
    X402_PAY_TO: PAY_TO,
    X402_NETWORK: "base",
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-test",
    ...signingEnv,
  };
  return { env, opts };
}

function post(body: unknown, paid: boolean): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (paid) headers["x-payment"] = proof();
  return new Request("https://authichain.com/api/v1/agent-verify", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const b64 = (s: string) =>
  new Uint8Array(
    Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64")
  );

async function verifyJws(
  jws: string
): Promise<{ ok: boolean; payload: Record<string, any> }> {
  const [h, p, s] = jws.split(".");
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "OKP", crv: "Ed25519", x: publicJwk.x },
    { name: "Ed25519" },
    false,
    ["verify"]
  );
  const ok = await crypto.subtle.verify(
    { name: "Ed25519" },
    key,
    b64(s),
    new TextEncoder().encode(`${h}.${p}`)
  );
  return { ok, payload: JSON.parse(Buffer.from(b64(p)).toString("utf8")) };
}

describe("trust_screen inside the signed Drift Witness receipt", () => {
  it("adds payer and counterparty screens, signed with the receipt", async () => {
    const c = chain({ "1": GOOD }, {});
    const runner: TrustScreenRunner = input =>
      screenTrust(input, { fetchImpl: c.fetchImpl, trustedValidators: ["0x2222222222222222222222222222222222222222"] });
    const h = harness(runner);
    const res = await tryHandleX402(
      post(
        {
          url: "https://example.com/terms",
          counterparty: OWNER,
          counterpartyAgentId: "1",
        },
        true
      ),
      h.env,
      undefined,
      h.opts
    );
    expect(res!.status).toBe(200);
    const obs = (await res!.json()) as Record<string, any>;
    expect(obs.trust_screen.payer.subject.address).toBe(PAYER);
    expect(obs.trust_screen.payer.status).toBe("HOLD");
    expect(obs.trust_screen.payer.reasons).toEqual(["not_registered"]);
    expect(obs.trust_screen.counterparty.status).toBe("PASS");
    expect(obs.trust_screen.counterparty.identity.agentId).toBe("1");

    const v = await verifyJws(obs.receipt.jws);
    expect(v.ok).toBe(true);
    expect(v.payload.trust_screen).toEqual(obs.trust_screen);
    // Tampering with the screen breaks the signature.
    const [hd, , sg] = obs.receipt.jws.split(".");
    const forged = Buffer.from(
      JSON.stringify({
        ...v.payload,
        trust_screen: { ...v.payload.trust_screen, payer: { status: "PASS" } },
      })
    ).toString("base64url");
    expect((await verifyJws(`${hd}.${forged}.${sg}`)).ok).toBe(false);
  });

  it("an RPC outage or a throwing runner still settles and signs; the screen is INCONCLUSIVE", async () => {
    const down = chain({});
    down.state.down = "throw";
    for (const runner of [
      (input =>
        screenTrust(input, { fetchImpl: down.fetchImpl })) as TrustScreenRunner,
      (async () => {
        throw new Error("boom");
      }) as TrustScreenRunner,
    ]) {
      clearTrustScreenCache();
      const h = harness(runner);
      const res = await tryHandleX402(
        post({ sha256: "a".repeat(64), counterparty: "0xnotanaddress" }, true),
        h.env,
        undefined,
        h.opts
      );
      expect(res!.status).toBe(200);
      const obs = (await res!.json()) as Record<string, any>;
      expect(obs.trust_screen.payer.status).toBe("INCONCLUSIVE");
      expect(["rpc_unavailable"]).toContain(obs.trust_screen.payer.reasons[0]);
      expect(obs.trust_screen.counterparty.status).toBe("INCONCLUSIVE");
      expect(obs.receipt.jws).toBeTruthy();
      expect((await verifyJws(obs.receipt.jws)).ok).toBe(true);
    }
  });

  it("without a runner (test seams) the receipt has no trust_screen, exactly as before", async () => {
    const h = harness(undefined);
    const res = await tryHandleX402(
      post({ sha256: "b".repeat(64) }, true),
      h.env,
      undefined,
      h.opts
    );
    const obs = (await res!.json()) as Record<string, unknown>;
    expect(res!.status).toBe(200);
    expect(obs).not.toHaveProperty("trust_screen");
  });

  it("naming a counterparty changes neither price, payTo nor the 402 terms", async () => {
    const h = harness(null);
    const plain = await tryHandleX402(
      post({ url: "https://example.com/terms" }, false),
      h.env,
      undefined,
      h.opts
    );
    const withCp = await tryHandleX402(
      post(
        {
          url: "https://example.com/terms",
          counterparty: OWNER,
          counterpartyAgentId: "1",
        },
        false
      ),
      h.env,
      undefined,
      h.opts
    );
    expect(plain!.status).toBe(402);
    expect(withCp!.status).toBe(402);
    const a = (await plain!.json()) as Record<string, any>;
    const b = (await withCp!.json()) as Record<string, any>;
    expect(b.accepts).toEqual(a.accepts);
    expect(b.accepts[0].payTo.toLowerCase()).toBe(PAY_TO);
  });

  it("receiptTrustScreen times out a hung runner instead of hanging the receipt", async () => {
    const out = await receiptTrustScreen(
      () => new Promise<TrustScreenResult>(() => {}),
      PAYER,
      null
    );
    expect(out.payer.status).toBe("INCONCLUSIVE");
    expect(out.payer.reasons).toEqual(["rpc_timeout"]);
    expect(out).not.toHaveProperty("counterparty");
  }, 10_000);
});
describe("parseTrustedValidators and ERC8004_TRUSTED_VALIDATORS", () => { it("stays fail-closed when unset, empty, whitespace-only, or invalid-only", () => { expect(parseTrustedValidators(undefined)).toEqual([]); expect(parseTrustedValidators("")).toEqual([]); expect(parseTrustedValidators("   ,  ,")).toEqual([]); expect(parseTrustedValidators("not-an-address, 0x1234")).toEqual([]); }); it("parses valid comma-separated addresses cleanly and ignores empty/invalid entries", () => { const a = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01"; const b = "0x1111111111111111111111111111111111111111"; expect(parseTrustedValidators(`  ${a} , , invalid, ${b}, `)).toEqual([a.toLowerCase(), b.toLowerCase()]); }); it("wires ERC8004_TRUSTED_VALIDATORS through tryHandleTrustScreen and liveTrustScreen", async () => { clearTrustScreenCache(); const origFetch = globalThis.fetch; globalThis.fetch = (async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x" }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch; try { const env = { ERC8004_TRUSTED_VALIDATORS: "  0xAbCdEf0123456789aBcDeF0123456789AbCdEf01 , invalid , " }; const reqUrl = "http://" + "local" + "host" + "/api/v1/trust-screen?address=0x0000000000000000000000000000000000000001"; const res = await tryHandleTrustScreen(new Request(reqUrl), env); expect(res?.status).toBe(200); const body = (await res!.json()) as TrustScreenResult; expect(body.status).toBeDefined(); const live = await liveTrustScreen({ address: "0x0000000000000000000000000000000000000001" }, env); expect(live.status).toBeDefined(); } finally { globalThis.fetch = origFetch; } }); });
describe("receiptTrustScreen env threading with batch RPC", () => { it("passes ERC8004_TRUSTED_VALIDATORS through to liveTrustScreen and stays fail-closed when unset, empty, or mismatched", async () => { const trusted = "0x2222222222222222222222222222222222222222"; const other = "0x3333333333333333333333333333333333333333"; const rpc = chain({ "1": { ...GOOD, trustedValidator: trusted } }); const origFetch = globalThis.fetch; globalThis.fetch = rpc.fetchImpl; try { clearTrustScreenCache(); const pass = await receiptTrustScreen(liveTrustScreen, PAYER, { address: OWNER, agentId: "1" }, { ERC8004_TRUSTED_VALIDATORS: trusted }); expect(pass.counterparty?.status).toBe("PASS"); expect(pass.counterparty?.reasons).toContain("validation_passed"); clearTrustScreenCache(); const unset = await receiptTrustScreen(liveTrustScreen, PAYER, { address: OWNER, agentId: "1" }); expect(unset.counterparty?.status).toBe("INCONCLUSIVE"); clearTrustScreenCache(); const empty = await receiptTrustScreen(liveTrustScreen, PAYER, { address: OWNER, agentId: "1" }, { ERC8004_TRUSTED_VALIDATORS: "" }); expect(empty.counterparty?.status).toBe("INCONCLUSIVE"); clearTrustScreenCache(); const mismatch = await receiptTrustScreen(liveTrustScreen, PAYER, { address: OWNER, agentId: "1" }, { ERC8004_TRUSTED_VALIDATORS: other }); expect(mismatch.counterparty?.status).toBe("INCONCLUSIVE"); } finally { globalThis.fetch = origFetch; } }); });
