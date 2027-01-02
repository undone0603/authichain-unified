import { afterEach, describe, expect, it } from "vitest";
import { tryHandleAppHost, tryHandleX402 } from "./x402-routes";

// CFA-363: paid paths need a replay store; an in-memory stub for these tests.
function kvStub() {
  const m = new Map<string, string>();
  return {
    get: async (k: string) => m.get(k) ?? null,
    put: async (k: string, v: string) => void m.set(k, v),
    delete: async (k: string) => void m.delete(k),
  };
}

const PAYER = "0x1234567890abcdef1234567890abcdef12345678";

function req(path: string, init?: RequestInit): Request {
  return new Request(`https://authichain.govchain.us${path}`, init);
}

function proofHeader(p: Record<string, unknown>) {
  return Buffer.from(
    JSON.stringify({
      validBefore: String(Math.floor(Date.now() / 1000) + 600),
      ...p,
    })
  ).toString("base64");
}

afterEach(() => {
  delete process.env.X402_FACILITATOR_URL;
  delete process.env.X402_PAY_TO;
  delete process.env.X402_NETWORK;
});

describe("tryHandleX402", () => {
  it("returns null for other API paths so APP_WORKER still owns them", async () => {
    expect(
      await tryHandleX402(req("https://authichain.com/checkout/dpp_readiness"))
    ).toBeNull();
    expect(await tryHandleX402(req("/api/stripe/webhook"))).toBeNull();
    expect(await tryHandleX402(req("/dashboard"))).toBeNull();
  });

  it("GET /api/x402/health is 200 not_configured without a facilitator", async () => {
    const res = await tryHandleX402(req("/api/x402/health"));
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    expect(res!.headers.get("cache-control")).toMatch(/no-store/);
    const body = (await res!.json()) as {
      status: string;
      ready: boolean;
      mode: string;
      facilitator: { configured: boolean };
    };
    expect(body.status).toBe("not_configured");
    expect(body.ready).toBe(false);
    expect(body.mode).toBe("not_configured");
    expect(body.facilitator.configured).toBe(false);
  });

  it("GET /api/x402/catalog lists paid endpoints from the same health config", async () => {
    const res = await tryHandleX402(req("/api/x402/catalog"), {
      X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
      X402_PRICE_USD: "0.05",
    });
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as {
      protocol: string;
      payTo: string;
      pricePerCall: { usd: number };
      endpoints: Array<{
        path: string;
        method: string;
        paid: boolean;
        priceUsd: number | null;
      }>;
      humanCheckout: {
        farmUsd?: number;
        farmPaymentLink?: string;
        starterPaymentLink?: string;
      };
    };
    expect(body.protocol).toBe("x402");
    expect(body.payTo).toBe("0xabc0000000000000000000000000000000000001");
    expect(body.pricePerCall.usd).toBe(0.05);
    expect(body.endpoints.some(e => e.paid && e.path === "/api/x402")).toBe(
      true
    );
    expect(
      body.endpoints.some(
        e => e.path === "/api/x402" && e.method === "GET" && e.paid
      )
    ).toBe(true);
    expect(
      body.endpoints.some(
        e => e.path === "/api/x402/health" && e.method === "GET" && e.paid
      )
    ).toBe(false);
    expect(body.humanCheckout.farmUsd).toBeUndefined();
    expect(body.humanCheckout).not.toHaveProperty("farmUsd");
    expect(JSON.stringify(body.humanCheckout)).not.toContain("farmUsd");
    expect(JSON.stringify(body.humanCheckout)).not.toContain(
      "strainchain_farm"
    );
    expect(body.humanCheckout.farmPaymentLink).toBeUndefined();
    expect(body.humanCheckout.starterPaymentLink).toBe(
      "https://authichain.com/checkout/starter"
    );
  });

  it("GET /api/x402/listing copies payTo from health for PayAPI", async () => {
    const res = await tryHandleX402(req("/api/x402/listing"), {
      X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
      X402_PRICE_USD: "0.05",
    });
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as {
      name: string;
      category: string;
      paidRoute: string;
      wallet: string;
      priceUsd: number;
      endpoints: number;
      tools: number;
      payapi: { form: { wallet: string; paidRoute: string } };
    };
    expect(body.name).toBe("AuthiChain Agent Verify");
    expect(body.category).toBe("Verification");
    expect(body.paidRoute).toBe("https://authichain.com/api/v1/agent-verify");
    expect(body.wallet).toBe("0xabc0000000000000000000000000000000000001");
    expect(body.payapi.form.wallet).toBe(body.wallet);
    expect(body.priceUsd).toBe(0.05);
    expect(body.endpoints).toBe(2);
    expect(body.tools).toBe(3);
    expect(JSON.stringify(body)).not.toContain(
      "0x5db511706FB6317cd23A7655F67450c5AC6e6AA2"
    );
  });

  it("GET /api/x402/growth lists directories and sister aliases", async () => {
    const res = await tryHandleX402(req("/api/x402/growth"), {
      X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
    });
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as {
      listing: string;
      directories: Array<{ id: string }>;
      sisters: Array<{ origin: string }>;
      pack: { wallet: string };
    };
    expect(body.listing).toBe("/api/x402/listing");
    expect(body.directories.some(d => d.id === "payapi")).toBe(true);
    expect(body.sisters.map(s => s.origin)).toEqual(
      expect.arrayContaining([
        "https://authichain.com",
        "https://qron.space",
        "https://strainchain.io",
        "https://govchain.us",
      ])
    );
    expect(body.pack.wallet).toBe("0xabc0000000000000000000000000000000000001");
  });

  it("GET /.well-known/x402.json is the catalog", async () => {
    const res = await tryHandleX402(req("/.well-known/x402.json"));
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as { catalog: string };
    expect(body.catalog).toBe("/api/x402/catalog");
  });

  it("GET /.well-known/x402 serves the same v2 catalog as /.well-known/x402.json", async () => {
    const jsonRes = await tryHandleX402(req("/.well-known/x402.json"));
    const bareRes = await tryHandleX402(req("/.well-known/x402"));
    expect(jsonRes!.status).toBe(200);
    expect(bareRes!.status).toBe(200);
    const jsonBody = (await jsonRes!.json()) as {
      catalog: string;
      x402Version: number;
      protocol: string;
    };
    const bareBody = (await bareRes!.json()) as {
      catalog: string;
      x402Version: number;
      protocol: string;
    };
    expect(jsonBody.catalog).toBe("/api/x402/catalog");
    const { timestamp: jsonTs, ...jsonRest } = jsonBody as typeof jsonBody & {
      timestamp?: string;
    };
    const { timestamp: bareTs, ...bareRest } = bareBody as typeof bareBody & {
      timestamp?: string;
    };
    expect(bareRest).toEqual(jsonRest);
    expect(typeof jsonTs).toBe("string");
    expect(typeof bareTs).toBe("string");
    expect(bareBody.x402Version).toBe(2);
    expect(bareBody.protocol).toBe("x402");
    expect(bareBody).not.toHaveProperty("version");
  });

  it("GET /.well-known/x402 preserves the v2 catalog and links the signal only through instructions", async () => {
    const res = await tryHandleX402(req("/.well-known/x402"));
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as {
      catalog: string;
      x402Version: number;
      protocol: string;
      instructions?: string;
    };
    expect(body.catalog).toBe("/api/x402/catalog");
    expect(body.x402Version).toBe(2);
    expect(body.protocol).toBe("x402");
    expect(body.instructions).toContain("https://signal.authichain.com");
    expect(body.instructions).toContain(
      "https://signal.authichain.com/.well-known/x402"
    );
    expect(body.instructions).toContain(
      "Paper signal, not financial advice; no order is placed."
    );
    expect(body.instructions).not.toMatch(/\$|USDC|0\.\d\d/);
  });

  it("GET /.well-known/agent-card.json is a 200 A2A card with x402 payment metadata", async () => {
    const env = {
      X402_PAY_TO: "0x5db511706FB6317cd23A7655F67450c5AC6e6AA2",
      X402_PRICE_USD: "0.05",
    };
    for (const path of [
      "/.well-known/agent-card.json",
      "/.well-known/agent.json",
    ]) {
      const res = await tryHandleX402(req(path), env);
      expect(res, path).not.toBeNull();
      expect(res!.status, path).toBe(200);
      const body = (await res!.json()) as {
        name: string;
        agentWallet: string;
        description: string;
        skills: Array<{ id: string; tags?: string[] }>;
        x402: { payTo: string; amount: string; scheme: string };
      };
      expect(body.name).toBe("AuthiChain");
      expect(body.agentWallet).toBe(
        "0xC0D26735fd9e868eacc60400ef3171Fa4161177f"
      );
      expect(body.description).toContain(
        "A valid signature is not real-world truth"
      );
      expect(body.description).toContain(
        "The public demo seal is still a placeholder, so a call that uses it isn't a registered-seal result."
      );
      expect(body.skills.some(s => s.id === "paid-evidence-check")).toBe(true);
      expect(body.skills.some(s => s.id === "dpp-readiness-check")).toBe(true);
      expect(JSON.stringify(body)).not.toContain("is law from");
      expect(JSON.stringify(body)).toContain(
        "battery passport required from 18 February 2027"
      );
      expect(body.x402.scheme).toBe("exact");
      // The agent identity wallet does not replace the independently configured
      // x402 payTo.
      expect(body.x402.payTo).toBe(env.X402_PAY_TO);
      expect(body.agentWallet).not.toBe(body.x402.payTo);
      expect(body.x402.amount).toBe("50000");
      const raw = JSON.stringify(body).toLowerCase();
      expect(raw).not.toContain("authenticityscore");
      expect(raw).not.toContain("erc8004");
      const card = body as unknown as {
        url: string;
        supportedInterfaces: Array<{ protocolBinding: string; url: string }>;
      };
      expect(card.url).toBe("https://authichain.com/api/a2a");
      expect(card.supportedInterfaces[0]).toMatchObject({
        protocolBinding: "JSONRPC",
        protocolVersion: "1.0",
        url: "https://authichain.com/api/a2a",
      });
    }
  });

  it("agent card lists every paid skill with its live price and free dry_run", async () => {
    const res = await tryHandleX402(req("/.well-known/agent-card.json"), {
      X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
      X402_PRICE_USD: "0.05",
    });
    const card = (await res!.json()) as {
      skills: Array<{ id: string }>;
      capabilities: {
        extensions: Array<{ uri: string; params?: Record<string, any> }>;
      };
      x402: { amount: string; resources: string[] };
    };
    const ids = card.skills.map(s => s.id);
    for (const id of [
      "drift-witness",
      "paid-evidence-check",
      "case-manifest",
      "record-retention",
      "payment-receipt",
    ]) {
      expect(ids).toContain(id);
    }
    const ext = card.capabilities.extensions.find(e =>
      e.uri.includes("a2a-x402")
    );
    expect(ext?.params?.payTo).toBe("0xabc0000000000000000000000000000000000001");
    const byUrl = Object.fromEntries(
      (ext!.params!.resources as Array<{ url: string; amount: string; dryRun: string }>).map(
        r => [r.url, r]
      )
    );
    expect(byUrl["https://authichain.com/api/x402"].amount).toBe("50000");
    expect(byUrl["https://authichain.com/api/v1/agent-verify"].amount).toBe("50000");
    expect(byUrl["https://authichain.com/api/v1/case-manifest"].amount).toBe("500000");
    expect(byUrl["https://authichain.com/api/x402/receipt"].amount).toBe("10000");
    expect(byUrl["https://authichain.com/api/retain?plan=1y"].amount).toBe("10000");
    expect(byUrl["https://authichain.com/api/retain?plan=8y"].amount).toBe("47000");
    for (const r of Object.values(byUrl)) expect(r.dryRun).toContain("dry_run=true");
    expect(card.x402.amount).toBe("50000");
    expect(card.x402.resources).toEqual(
      expect.arrayContaining(Object.keys(byUrl))
    );
    // The original registry extension stays as it was.
    expect(
      card.capabilities.extensions.some(e => e.uri.includes("a2a-registry.org"))
    ).toBe(true);
  });

  it("POST /api/a2a/_cogdepot/liveness echoes a 32-hex nonce and ignores the probe token", async () => {
    const nonce = "0123456789abcdef0123456789abcdef";
    const probe = "v4.public.not-a-credential";
    const res = await tryHandleX402(
      req("/api/a2a/_cogdepot/liveness", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${probe}`,
        },
        body: JSON.stringify({ nonce }),
      })
    );
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    expect(res!.headers.get("content-type")).toMatch(/application\/json/);
    expect(res!.headers.get("cache-control")).toMatch(/no-store/);
    const text = await res!.text();
    expect(text).toBe(JSON.stringify({ nonce }));
    expect(text).not.toContain(probe);
  });

  it("POST /api/a2a/_cogdepot/liveness rejects a bad nonce, a huge body, and GET", async () => {
    const bad = await tryHandleX402(
      req("/api/a2a/_cogdepot/liveness", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nonce: "short" }),
      })
    );
    expect(bad!.status).toBe(400);

    const huge = await tryHandleX402(
      req("/api/a2a/_cogdepot/liveness", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          nonce: "0123456789abcdef0123456789abcdef",
          pad: "x".repeat(5000),
        }),
      })
    );
    expect(huge!.status).toBe(413);

    const get = await tryHandleX402(req("/api/a2a/_cogdepot/liveness"));
    expect(get!.status).toBe(200);
    const finder = (await get!.json()) as {
      identifier: string;
      probe: { method: string; url: string };
    };
    expect(finder.identifier).toBe("urn:air:authichain.com:liveness:cogdepot");
    expect(finder.probe.method).toBe("POST");
    expect(finder.probe.url).toBe(
      "https://authichain.com/api/a2a/_cogdepot/liveness"
    );
  });

  it("POST /api/a2a SendMessage returns a completed task and does not settle", async () => {
    const res = await tryHandleX402(
      req("/api/a2a", {
        method: "POST",
        headers: { "content-type": "application/json", "A2A-Version": "1.0" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "SendMessage",
          params: { message: { parts: [{ text: "evidence" }] } },
        }),
      })
    );
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as {
      result: {
        task: {
          status: { state: string };
          artifacts: Array<{ parts: Array<{ text: string }> }>;
        };
      };
    };
    expect(body.result.task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(body.result.task.artifacts[0].parts[0].text).toContain(
      "does not settle"
    );
    expect(JSON.stringify(body)).not.toContain("txHash");
  });

  it("POST /api/a2a message/send aliases v0.3 to SendMessage and does not settle", async () => {
    const res = await tryHandleX402(
      req("/api/a2a", {
        method: "POST",
        headers: { "content-type": "application/json", "A2A-Version": "0.3" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "v03-1",
          method: "message/send",
          params: {
            message: {
              role: "user",
              parts: [{ kind: "text", text: "evidence" }],
            },
          },
        }),
      })
    );
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as {
      result: {
        kind: string;
        status: { state: string };
        artifacts: Array<{ parts: Array<{ kind: string; text: string }> }>;
      };
    };
    expect(body.result.kind).toBe("task");
    expect(body.result.status.state).toBe("completed");
    expect(body.result.artifacts[0].parts[0].kind).toBe("text");
    expect(body.result.artifacts[0].parts[0].text).toContain("does not settle");
    expect(JSON.stringify(body)).not.toContain("txHash");
  });

  it("does not disclose anonymous task history across A2A requests", async () => {
    const post = (method: string, params: Record<string, unknown>) =>
      req("/api/a2a", {
        method: "POST",
        headers: { "content-type": "application/json", "A2A-Version": "1.0" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 10, method, params }),
      });
    const created = await tryHandleX402(
      post("SendMessage", {
        message: { parts: [{ text: "private-peer-evidence-never-echo" }] },
      })
    );
    expect(created?.status).toBe(200);
    const sent = (await created!.json()) as {
      result: { task: { id: string } };
    };
    const taskId = sent.result.task.id;

    const listed = await tryHandleX402(post("ListTasks", {}));
    const listing = (await listed!.json()) as {
      result: { tasks: unknown[]; totalSize: number };
    };
    expect(listing.result.tasks).toEqual([]);
    expect(listing.result.totalSize).toBe(0);
    expect(JSON.stringify(listing)).not.toContain(
      "private-peer-evidence-never-echo"
    );

    const lookedUp = await tryHandleX402(post("GetTask", { id: taskId }));
    const lookup = (await lookedUp!.json()) as { error: { code: number } };
    expect(lookup.error.code).toBe(-32001);
  });

  it("retains only same-request batch task visibility", async () => {
    const res = await tryHandleX402(
      req("/api/a2a", {
        method: "POST",
        headers: { "content-type": "application/json", "A2A-Version": "1.0" },
        body: JSON.stringify([
          {
            jsonrpc: "2.0",
            id: 1,
            method: "SendMessage",
            params: { message: { parts: [{ text: "only-this-batch" }] } },
          },
          { jsonrpc: "2.0", id: 2, method: "ListTasks", params: {} },
        ]),
      })
    );
    const replies = (await res!.json()) as Array<{
      result: { task?: { id: string }; tasks?: Array<{ history: unknown[] }> };
    }>;
    expect(replies[0].result.task?.id).toBeTruthy();
    expect(replies[1].result.tasks?.length).toBe(1);
  });

  it("rejects oversized anonymous A2A messages before task creation", async () => {
    const request = req("/api/a2a", {
      method: "POST",
      headers: { "content-type": "application/json", "A2A-Version": "1.0" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "SendMessage",
        params: { message: { parts: [{ text: "x".repeat(70_000) }] } },
      }),
    });
    const result = await tryHandleX402(request);
    expect(result?.status).toBe(413);
    expect(result!.headers.get("content-type")).toBe(
      "application/problem+json"
    );
    expect(await result!.json()).toMatchObject({
      status: 413,
      error: "a2a_request_too_large",
    });
  });

  it("enforces byte limits even without Content-Length", async () => {
    const request = req("/api/a2a", {
      method: "POST",
      headers: { "content-type": "application/json", "A2A-Version": "1.0" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "SendMessage",
        params: { message: { parts: [{ text: "🔥".repeat(20_000) }] } },
      }),
    });
    request.headers.delete("content-length");
    const result = await tryHandleX402(request);
    expect(result?.status).toBe(413);
    expect(result!.headers.get("content-type")).toBe(
      "application/problem+json"
    );
    expect(await result!.json()).toMatchObject({
      status: 413,
      error: "a2a_request_too_large",
    });
  });

  it("GET /.well-known/lumi-monitor.txt is the Watch-trial domain proof", async () => {
    const res = await tryHandleX402(req("/.well-known/lumi-monitor.txt"));
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    expect(res!.headers.get("content-type")).toMatch(/text\/plain/);
    const text = await res!.text();
    expect(text).toContain("lumi-monitor-verify=");
    expect(text).not.toMatch(/authenticityscore/i);
  });

  it("unpaid POST with the all-zero discovery example is 402", async () => {
    const res = await tryHandleX402(
      req("/api/v1/agent-verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sealId: "00000000-0000-4000-8000-000000000000",
        }),
      }),
      {
        X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
        X402_PRICE_USD: "0.05",
      }
    );
    expect(res).not.toBeNull();
    expect(res!.status).toBe(402);
    expect(res!.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
  });

  it("unpaid POST with quote-crawler JSON and no sealId is 402", async () => {
    const res = await tryHandleX402(
      req("/api/v1/agent-verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: "https://authichain.com/api/v1/agent-verify",
        }),
      }),
      {
        X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
        X402_PRICE_USD: "0.05",
      }
    );
    expect(res).not.toBeNull();
    expect(res!.status).toBe(402);
    expect(res!.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
  });

  it("GET /openapi.json declares x-payment-info for POST /api/x402", async () => {
    const res = await tryHandleX402(req("/openapi.json"), {
      X402_PRICE_USD: "0.05",
    });
    expect(res!.status).toBe(200);
    const spec = (await res!.json()) as {
      openapi: string;
      paths: {
        "/api/x402": {
          get?: {
            "x-payment-info": {
              protocols: string[];
            };
          };
          post: {
            "x-payment-info": {
              protocols: string[];
              price: { amount: string };
            };
          };
        };
      };
    };
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.paths["/api/x402"].post["x-payment-info"].protocols).toEqual([
      "x402",
    ]);
    expect(spec.paths["/api/x402"].post["x-payment-info"].price.amount).toBe(
      "0.05"
    );
    expect(spec.paths["/api/x402"].get?.["x-payment-info"]?.protocols).toEqual([
      "x402",
    ]);
    const signalSpec = spec as unknown as {
      paths: Record<
        string,
        {
          servers?: Array<{ url: string }>;
          get?: { "x-payment-info"?: { protocols: string[] } };
        }
      >;
    };
    for (const path of ["/api/x402/signal", "/api/x402/pass"]) {
      expect(signalSpec.paths[path].servers?.[0].url).toBe(
        "https://signal.authichain.com"
      );
      expect(signalSpec.paths[path].get?.["x-payment-info"]?.protocols).toEqual(
        ["x402"]
      );
    }
    const raw = JSON.stringify(spec);
    expect(raw).toContain("/qron/r/{object_id}");
    expect(raw).toContain("This host verifies the signature");
    expect(raw).toContain("Not an x402 payment endpoint");
    expect(raw).not.toContain("does not verify the signature");
    expect(raw).not.toContain("/api/checkout");
  });

  it("GET /.well-known/plans.json publishes listed plans and price discovery", async () => {
    const res = await tryHandleX402(req("/.well-known/plans.json"));
    expect(res?.status).toBe(200);
    const body = (await res!.json()) as {
      schema: string;
      plans: Array<{
        id: string;
        price: { amount: number; currency: string; billing: string };
        checkoutUrl: string | null;
      }>;
      introductoryOffers: Array<{
        service_id: string;
        price_usd: number;
        human_action_required: boolean;
        payment_authorized: boolean;
        settled: boolean;
        restriction: { type: string; maximum: number };
      }>;
      apiServices: Array<{ endpoint: string; payment: { protocol: string } }>;
    };
    expect(body.schema).toBe("https://authichain.com/schemas/plans/v1");
    expect(body.plans.some(plan => plan.id === "dpp_readiness")).toBe(true);
    expect(body.plans.find(plan => plan.id === "free")).toMatchObject({
      price: { amount: 0, currency: "USD", billing: "free" },
      checkoutUrl: null,
    });
    expect(body.plans.find(plan => plan.id === "starter")).toMatchObject({
      price: { amount: 29, currency: "USD", billing: "one_time" },
    });
    expect(body.introductoryOffers[0]).toMatchObject({
      service_id: "dpp.workspace.first_engagement",
      price_usd: 2.99,
      human_action_required: true,
      payment_authorized: false,
      settled: false,
      restriction: { type: "completed_sessions", maximum: 1 },
    });
    expect(
      body.apiServices.some(
        service =>
          service.endpoint === "https://signal.authichain.com/api/x402/pass"
      )
    ).toBe(true);
  });

  it("GET /.well-known/rate-limits.json distinguishes free-call and paid-spend limits", async () => {
    const res = await tryHandleX402(req("/.well-known/rate-limits.json"));
    expect(res?.status).toBe(200);
    const body = (await res!.json()) as {
      schema: string;
      policies: Array<{
        id: string;
        window?: string;
        configuredLimitPerClient?: number;
        effectiveLimitPerClient?: number;
        maximumSpend?: { amount: number };
      }>;
    };
    expect(body.schema).toBe("https://authichain.com/schemas/rate-limits/v1");
    const free = body.policies.find(
      policy => policy.id === "agent-verify-free-daily-allowance"
    );
    expect(free).toMatchObject({
      window: "utc_day",
      configuredLimitPerClient: 3,
      effectiveLimitPerClient: 0,
    });
    expect(
      body.policies.find(
        policy => policy.id === "x402-per-payer-daily-spend-cap"
      )?.maximumSpend?.amount
    ).toBeGreaterThan(0);
  });

  it("GET /.well-known/openapi-overlay.json publishes the Signal Overlay 1.0.0", async () => {
    const res = await tryHandleX402(req("/.well-known/openapi-overlay.json"));
    expect(res?.status).toBe(200);
    const body = (await res!.json()) as {
      overlay: string;
      extends: string;
      actions: Array<{ update: Record<string, unknown> }>;
    };
    expect(body.overlay).toBe("1.0.0");
    expect(body.extends).toBe("https://signal.authichain.com/openapi.json");
    expect(body.actions[0].update["/api/x402/signal"]).toBeTruthy();
    expect(body.actions[0].update["/api/x402/pass"]).toBeTruthy();
  });

  it("POST /api/x402/catalog is 405", async () => {
    const res = await tryHandleX402(
      req("/api/x402/catalog", { method: "POST" }),
      { X402_PAY_TO: "0xabc0000000000000000000000000000000000001" }
    );
    expect(res!.status).toBe(405);
  });

  it("GET /api/x402 is HTTP 402 when unpaid so GET-first crawlers see a paywall", async () => {
    const res = await tryHandleX402(req("/api/x402"), {
      X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
    });
    expect(res!.status).toBe(402);
    const body = (await res!.json()) as {
      x402Version: number;
      accepts: Array<{ payTo: string; amount?: string }>;
    };
    expect(body.x402Version).toBe(2);
    expect(body.accepts[0].payTo).toBe(
      "0xabc0000000000000000000000000000000000001"
    );
    expect(body.accepts[0].amount).toBe("50000");
    expect(res!.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
  });

  it("GET /api/v1/agent-verify is HTTP 402 when unpaid, not a 404", async () => {
    const res = await tryHandleX402(req("/api/v1/agent-verify"), {
      X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
    });
    expect(res!.status).toBe(402);
    const body = (await res!.json()) as { x402Version: number };
    expect(body.x402Version).toBe(2);
  });

  it("GET with a payment proof is not ignored (unbound registry refuses before settle)", async () => {
    const header = proofHeader({
      scheme: "exact",
      network: "base",
      payer: PAYER,
      amount: "50000",
    });
    const res = await tryHandleX402(
      req("/api/v1/agent-verify", {
        method: "GET",
        headers: { "x-payment": header },
      }),
      {
        X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
        X402_NETWORK: "base",
      }
    );
    expect(res!.status).toBe(503);
    const body = (await res!.json()) as { error: string; settled: boolean };
    expect(body.error).toBe("registry_not_bound");
    expect(body.settled).toBe(false);
  });

  it("GET /api/x402 without payTo is 503, not a free 200", async () => {
    const res = await tryHandleX402(req("/api/x402"));
    expect(res!.status).toBe(503);
    const body = (await res!.json()) as { error: string; health: string };
    expect(body.error).toBe("payments_not_configured");
    expect(body.health).toBe("/api/x402/health");
  });

  it("HEAD /api/x402/health is 204", async () => {
    const res = await tryHandleX402(
      req("/api/x402/health", { method: "HEAD" })
    );
    expect(res!.status).toBe(204);
  });

  it("HEAD /api/x402 is 402 unpaid quote with empty body", async () => {
    const res = await tryHandleX402(req("/api/x402", { method: "HEAD" }), {
      X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
    });
    expect(res!.status).toBe(402);
    expect(await res!.text()).toBe("");
    expect(res!.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
  });

  it("HEAD /api/v1/agent-verify is 402 unpaid quote with empty body", async () => {
    const res = await tryHandleX402(
      req("/api/v1/agent-verify", { method: "HEAD" }),
      { X402_PAY_TO: "0xabc0000000000000000000000000000000000001" }
    );
    expect(res!.status).toBe(402);
    expect(await res!.text()).toBe("");
    expect(res!.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
  });

  it("POST /api/x402 is 503 payments_not_configured when payTo is missing", async () => {
    const res = await tryHandleX402(req("/api/x402", { method: "POST" }));
    expect(res!.status).toBe(503);
    // RFC 9457: `status` is the HTTP status; the route's own word is `state`.
    expect(res!.headers.get("content-type")).toBe("application/problem+json");
    const body = (await res!.json()) as {
      status: number;
      state: string;
      error: string;
    };
    expect(body.status).toBe(503);
    expect(body.state).toBe("not_configured");
    expect(body.error).toBe("payments_not_configured");
  });

  it("POST /api/v1/agent-verify returns HTTP 402 when unpaid", async () => {
    const res = await tryHandleX402(
      req("/api/v1/agent-verify", { method: "POST" }),
      { X402_PAY_TO: "0xabc0000000000000000000000000000000000001" }
    );
    expect(res!.status).toBe(402);
    const body = (await res!.json()) as {
      x402Version: number;
      resource?: { url?: string };
      accepts: Array<{
        payTo: string;
        amount?: string;
        maxAmountRequired?: string;
        network?: string;
        outputSchema?: { input?: { type?: string; method?: string } };
      }>;
      extensions?: { bazaar?: { info?: { input?: { method?: string } } } };
    };
    expect(body.x402Version).toBe(2);
    expect(body.resource?.url).toContain("/api/v1/agent-verify");
    expect(body.accepts[0].amount).toBe("50000");
    expect(body.accepts[0].maxAmountRequired).toBeUndefined();
    expect(body.accepts[0].network).toBe("eip155:8453");
    expect(body.accepts[0].payTo).toBe(
      "0xabc0000000000000000000000000000000000001"
    );
    expect(body.accepts[0].outputSchema?.input?.type).toBe("http");
    expect(body.accepts[0].outputSchema?.input?.method).toBe("POST");
    expect(
      (
        body.accepts[0].outputSchema as {
          output?: { example?: unknown; verified?: boolean };
        }
      )?.output?.example
    ).toBeUndefined();
    expect(
      (
        body.accepts[0].outputSchema as {
          output?: { verified?: boolean };
        }
      )?.output?.verified
    ).toBe(false);
    expect(JSON.stringify(body.accepts[0].outputSchema)).not.toMatch(
      /authenticityScore/i
    );
    expect(body.extensions?.bazaar?.info?.input?.method).toBe("POST");
    expect(
      (body.accepts[0] as { extra?: { facilitator?: string } }).extra
        ?.facilitator
    ).toBe("https://facilitator.payai.network");
    const required = res!.headers.get("PAYMENT-REQUIRED");
    expect(required).toBeTruthy();
    const v2 = JSON.parse(
      Buffer.from(required!, "base64").toString("utf8")
    ) as {
      x402Version: number;
      accepts: Array<{
        amount?: string;
        network?: string;
        resource?: string;
        outputSchema?: unknown;
        extra?: { facilitator?: string; name?: string; version?: string };
      }>;
      extensions?: { bazaar?: unknown };
    };
    expect(v2.x402Version).toBe(2);
    expect(v2.accepts[0].amount).toBe("50000");
    expect(v2.accepts[0].network).toBe("eip155:8453");
    // Compact header: outputSchema stays in the JSON body only; a bounded
    // bazaar (largest variant under the header budget) rides in the header
    // so x402 v2 SDK buyers that read only the header see the input shape.
    expect(v2.accepts[0].outputSchema).toBeUndefined();
    expect(
      (v2.extensions?.bazaar as { info?: { input?: unknown } } | undefined)
        ?.info?.input
    ).toBeTruthy();
    expect(v2.accepts[0].extra).toEqual({
      name: "USD Coin",
      version: "2",
      facilitator: "https://facilitator.payai.network",
    });
    expect(v2.accepts[0].resource).toBeUndefined();
    expect(required!.length).toBeLessThan(8 * 1024);
    expect(body.x402Version).toBe(v2.x402Version);
    expect(body.accepts[0].amount).toBe(v2.accepts[0].amount);
  });

  it("refuses a payment proof with 503 before settlement (no registry bound)", async () => {
    const header = proofHeader({
      scheme: "exact",
      network: "base",
      payer: PAYER,
      amount: "50000",
    });
    const res = await tryHandleX402(
      req("/api/x402", {
        method: "POST",
        headers: { "x-payment": header, "content-type": "application/json" },
        body: JSON.stringify({ sealId: "seal-1" }),
      }),
      {
        X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
        X402_NETWORK: "base",
      }
    );
    expect(res!.status).toBe(503);
    const body = (await res!.json()) as { error: string; settled: boolean };
    expect(body.error).toBe("registry_not_bound");
    expect(body.settled).toBe(false);
  });

  it("refuses a v2 PAYMENT-SIGNATURE proof the same as X-PAYMENT", async () => {
    const header = proofHeader({
      x402Version: 2,
      accepted: { scheme: "exact", network: "eip155:8453", amount: "50000" },
      payload: {
        signature: "0xabc",
        authorization: { from: PAYER, to: "0xdef", value: "50000" },
      },
    });
    const res = await tryHandleX402(
      req("/api/x402", {
        method: "POST",
        headers: {
          "PAYMENT-SIGNATURE": header,
          "content-type": "application/json",
        },
        body: JSON.stringify({ sealId: "demo" }),
      }),
      {
        X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
        X402_NETWORK: "base",
      }
    );
    expect(res!.status).toBe(503);
    const body = (await res!.json()) as { error: string; settled: boolean };
    expect(body.error).toBe("registry_not_bound");
    expect(body.settled).toBe(false);
  });
});

describe("tryHandleAppHost", () => {
  it("302s app.authichain.com/ to /dashboard", () => {
    const res = tryHandleAppHost(
      new Request("https://app.authichain.com/", {
        headers: { host: "app.authichain.com" },
      })
    );
    expect(res).not.toBeNull();
    expect(res!.status).toBe(302);
    expect(res!.headers.get("location")).toBe("/dashboard");
  });

  it("does not steal /dashboard on the app host", () => {
    expect(
      tryHandleAppHost(
        new Request("https://app.authichain.com/dashboard", {
          headers: { host: "app.authichain.com" },
        })
      )
    ).toBeNull();
  });

  it("ignores the apex root", () => {
    expect(
      tryHandleAppHost(new Request("https://authichain.govchain.us/"))
    ).toBeNull();
  });
});

describe("POST /api/x402 with the VERIFY_APP binding", () => {
  it("forwards the paid call to the Next registry route and returns its answer", async () => {
    const header = proofHeader({
      scheme: "exact",
      network: "base",
      payer: PAYER,
      amount: "50000",
    });
    const seen: Request[] = [];
    const verifyApp = {
      fetch: async (r: Request) => {
        seen.push(r);
        return new Response(JSON.stringify({ verified: true }), {
          status: 200,
          headers: { "PAYMENT-RESPONSE": "settled" },
        });
      },
    };
    const res = await tryHandleX402(
      req("/api/x402?x=1", {
        method: "POST",
        headers: { "x-payment": header, "content-type": "application/json" },
        body: JSON.stringify({ sealId: "seal-1" }),
      }),
      {
        X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
        X402_REPLAY_KV: kvStub(),
      },
      verifyApp
    );
    expect(res!.status).toBe(200);
    expect(res!.headers.get("PAYMENT-RESPONSE")).toBe("settled");
    expect(await res!.json()).toEqual({ verified: true });
    expect(seen).toHaveLength(1);
    expect(new URL(seen[0].url).pathname).toBe("/api/v1/agent-verify");
    expect(new URL(seen[0].url).search).toBe("");
    expect(seen[0].method).toBe("POST");
    expect(seen[0].headers.get("x-payment")).toBe(header);
    expect(await seen[0].json()).toEqual({ sealId: "seal-1" });
  });

  it("still answers an unpaid call with the 402 challenge, without forwarding", async () => {
    let calls = 0;
    const res = await tryHandleX402(
      req("/api/v1/agent-verify", { method: "POST" }),
      { X402_PAY_TO: "0xabc0000000000000000000000000000000000001" },
      {
        fetch: async () => {
          calls++;
          return new Response(null, { status: 500 });
        },
      }
    );
    expect(res!.status).toBe(402);
    expect(calls).toBe(0);
  });
});

describe("POST /api/x402 with supabase credentials", () => {
  const registryEnv = {
    X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
    X402_NETWORK: "base",
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_ANON_KEY: "anon-test",
  };

  it("rejects a structurally invalid proof before fetch or VERIFY_APP", async () => {
    const original = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response("[]");
    }) as typeof fetch;
    let forwarded = 0;
    try {
      const header = proofHeader({
        scheme: "exact",
        network: "not-a-network",
        payer: "not-an-address",
        amount: "1",
      });
      const res = await tryHandleX402(
        req("/api/x402", {
          method: "POST",
          headers: { "x-payment": header, "content-type": "application/json" },
          body: JSON.stringify({ sealId: "probe" }),
        }),
        registryEnv,
        {
          fetch: async () => {
            forwarded += 1;
            return new Response("no");
          },
        }
      );
      expect(res!.status).toBe(402);
      const body = (await res!.json()) as { error?: string };
      expect(body.error).not.toBe("registry_not_bound");
      expect(calls).toEqual([]);
      expect(forwarded).toBe(0);
    } finally {
      globalThis.fetch = original;
    }
  });
});
