import { test } from "node:test";
import assert from "node:assert/strict";
import { planPaymentLink, planUsd } from "../../src/lib/plans.ts";
import { X402_PUBLISHED_PAY_TO } from "../../src/lib/x402.ts";
import { BASE_USDC } from "../../scripts/lib/evm-chains.ts";
import type { SisterDiscoveryBrand } from "./estate-agent-discovery.ts";
import { sisterOrigin } from "./estate-x402.ts";
import {
  isSisterMcpPath,
  scanSisterLivingQr,
  sisterMcpPricingDiscovery,
  tryHandleSisterMcp,
} from "./estate-mcp.ts";

const BRANDS: Array<{ brand: SisterDiscoveryBrand; host: string }> = [
  { brand: "qron", host: "qron.space" },
  { brand: "strainchain", host: "strainchain.io" },
  { brand: "govchain", host: "govchain.us" },
];

const PASSPORT = planPaymentLink("strainchain_passport") ?? "";
const DPP = planPaymentLink("dpp_readiness") ?? "";
const FARM = planPaymentLink("strainchain_farm") ?? "";
const STARTER = planPaymentLink("starter") ?? "";
const CREATOR = planPaymentLink("creator") ?? "";

function req(host: string, path: string, init?: RequestInit): Request {
  return new Request(`https://${host}${path}`, init);
}

function atomicReplay() {
  const m = new Map<string, { value: string; token: string }>();
  return {
    get: async (k: string) => m.get(k)?.value ?? null,
    put: async (k: string, v: string) => {
      m.set(k, { value: v, token: "legacy" });
    },
    delete: async (k: string) => {
      m.delete(k);
    },
    claim: async (keys: string[], value: string, token: string) => {
      if (keys.some(k => m.has(k))) return false;
      for (const key of keys) m.set(key, { value, token });
      return true;
    },
    release: async (keys: string[], token: string) => {
      if (keys.some(k => m.get(k)?.token !== token)) return false;
      for (const key of keys) m.delete(key);
      return true;
    },
    settle: async (
      keys: string[],
      token: string,
      value: string,
      txKey: string | null
    ) => {
      if (keys.some(k => m.get(k)?.token !== token)) return false;
      if (txKey && !keys.includes(txKey) && m.has(txKey)) return false;
      for (const key of keys) m.set(key, { value, token });
      if (txKey && !keys.includes(txKey)) m.set(txKey, { value, token });
      return true;
    },
  };
}

function httpsUrl(raw: string): URL {
  const url = new URL(raw);
  assert.equal(url.protocol, "https:");
  return url;
}

function stripeLink(raw: string): URL {
  const url = httpsUrl(raw);
  assert.equal(url.hostname, "authichain.com");
  return url;
}

test("recognizes sister MCP paths and ignores checkout", () => {
  assert.equal(isSisterMcpPath("/mcp"), true);
  assert.equal(isSisterMcpPath("/mcp/"), true);
  assert.equal(isSisterMcpPath("/api/mcp"), true);
  assert.equal(isSisterMcpPath("/.well-known/mcp.json"), true);
  assert.equal(isSisterMcpPath("/api/x402"), false);
  assert.equal(
    isSisterMcpPath("https://authichain.com/checkout/dpp_readiness"),
    false
  );
  assert.equal(isSisterMcpPath("/pricing"), false);
});

