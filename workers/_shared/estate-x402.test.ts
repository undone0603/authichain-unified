import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE_USDC } from "../../scripts/lib/evm-chains.ts";
import { planPaymentLink, planUsd } from "../../src/lib/plans.ts";
import { X402_PUBLISHED_PAY_TO } from "../../src/lib/x402.ts";
import {
  canonicalVerifyBinding,
  isSisterX402Path,
  sisterOrigin,
  tryHandleSisterX402,
} from "./estate-x402.ts";
import { sisterBrandFromHost } from "./estate-x402-catalog.ts";
import type { SisterDiscoveryBrand } from "./estate-agent-discovery.ts";

const BRANDS: Array<{ brand: SisterDiscoveryBrand; host: string }> = [
  { brand: "qron", host: "qron.space" },
  { brand: "strainchain", host: "strainchain.io" },
  { brand: "govchain", host: "govchain.us" },
];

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

test("recognizes sister x402 paths and ignores marketing paths", () => {
  assert.equal(isSisterX402Path("/api/x402"), true);
  assert.equal(isSisterX402Path("/api/x402/"), true);
  assert.equal(isSisterX402Path("/api/x402/health"), true);
  assert.equal(isSisterX402Path("/api/x402/health/"), true);
  assert.equal(isSisterX402Path("/api/x402/catalog"), true);
  assert.equal(isSisterX402Path("/api/x402/catalog/"), true);
  assert.equal(isSisterX402Path("/.well-known/x402.json"), true);
  assert.equal(isSisterX402Path("/.well-known/x402"), true);
  assert.equal(isSisterX402Path("/openapi.json"), false);
  assert.equal(
    isSisterX402Path("https://authichain.com/checkout/dpp_readiness"),
    false
  );
  assert.equal(isSisterX402Path("/pricing"), false);
});

test("sisterBrandFromHost maps live apexes only", () => {
  assert.equal(sisterBrandFromHost("qron.space"), "qron");
  assert.equal(sisterBrandFromHost("strainchain.io"), "strainchain");
  assert.equal(sisterBrandFromHost("govchain.us"), "govchain");
  assert.equal(sisterBrandFromHost("authichain.com"), null);
});

test("sisterOrigin is the live apex, not authichain.com", () => {
  assert.equal(sisterOrigin("qron"), "https://qron.space");
  assert.equal(sisterOrigin("strainchain"), "https://strainchain.io");
  assert.equal(sisterOrigin("govchain"), "https://govchain.us");
});

test("unpaid POST /api/x402 is 402 v2 with published payTo and sister resource", async () => {
  for (const { host } of BRANDS) {
    const res = await tryHandleSisterX402(
      req(host, "/api/x402", { method: "POST" })
    );
    assert.ok(res, host);
    assert.equal(res.status, 402, host);
    const body = (await res.json()) as {
      x402Version: number;
      resource?: { url?: string };
      accepts: Array<{
        payTo: string;
        amount?: string;
        maxAmountRequired?: string;
        network?: string;
        asset?: string;
        outputSchema?: { input?: { type?: string; method?: string } };
      }>;
      extensions?: { bazaar?: { info?: { input?: { method?: string } } } };
    };
    assert.equal(body.x402Version, 2, host);
    assert.equal(body.resource?.url, `https://${host}/api/x402`, host);
    assert.equal(body.accepts[0].amount, "50000", host);
    assert.equal(body.accepts[0].maxAmountRequired, undefined, host);
    assert.equal(body.accepts[0].network, "eip155:8453", host);
    assert.equal(body.accepts[0].payTo, X402_PUBLISHED_PAY_TO, host);
    assert.equal(body.accepts[0].asset, BASE_USDC, host);
    assert.equal(body.accepts[0].outputSchema?.input?.type, "http", host);
    assert.equal(body.accepts[0].outputSchema?.input?.method, "POST", host);
    assert.equal(body.extensions?.bazaar?.info?.input?.method, "POST", host);
    const blob = JSON.stringify(body).toLowerCase();
    assert.equal(blob.includes("facilitator.payai"), false, host);
    assert.equal(blob.includes("/api/checkout"), false, host);

    const required = res.headers.get("PAYMENT-REQUIRED");
    assert.ok(required, host);
    const v2 = JSON.parse(Buffer.from(required, "base64").toString("utf8")) as {
      x402Version: number;
      resource?: { url?: string };
      accepts: Array<{ amount?: string; payTo?: string; network?: string }>;
      extensions?: { bazaar?: unknown };
    };
    assert.equal(v2.x402Version, 2, host);
    assert.equal(v2.resource?.url, `https://${host}/api/x402`, host);
    assert.equal(v2.accepts[0].amount, "50000", host);
    assert.equal(v2.accepts[0].payTo, X402_PUBLISHED_PAY_TO, host);
    assert.equal(v2.accepts[0].network, "eip155:8453", host);
    assert.ok(v2.extensions?.bazaar, host);
  }
});

test("quote JSON without sealId is unpaid 402; a non-UUID sealId is 400", async () => {
  for (const body of [{ probe: "suggestions" }, { productId: "p-1" }]) {
    const res = await tryHandleSisterX402(
      req("qron.space", "/api/x402", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    );
    assert.ok(res);
    assert.equal(res.status, 402);
    assert.ok(res.headers.get("PAYMENT-REQUIRED"));
  }
  const badId = await tryHandleSisterX402(
    req("qron.space", "/api/x402", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sealId: "AC-DEMO-001" }),
    })
  );
  assert.ok(badId);
  assert.equal(badId.status, 400);
  assert.equal(badId.headers.get("PAYMENT-REQUIRED"), null);
  const badJson = (await badId.json()) as { error: string; settled: boolean };
  assert.equal(badJson.settled, false);
  assert.equal(badJson.error, "seal_id_not_uuid");
  const empty = await tryHandleSisterX402(
    req("qron.space", "/api/x402", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })
  );
  assert.ok(empty);
  assert.equal(empty.status, 402);
  assert.ok(empty.headers.get("PAYMENT-REQUIRED"));
});

test("GET /api/x402 and /api/x402/health are 200 health", async () => {
  for (const { host } of BRANDS) {
    for (const path of ["/api/x402", "/api/x402/health"]) {
      const res = await tryHandleSisterX402(req(host, path));
      assert.ok(res, `${host} ${path}`);
      assert.equal(res.status, 200, `${host} ${path}`);
      const body = (await res.json()) as {
        payTo: string;
        status: string;
        ready: boolean;
        mode: string;
        facilitator: { configured: boolean; reachable: boolean };
        pricePerCall: { usd: number; atomic: string };
        aliases?: string[];
      };
      assert.equal(body.payTo, X402_PUBLISHED_PAY_TO, `${host} ${path}`);
      assert.equal(body.pricePerCall.usd, 0.05, `${host} ${path}`);
      assert.equal(body.pricePerCall.atomic, "50000", `${host} ${path}`);
      assert.equal(body.status, "not_configured", `${host} ${path}`);
      assert.equal(body.ready, false, `${host} ${path}`);
      assert.equal(body.mode, "not_configured", `${host} ${path}`);
      assert.equal(body.facilitator.configured, false, `${host} ${path}`);
    }
  }
});

function proofHeader(p: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(p)).toString("base64");
}

const PAYER = "0x1234567890abcdef1234567890abcdef12345678";

test("POST with a structural proof is refused 503 before any settlement", async () => {
  const header = proofHeader({
    scheme: "exact",
    network: "base",
    payer: PAYER,
    amount: "50000",
    validBefore: String(Math.floor(Date.now() / 1000) + 600),
  });
  const res = await tryHandleSisterX402(
    req("qron.space", "/api/x402", {
      method: "POST",
      headers: { "x-payment": header, "content-type": "application/json" },
      body: JSON.stringify({ sealId: "seal-1" }),
    })
  );
  assert.ok(res);
  assert.equal(res.status, 503);
  const body = (await res.json()) as { error?: string; settled?: boolean };
  assert.equal(body.error, "registry_not_bound");
  assert.equal(body.settled, false);
});