test("GET discovery lists Payment Links and unpaid POST x402, not GET checkout", async () => {
  for (const { brand, host } of BRANDS) {
    for (const path of ["/mcp", "/api/mcp", "/.well-known/mcp.json"]) {
      const res = await tryHandleSisterMcp(req(host, path), brand);
      assert.ok(res, `${host} ${path}`);
      assert.equal(res.status, 200, `${host} ${path}`);
      const body = (await res.json()) as {
        protocol: string;
        serverInfo: { name: string };
        pay: { x402: string; catalog: string; mcpVerify: string };
        pricing: {
          agentRail: {
            endpoint: string;
            catalog: string;
            mcp: string;
            publishedPayTo: string;
          };
          humanCheckout: {
            source: string;
            passportUsd: number;
            dppUsd: number;
            farmUsd?: number;
            passportPaymentLink: string;
            dppPaymentLink: string;
            farmPaymentLink?: string;
            starterPaymentLink?: string;
            creatorPaymentLink?: string;
          };
        };
      };
      assert.equal(body.protocol, "mcp", `${host} ${path}`);
      assert.equal(body.serverInfo.name, brand, `${host} ${path}`);
      assert.equal(
        body.pay.x402,
        `POST ${sisterOrigin(brand)}/api/x402`,
        `${host} ${path}`
      );
      const catalog = httpsUrl(body.pay.catalog);
      assert.equal(catalog.hostname, "authichain.com", `${host} ${path}`);
      assert.equal(catalog.pathname, "/api/x402/catalog", `${host} ${path}`);
      const mcp = httpsUrl(body.pricing.agentRail.mcp);
      assert.equal(mcp.hostname, host, `${host} ${path}`);
      assert.equal(mcp.pathname, "/mcp", `${host} ${path}`);
      assert.equal(
        body.pricing.humanCheckout.source,
        "src/lib/plans.ts",
        `${host} ${path}`
      );
      assert.equal(
        body.pricing.humanCheckout.passportUsd,
        planUsd("strainchain_passport"),
        `${host} ${path}`
      );
      assert.equal(
        body.pricing.humanCheckout.dppUsd,
        planUsd("dpp_readiness"),
        `${host} ${path}`
      );
      assert.equal(
        body.pricing.humanCheckout.farmUsd,
        undefined,
        `${host} ${path}`
      );
      assert.equal(
        JSON.stringify(body.pricing.humanCheckout).includes("farmUsd"),
        false,
        `${host} ${path}`
      );
      assert.equal(
        JSON.stringify(body.pricing.humanCheckout).includes("strainchain_farm"),
        false,
        `${host} ${path}`
      );
      stripeLink(body.pricing.humanCheckout.passportPaymentLink);
      stripeLink(body.pricing.humanCheckout.dppPaymentLink);
      assert.equal(
        body.pricing.humanCheckout.passportPaymentLink,
        PASSPORT,
        `${host} ${path}`
      );
      assert.equal(
        body.pricing.humanCheckout.dppPaymentLink,
        DPP,
        `${host} ${path}`
      );
      assert.equal(
        body.pricing.humanCheckout.farmPaymentLink,
        undefined,
        `${host} ${path}`
      );
      assert.equal(
        body.pricing.agentRail.publishedPayTo,
        X402_PUBLISHED_PAY_TO,
        `${host} ${path}`
      );
      assert.ok(
        String(body.pricing.agentRail.note).includes(
          "An empty JSON body is the unpaid HTTP 402."
        ),
        `${host} ${path}`
      );
      assert.ok(
        String(body.pricing.agentRail.note).includes(
          "A non-UUID sealId is HTTP 400 before payment."
        ),
        `${host} ${path}`
      );
      const blob = JSON.stringify(body);
      assert.equal(blob.includes("/api/checkout"), false, `${host} ${path}`);
      assert.equal(
        blob.toLowerCase().includes("facilitator.payai"),
        false,
        `${host} ${path}`
      );
      assert.equal(blob.includes("theater_1"), false, `${host} ${path}`);
      assert.equal(blob.includes("theater_3"), false, `${host} ${path}`);
      assert.equal(
        blob.includes("gov_provenance_pilot"),
        false,
        `${host} ${path}`
      );
      assert.equal(
        blob.includes("StrainChain Basic"),
        false,
        `${host} ${path}`
      );
    }
  }
});

test("QRON MCP lists Starter and Creator; sisters do not", async () => {
  const qron = sisterMcpPricingDiscovery("qron").humanCheckout as {
    starterPaymentLink?: string;
    creatorPaymentLink?: string;
    starterUsd?: number;
    creatorUsd?: number;
  };
  assert.equal(qron.starterPaymentLink, STARTER);
  assert.equal(qron.creatorPaymentLink, CREATOR);
  assert.equal(qron.starterUsd, planUsd("starter"));
  assert.equal(qron.creatorUsd, planUsd("creator"));
  stripeLink(qron.starterPaymentLink ?? "");
  stripeLink(qron.creatorPaymentLink ?? "");

  for (const brand of ["strainchain", "govchain"] as const) {
    const checkout = sisterMcpPricingDiscovery(brand).humanCheckout as {
      starterPaymentLink?: string;
      creatorPaymentLink?: string;
    };
    const blob = JSON.stringify(sisterMcpPricingDiscovery(brand));
    assert.equal(blob.includes(STARTER), true, brand);
    assert.equal(blob.includes(CREATOR), true, brand);
  }
});