test("POST with a live facilitator never calls /settle: no registry, no charge", async () => {
  const orig = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ success: true, txHash: "0xabc" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const header = proofHeader({
      scheme: "exact",
      network: "base",
      payer: PAYER,
      amount: "50000",
      validBefore: String(Math.floor(Date.now() / 1000) + 600),
      signature: "0xdead",
    });
    const res = await tryHandleSisterX402(
      req("strainchain.io", "/api/x402", {
        method: "POST",
        headers: { "x-payment": header, "content-type": "application/json" },
        body: JSON.stringify({ sealId: "seal-1" }),
      }),
      { X402_FACILITATOR_URL: "https://facilitator.example" }
    );
    assert.ok(res);
    assert.equal(res.status, 503);
    const body = (await res.json()) as {
      error?: string;
      verified?: boolean;
      settlement?: unknown;
    };
    assert.equal(body.error, "registry_not_bound");
    assert.equal(body.verified, undefined);
    assert.equal(body.settlement, undefined);
    assert.equal(res.headers.get("PAYMENT-RESPONSE"), null);
    assert.deepEqual(calls, []);
  } finally {
    globalThis.fetch = orig;
    delete process.env.X402_FACILITATOR_URL;
  }
});

test("HEAD /api/x402 is 204 and other paths are ignored", async () => {
  const head = await tryHandleSisterX402(
    req("qron.space", "/api/x402", { method: "HEAD" })
  );
  assert.ok(head);
  assert.equal(head.status, 204);

  const catalogHead = await tryHandleSisterX402(
    req("qron.space", "/api/x402/catalog", { method: "HEAD" })
  );
  assert.ok(catalogHead);
  assert.equal(catalogHead.status, 204);

  assert.equal(
    await tryHandleSisterX402(req("qron.space", "/openapi.json")),
    null
  );
  assert.equal(
    await tryHandleSisterX402(
      req("qron.space", "https://authichain.com/checkout/dpp_readiness")
    ),
    null
  );
});

test("GET /api/x402/catalog is 200 with Farm+Passport+DPP Payment Links", async () => {
  const passport = planPaymentLink("strainchain_passport") ?? "";
  const dpp = planPaymentLink("dpp_readiness") ?? "";
  assert.equal(new URL(passport).hostname, "authichain.com");
  assert.equal(new URL(dpp).hostname, "authichain.com");

  for (const { brand, host } of BRANDS) {
    const res = await tryHandleSisterX402(req(host, "/api/x402/catalog"));
    assert.ok(res, host);
    assert.equal(res.status, 200, host);
    const body = (await res.json()) as {
      protocol: string;
      x402Version: number;
      brand: string;
      catalog: string;
      payTo: string;
      pricePerCall: { usd: number; atomic: string };
      endpoints: Array<{ path: string; paid: boolean; method: string }>;
      humanCheckout: {
        rail: string;
        passportUsd: number;
        dppUsd: number;
        farmUsd?: number;
        passportPaymentLink?: string;
        dppPaymentLink?: string;
        farmPaymentLink?: string;
        starterUsd?: number;
        creatorUsd?: number;
        starterPaymentLink?: string;
        creatorPaymentLink?: string;
        source: string;
      };
    };
    assert.equal(body.protocol, "x402", host);
    assert.equal(body.x402Version, 2, host);
    assert.equal(body.catalog, "/api/x402/catalog", host);
    assert.equal(body.payTo, X402_PUBLISHED_PAY_TO, host);
    assert.equal(body.pricePerCall.usd, 0.05, host);
    assert.equal(body.pricePerCall.atomic, "50000", host);
    assert.equal(
      body.endpoints.some(e => e.paid && e.path === "/api/x402"),
      true,
      host
    );
    assert.equal(
      body.endpoints.some(e => e.path === "/mcp"),
      false,
      host
    );
    assert.equal(body.humanCheckout.rail, "stripe", host);
    assert.equal(body.humanCheckout.source, "src/lib/plans.ts", host);
    assert.equal(
      body.humanCheckout.passportUsd,
      planUsd("strainchain_passport"),
      host
    );
    assert.equal(body.humanCheckout.dppUsd, planUsd("dpp_readiness"), host);
    assert.equal(body.humanCheckout.farmUsd, undefined, host);
    assert.equal(
      JSON.stringify(body.humanCheckout).includes("farmUsd"),
      false,
      host
    );
    assert.equal(body.humanCheckout.passportPaymentLink, passport, host);
    assert.equal(body.humanCheckout.dppPaymentLink, dpp, host);
    assert.equal(body.humanCheckout.farmPaymentLink, undefined, host);
    assert.equal(
      new URL(body.humanCheckout.passportPaymentLink ?? "").hostname,
      "authichain.com",
      host
    );
    assert.equal(
      new URL(body.humanCheckout.dppPaymentLink ?? "").hostname,
      "authichain.com",
      host
    );
    assert.equal(body.humanCheckout.farmPaymentLink, undefined, host);

    const blob = JSON.stringify(body);
    assert.equal(blob.includes("/api/checkout"), false, host);
    assert.equal(blob.toLowerCase().includes("facilitator.payai"), false, host);
    assert.equal(blob.includes("/checkout/qron_launch"), false, host);
    assert.equal(blob.includes("/checkout/theater_1"), false, host);
    assert.equal(blob.includes("/checkout/theater_3"), false, host);
    assert.equal(blob.includes("/checkout/strainchain_farm"), false, host);
    assert.equal(blob.includes("/checkout/gov_provenance_pilot"), false, host);

    if (brand === "qron") {
      const starter = planPaymentLink("starter") ?? "";
      const creator = planPaymentLink("creator") ?? "";
      assert.equal(body.humanCheckout.starterUsd, planUsd("starter"), host);
      assert.equal(body.humanCheckout.creatorUsd, planUsd("creator"), host);
      assert.equal(body.humanCheckout.starterPaymentLink, starter, host);
      assert.equal(body.humanCheckout.creatorPaymentLink, creator, host);
      assert.equal(new URL(starter).hostname, "authichain.com");
      assert.equal(new URL(creator).hostname, "authichain.com");
    } else {
      assert.equal(body.humanCheckout.starterPaymentLink, undefined, host);
      assert.equal(body.humanCheckout.creatorPaymentLink, undefined, host);
    }
  }
});

test("GET /.well-known/x402 and /.well-known/x402.json serve the same v2 catalog", async () => {
  const catalog = await tryHandleSisterX402(
    req("strainchain.io", "/.well-known/x402.json")
  );
  const bare = await tryHandleSisterX402(
    req("strainchain.io", "/.well-known/x402")
  );
  assert.ok(catalog);
  assert.ok(bare);
  assert.equal(catalog.status, 200);
  assert.equal(bare.status, 200);
  const catalogBody = (await catalog.json()) as {
    catalog: string;
    x402Version: number;
    protocol: string;
  };
  const bareBody = (await bare.json()) as {
    catalog: string;
    x402Version: number;
    protocol: string;
  };
  assert.equal(catalogBody.catalog, "/api/x402/catalog");
  const { timestamp: catalogTs, ...catalogRest } = catalogBody as typeof catalogBody & {
    timestamp?: string;
  };
  const { timestamp: bareTs, ...bareRest } = bareBody as typeof bareBody & {
    timestamp?: string;
  };
  assert.deepEqual(bareRest, catalogRest);
  assert.equal(typeof catalogTs, "string");
  assert.equal(typeof bareTs, "string");
  assert.equal(bareBody.x402Version, 2);
  assert.equal(bareBody.protocol, "x402");
  assert.equal("version" in bareBody, false);

  const post = await tryHandleSisterX402(
    req("qron.space", "/api/x402/catalog", { method: "POST" })
  );
  assert.ok(post);
  assert.equal(post.status, 405);
});