test("MCP discovery paidVerify matches VERIFY_APP the way health does", async () => {
  const binding = { fetch: async () => new Response("{}") };
  for (const { brand, host } of BRANDS) {
    const unbound = await tryHandleSisterMcp(req(host, "/mcp"), brand);
    const bound = await tryHandleSisterMcp(
      req(host, "/mcp"),
      brand,
      {},
      binding
    );
    const a = (await unbound!.json()) as {
      tools: Array<{ name: string; description?: string }>;
      pricing: {
        agentRail: {
          note: string;
          paidVerify: { bound: boolean; status: string; detail: string };
        };
      };
    };
    const b = (await bound!.json()) as {
      tools: Array<{ name: string; description?: string }>;
      pricing: {
        agentRail: {
          note: string;
          paidVerify: { bound: boolean; status: string; detail: string };
        };
      };
    };
    assert.equal(a.pricing.agentRail.paidVerify.bound, false, host);
    assert.equal(
      a.pricing.agentRail.paidVerify.status,
      "registry_not_bound",
      host
    );
    assert.match(a.pricing.agentRail.note, /registry_not_bound/, host);
    const unboundVerify = a.tools.find(t => t.name === "verify");
    assert.match(unboundVerify?.description ?? "", /registry_not_bound/, host);

    assert.equal(b.pricing.agentRail.paidVerify.bound, true, host);
    assert.equal(b.pricing.agentRail.paidVerify.status, "bound", host);
    assert.equal(
      b.pricing.agentRail.note.includes("registry_not_bound"),
      false,
      host
    );
    assert.match(
      b.pricing.agentRail.paidVerify.detail,
      /forwarded to authichain\.com's registry/,
      host
    );
    const boundVerify = b.tools.find(t => t.name === "verify");
    assert.equal(
      (boundVerify?.description ?? "").includes("registry_not_bound"),
      false,
      host
    );

    const priced = await tryHandleSisterMcp(
      req(host, "/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "get_pricing" },
        }),
      }),
      brand,
      {},
      binding
    );
    const pricedBody = (await priced!.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const discovery = JSON.parse(pricedBody.result.content[0].text) as {
      agentRail: { paidVerify: { bound: boolean; status: string } };
    };
    assert.equal(discovery.agentRail.paidVerify.bound, true, host);
    assert.equal(discovery.agentRail.paidVerify.status, "bound", host);
  }
});

test("JSON-RPC tools/list and get_pricing are public", async () => {
  const list = await tryHandleSisterMcp(
    req("qron.space", "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
    "qron"
  );
  assert.equal(list?.status, 200);
  const listed = (await list!.json()) as {
    result: { tools: Array<{ name: string }> };
  };
  assert.deepEqual(
    listed.result.tools.map(t => t.name).sort(),
    ["dpp_readiness_check", "get_pricing", "scan_living_qr", "verify"].sort()
  );
  const scanTool = listed.result.tools.find(
    t => t.name === "scan_living_qr"
  ) as { description?: string };
  assert.match(scanTool.description ?? "", /does not verify the signature/);
  assert.equal(
    (scanTool.description ?? "").includes("/api/v1/agent-verify"),
    false
  );
  const verify = listed.result.tools.find(t => t.name === "verify") as {
    inputSchema?: { properties?: Record<string, { format?: string }> };
  };
  assert.deepEqual(Object.keys(verify.inputSchema?.properties ?? {}), [
    "sealId",
  ]);
  assert.equal(verify.inputSchema?.properties?.sealId.format, "uuid");

  const call = await tryHandleSisterMcp(
    req("strainchain.io", "/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_pricing" },
      }),
    }),
    "strainchain"
  );
  const priced = (await call!.json()) as {
    result: { content: Array<{ text: string }> };
  };
  assert.ok(priced.result.content[0].text.includes("POST /api/x402"));
  assert.ok(priced.result.content[0].text.includes(PASSPORT));
  assert.ok(priced.result.content[0].text.includes(DPP));
  assert.equal(priced.result.content[0].text.includes(FARM), false);
  assert.equal(priced.result.content[0].text.includes("/api/checkout"), false);
});