test("POST with a proof is forwarded to authichain.com when VERIFY_APP is bound", async () => {
  const header = proofHeader({
    scheme: "exact",
    network: "base",
    payer: PAYER,
    amount: "50000",
    validBefore: String(Math.floor(Date.now() / 1000) + 600),
  });
  const seen: Request[] = [];
  const res = await tryHandleSisterX402(
    req("qron.space", "/api/x402", {
      method: "POST",
      headers: { "x-payment": header, "content-type": "application/json" },
      body: JSON.stringify({ sealId: "seal-1" }),
    }),
    {
      X402_REPLAY_KV: atomicReplay(),
    },
    {
      fetch: async (r: Request) => {
        seen.push(r);
        return new Response(JSON.stringify({ verified: true }), {
          status: 200,
        });
      },
    }
  );
  assert.ok(res);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { verified: true });
  // Rewritten to the canonical origin so the authichain-com Worker routes it
  // to its bound paid-verify handler, not to a microsite.
  assert.equal(seen[0].url, "https://authichain.com/api/v1/agent-verify");
  assert.equal(seen[0].headers.get("x-payment"), header);
  assert.deepEqual(await seen[0].json(), { sealId: "seal-1" });
});

test("sister health reports bound only when a VERIFY_APP binding is present", async () => {
  const binding = { fetch: async () => new Response("{}") };
  for (const { host } of BRANDS) {
    const without = await tryHandleSisterX402(
      req(host, "/api/x402/health"),
      {}
    );
    const withB = await tryHandleSisterX402(
      req(host, "/api/x402/health"),
      {},
      binding
    );
    const a = (await without!.json()) as {
      endpoint: string;
      aliases?: string[];
      paidVerify: { bound: boolean; detail: string };
    };
    const b = (await withB!.json()) as {
      endpoint: string;
      aliases?: string[];
      paidVerify: { bound: boolean; detail: string };
    };
    assert.equal(a.paidVerify.bound, false, host);
    assert.equal(b.paidVerify.bound, true, host);
    assert.equal(
      b.paidVerify.detail.includes("answered from the seal registry"),
      false,
      host
    );
    assert.match(
      b.paidVerify.detail,
      /forwarded to authichain\.com's registry/,
      host
    );
    for (const body of [a, b]) {
      assert.equal(body.endpoint, "/api/x402", host);
      assert.equal(
        (body.aliases ?? []).includes("/api/v1/agent-verify"),
        false,
        host
      );
      assert.equal(
        JSON.stringify(body).includes("/api/v1/agent-verify"),
        false,
        host
      );
    }
  }
});

test("canonicalVerifyBinding keeps method, headers and body", async () => {
  const seen: Request[] = [];
  const b = canonicalVerifyBinding({
    fetch: async (r: Request) => {
      seen.push(r);
      return new Response("ok");
    },
  });
  await b.fetch(
    new Request("http://govchain.us/api/v1/agent-verify?x=1", {
      method: "POST",
      headers: { "x-payment": "p" },
      body: '{"sealId":"s"}',
    })
  );
  assert.equal(seen[0].url, "https://authichain.com/api/v1/agent-verify?x=1");
  assert.equal(seen[0].method, "POST");
  assert.equal(seen[0].headers.get("x-payment"), "p");
  assert.equal(await seen[0].text(), '{"sealId":"s"}');
});

test("each sister serves a branded A2A agent card with the free DPP skill", async () => {
  for (const { host } of BRANDS) {
    for (const path of [
      "/.well-known/agent-card.json",
      "/.well-known/agent.json",
    ]) {
      const res = await tryHandleSisterX402(
        req(host, path),
        {},
        { fetch: async () => new Response("{}") }
      );
      assert.ok(res, `${host}${path}`);
      assert.equal(res.status, 200, `${host}${path}`);
      const card = (await res.json()) as {
        name: string;
        url: string;
        provider: { url: string };
        skills: Array<{ id: string }>;
        additionalInterfaces: Array<{ url: string }>;
      };
      assert.match(card.name, /by AuthiChain$/, host);
      assert.equal(card.provider.url, `https://${host}`, host);
      assert.equal(card.url, "https://authichain.com/api/a2a", host);
      assert.equal(
        card.additionalInterfaces[0].url,
        `https://${host}/mcp`,
        host
      );
      const ids = card.skills.map(s => s.id);
      assert.ok(ids.includes("dpp-readiness-check"), host);
      assert.ok(ids.includes("paid-evidence-check"), host);
      assert.doesNotMatch(
        JSON.stringify(card).toLowerCase(),
        /erc8004|@/,
        host
      );
    }
  }
});