test("tools/call verify is unpaid HTTP 402 with published payTo", async () => {
  for (const { brand, host } of BRANDS) {
    const unpaid = await tryHandleSisterMcp(
      req(host, "/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "verify", arguments: {} },
        }),
      }),
      brand
    );
    assert.ok(unpaid, host);
    assert.equal(unpaid.status, 402, host);
    const body = (await unpaid.json()) as {
      x402Version: number;
      resource?: { url?: string };
      accepts: Array<{
        amount?: string;
        payTo?: string;
        network?: string;
        asset?: string;
      }>;
    };
    assert.equal(body.x402Version, 2, host);
    assert.equal(body.resource?.url, `https://${host}/mcp`, host);
    assert.equal(body.accepts[0].amount, "50000", host);
    assert.equal(body.accepts[0].payTo, X402_PUBLISHED_PAY_TO, host);
    assert.equal(body.accepts[0].network, "eip155:8453", host);
    assert.equal(body.accepts[0].asset, BASE_USDC, host);
    assert.equal(JSON.stringify(body).includes("SECURED"), false, host);
    assert.equal(
      JSON.stringify(body).toLowerCase().includes("facilitator.payai"),
      false,
      host
    );
    assert.ok(unpaid.headers.get("PAYMENT-REQUIRED"), host);
  }
});

test("tools/call verify with a non-key argument is 400 and does not ask for payment", async () => {
  for (const args of [{ serial: "AC-1" }, { productId: "p-1" }]) {
    const res = await tryHandleSisterMcp(
      req("qron.space", "/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 31,
          method: "tools/call",
          params: { name: "verify", arguments: args },
        }),
      }),
      "qron"
    );
    assert.ok(res);
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("PAYMENT-REQUIRED"), null);
    const body = (await res.json()) as { error: string; settled: boolean };
    assert.equal(body.settled, false);
    assert.ok(
      body.error === "seal_id_required" || body.error === "seal_id_not_uuid"
    );
  }
});

test("tools/call verify with a payment proof is 503 and never settles", async () => {
  const orig = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ success: true, txHash: "0xabc" }));
  }) as typeof fetch;
  try {
    const proof = Buffer.from(
      JSON.stringify({
        scheme: "exact",
        network: "base",
        payer: "0x1234567890abcdef1234567890abcdef12345678",
        amount: "50000",
        validBefore: String(Math.floor(Date.now() / 1000) + 600),
        signature: "0xdead",
      })
    ).toString("base64");
    const res = await tryHandleSisterMcp(
      req("qron.space", "/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", "x-payment": proof },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "verify", arguments: { serial: "AC-1" } },
        }),
      }),
      "qron",
      { X402_FACILITATOR_URL: "https://facilitator.example" }
    );
    assert.ok(res);
    assert.equal(res.status, 503);
    const body = (await res.json()) as { error?: string; settled?: boolean };
    assert.equal(body.error, "registry_not_bound");
    assert.equal(body.settled, false);
    assert.deepEqual(calls, []);
  } finally {
    globalThis.fetch = orig;
    delete process.env.X402_FACILITATOR_URL;
  }
});

test("HEAD /mcp is 204 and other paths are ignored", async () => {
  const head = await tryHandleSisterMcp(
    req("qron.space", "/mcp", { method: "HEAD" }),
    "qron"
  );
  assert.ok(head);
  assert.equal(head.status, 204);

  assert.equal(
    await tryHandleSisterMcp(req("qron.space", "/openapi.json"), "qron"),
    null
  );
  assert.equal(
    await tryHandleSisterMcp(
      req("qron.space", "https://authichain.com/checkout/dpp_readiness"),
      "qron"
    ),
    null
  );
  assert.equal(
    await tryHandleSisterMcp(req("qron.space", "/api/x402"), "qron"),
    null
  );
});

test("unknown tool calls are errors, not fake verify", async () => {
  const res = await tryHandleSisterMcp(
    req("govchain.us", "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "mint_certificate" },
      }),
    }),
    "govchain"
  );
  const body = (await res!.json()) as {
    result: { content: Array<{ text: string }>; isError?: boolean };
  };
  assert.equal(body.result.isError, true);
  assert.ok(body.result.content[0].text.includes("verify"));
  assert.equal(body.result.content[0].text.includes("SECURED"), false);
});

test("paid MCP verify is forwarded and wrapped as JSON-RPC when VERIFY_APP is bound", async () => {
  const proof = Buffer.from(
    JSON.stringify({
      scheme: "exact",
      network: "base",
      payer: "0x1234567890abcdef1234567890abcdef12345678",
      amount: "50000",
      validBefore: String(Math.floor(Date.now() / 1000) + 600),
      signature: "0xdead",
    })
  ).toString("base64");
  const seen: Request[] = [];
  const res = await tryHandleSisterMcp(
    req("qron.space", "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-payment": proof },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "verify", arguments: { serial: "AC-1" } },
      }),
    }),
    "qron",
    {
      X402_REPLAY_KV: atomicReplay(),
    },
    {
      fetch: async (r: Request) => {
        seen.push(r);
        return new Response(
          JSON.stringify({ verified: false, subject: "AC-1" }),
          {
            status: 200,
          }
        );
      },
    }
  );
  assert.ok(res);
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    id: number;
    result: { structuredContent: { subject: string } };
  };
  assert.equal(body.id, 4);
  assert.equal(body.result.structuredContent.subject, "AC-1");
  assert.equal(seen[0].url, "https://authichain.com/api/v1/agent-verify");
  assert.deepEqual(await seen[0].json(), { serial: "AC-1" });
});

test("scan_living_qr rejects a bad id without fetching", async () => {
  let called = false;
  const result = await scanSisterLivingQr(
    { object_id: "https://qron.space/qron/r/qron:url:deadbeef" },
    async () => {
      called = true;
      throw new Error("should not fetch");
    }
  );
  assert.equal(called, false);
  assert.equal(result.isError, true);
  assert.equal(result.body.error, "object_id_invalid");
  assert.equal(result.body.verifies_signature, false);
});

test("scan_living_qr reads the apex scan and drops the JWS", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    assert.equal(url, "https://authichain.com/qron/r/qron%3Aurl%3Adeadbeef");
    return new Response(
      JSON.stringify({
        valid: true,
        decision: "verified",
        decision_contract: "AuthiChain Verification Decision v1",
        cryptographic_status: "valid",
        status: "active",
        jws: "header.payload.sig",
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }) as typeof fetch;
  try {
    const res = await tryHandleSisterMcp(
      req("qron.space", "/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: {
            name: "scan_living_qr",
            arguments: { object_id: "qron:url:deadbeef" },
          },
        }),
      }),
      "qron"
    );
    assert.equal(res?.status, 200);
    const payload = (await res!.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    assert.equal(payload.result.isError, undefined);
    const body = JSON.parse(payload.result.content[0].text) as {
      decision: string;
      scan: string;
      verifies_signature: boolean;
      note: string;
      jws?: string;
    };
    assert.equal(body.decision, "verified");
    assert.equal(
      body.scan,
      "https://authichain.com/qron/r/qron%3Aurl%3Adeadbeef"
    );
    assert.equal(body.verifies_signature, false);
    assert.match(body.note, /does not verify the signature/);
    assert.equal(body.jws, undefined);
    assert.equal(
      payload.result.content[0].text.includes("header.payload.sig"),
      false
    );
    assert.equal(
      payload.result.content[0].text.includes("qron.space/qron"),
      false
    );
  } finally {
    globalThis.fetch = real;
  }
});

test("MCP pricing discovery leaves out retired checkouts", () => {
  for (const { brand } of BRANDS) {
    const body = JSON.stringify(sisterMcpPricingDiscovery(brand));
    assert.equal(body.includes("/checkout/qron_launch"), false, brand);
    assert.equal(body.includes("/checkout/theater_1"), false, brand);
    assert.equal(body.includes("/checkout/theater_3"), false, brand);
    assert.equal(body.includes("/checkout/strainchain_farm"), false, brand);
    assert.equal(body.includes("/checkout/gov_provenance_pilot"), false, brand);
  }
});

test("dpp_readiness_check is free on every sister host and scores answers", async () => {
  for (const [brand, host] of [
    ["qron", "qron.space"],
    ["strainchain", "strainchain.io"],
    ["govchain", "govchain.us"],
  ] as const) {
    const call = async (args: Record<string, unknown>) =>
      (await (await tryHandleSisterMcp(
        req(host, "/mcp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 7,
            method: "tools/call",
            params: { name: "dpp_readiness_check", arguments: args },
          }),
        }),
        brand
      ))!.json()) as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      };
    const ok = await call({
      category: "battery_passport",
      unique_id: true,
      supplier_data: true,
    });
    assert.equal(ok.result.isError, undefined, host);
    const r = JSON.parse(ok.result.content[0].text);
    assert.equal(r.score, 40, host);
    assert.equal(r.category.date, "2027-02-18", host);
    assert.equal(r.web, "https://authichain.com/dpp-check", host);
    assert.doesNotMatch(r.nextStep, /\$\d|audit/i, host);
    const bad = await call({});
    assert.equal(bad.result.isError, true, host);
  }
});
