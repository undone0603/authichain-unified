// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { tryHandleX402, type X402Options } from "./x402-routes";
import {
  checkTargetUrl,
  d1WitnessStore,
  DRIFT_WITNESS_DESCRIPTION,
  fetchForWitness,
  isBlockedHost,
  memoryWitnessStore,
  parseWitnessRequest,
  WITNESS_MAX_BYTES,
  WITNESS_UNKNOWNS,
  type WitnessD1,
} from "./drift-witness";
import { rfc7638Thumbprint } from "./x402-receipt";

// ------------------------------------------------------------- fixtures

const PAY_TO = "0xabc0000000000000000000000000000000000001";
const PAYER = "0x1234567890abcdef1234567890abcdef12345678";
const SEAL = "11111111-1111-4111-8111-111111111111";
const PUBLIC_IP = "93.184.215.14";

function kvStub() {
  const m = new Map<string, string>();
  return {
    m,
    get: async (k: string) => m.get(k) ?? null,
    put: async (k: string, v: string) => void m.set(k, v),
    delete: async (k: string) => void m.delete(k),
  };
}

let nonce = 0;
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

function post(
  body: unknown,
  opts: { paid?: boolean; path?: string; query?: string } = {}
): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (opts.paid) headers["x-payment"] = proof();
  return new Request(
    `https://authichain.com${opts.path ?? "/api/v1/agent-verify"}${opts.query ?? ""}`,
    { method: "POST", headers, body: JSON.stringify(body) }
  );
}

/** Supabase spend ledger + seal registry stub (service role). */
function supabase(seal: Record<string, unknown> | null = null) {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`);
    if (url.includes("automation_logs") && init?.method === "POST") {
      return new Response(null, { status: 201 });
    }
    if (url.includes("automation_logs")) return new Response("[]");
    if (url.includes("auth_seals")) {
      return new Response(JSON.stringify(seal ? [seal] : []));
    }
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** A target site whose body the test can change between calls. */
function site(initial: string) {
  const state = {
    body: initial,
    hits: [] as string[],
    redirects: {} as Record<string, string>,
  };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    state.hits.push(url);
    const to = state.redirects[url];
    if (to) {
      return new Response(null, { status: 302, headers: { Location: to } });
    }
    return new Response(state.body, {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
  }) as typeof fetch;
  return { state, fetchImpl };
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

let signingEnv: Record<string, string>;
let publicJwks: { keys: Array<Record<string, string>> };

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
  publicJwks = {
    keys: [
      // A decoy key with another kid: verification must pick by kid.
      {
        kty: "OKP",
        crv: "Ed25519",
        x: "T36jnq2kRJRxGBhtyGG3PSboG_Vb6f-l8TixLr95vG0",
        kid: "T3AL7c4wZVoXk1IXvpaaHGUmoZHZ3k1mTommJu9wToQ",
        use: "sig",
        alg: "EdDSA",
      },
      { kty: "OKP", crv: "Ed25519", x: priv.x!, kid, use: "sig", alg: "EdDSA" },
    ],
  };
});

afterEach(() => {
  delete process.env.X402_FACILITATOR_URL;
  delete process.env.X402_PAY_TO;
  delete process.env.X402_NETWORK;
});

function b64urlDecode(s: string): Uint8Array {
  const b = Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return new Uint8Array(b);
}

/** RFC 7515 compact JWS check against a JWKS, choosing the key by kid. */
async function verifyAgainstJwks(
  jws: string,
  jwks: { keys: Array<Record<string, string>> }
): Promise<{ ok: boolean; payload: Record<string, unknown> }> {
  const [h, p, s] = jws.split(".");
  const header = JSON.parse(Buffer.from(b64urlDecode(h)).toString("utf8"));
  expect(header.alg).toBe("EdDSA");
  const jwk = jwks.keys.find(k => k.kid === header.kid);
  if (!jwk) return { ok: false, payload: {} };
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, crv: jwk.crv, x: jwk.x },
    { name: "Ed25519" },
    false,
    ["verify"]
  );
  const ok = await crypto.subtle.verify(
    { name: "Ed25519" },
    key,
    b64urlDecode(s),
    new TextEncoder().encode(`${h}.${p}`)
  );
  return {
    ok,
    payload: JSON.parse(Buffer.from(b64urlDecode(p)).toString("utf8")),
  };
}

function harness(
  target: ReturnType<typeof site>,
  extra: Partial<X402Options> = {}
) {
  const sb = supabase();
  const store = memoryWitnessStore();
  const replay = kvStub();
  const opts: X402Options = {
    fetchImpl: sb.fetchImpl,
    replayStore: replay,
    idempotencyStore: replay,
    witness: {
      store,
      fetchImpl: target.fetchImpl,
      resolveHost: async () => [PUBLIC_IP],
    },
    ...extra,
  };
  const env = {
    X402_PAY_TO: PAY_TO,
    X402_NETWORK: "base",
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-test",
    ...signingEnv,
  };
  return { env, opts, store, sb, replay };
}

type Observation = Record<string, unknown> & {
  sha256: string;
  observationCount: number;
  changedSinceLastObservation: boolean | null;
  previousSha256: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  receipt: { id: string; url: string; jws: string; kid: string } | null;
  settlement: Record<string, unknown>;
};

// ------------------------------------------------------------- SSRF

describe("Drift Witness SSRF guard", () => {
  it.each([
    ["http://example.com/", "url_not_https"],
    ["ftp://example.com/", "url_not_https"],
    ["https://example.com:8443/", "url_port_not_allowed"],
    ["https://example.com:80/", "url_port_not_allowed"],
    ["https://localhost/", "url_host_not_allowed"],
    ["https://api.localhost/", "url_host_not_allowed"],
    ["https://intranet/", "url_host_not_allowed"],
    ["https://printer.local/", "url_host_not_allowed"],
    ["https://metadata.google.internal/", "url_host_not_allowed"],
    ["https://127.0.0.1/", "url_host_not_allowed"],
    ["https://2130706433/", "url_host_not_allowed"],
    ["https://0x7f.1/", "url_host_not_allowed"],
    ["https://10.1.2.3/", "url_host_not_allowed"],
    ["https://172.16.0.1/", "url_host_not_allowed"],
    ["https://192.168.1.1/", "url_host_not_allowed"],
    ["https://169.254.169.254/latest/meta-data/", "url_host_not_allowed"],
    ["https://100.64.0.1/", "url_host_not_allowed"],
    ["https://0.0.0.0/", "url_host_not_allowed"],
    ["https://[::1]/", "url_host_not_allowed"],
    ["https://[::]/", "url_host_not_allowed"],
    ["https://[fe80::1]/", "url_host_not_allowed"],
    ["https://[fd00::1]/", "url_host_not_allowed"],
    ["https://[::ffff:127.0.0.1]/", "url_host_not_allowed"],
    ["https://[::ffff:a9fe:a9fe]/", "url_host_not_allowed"],
    ["https://[64:ff9b::a00:1]/", "url_host_not_allowed"],
    ["https://user:pass@example.com/", "url_host_not_allowed"],
    ["not a url", "url_invalid"],
  ])("refuses %s before payment (%s)", (url, code) => {
    const r = parseWitnessRequest({ url });
    expect(r.kind).toBe("invalid");
    if (r.kind === "invalid") {
      expect(r.refusal.body.error).toBe(code);
      expect(r.refusal.body.settled).toBe(false);
    }
  });

  it("accepts public https hosts and normalizes the subject key", () => {
    expect(isBlockedHost("example.com")).toBe(false);
    expect(isBlockedHost("8.8.8.8")).toBe(false);
    expect(isBlockedHost("[2606:4700:4700::1111]")).toBe(false);
    const r = parseWitnessRequest({
      url: "https://Example.COM:443/a?b=1#frag",
    });
    expect(r).toEqual({
      kind: "url",
      url: "https://example.com/a?b=1",
      label: null,
    });
  });

  it("refuses a hostname that resolves to a private address", async () => {
    const target = site("x");
    const r = await fetchForWitness("https://rebind.example/", {
      fetchImpl: target.fetchImpl,
      resolveHost: async () => ["10.0.0.5"],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal.body.error).toBe("url_host_not_allowed");
    expect(target.state.hits).toEqual([]);
  });

  it("re-checks every redirect hop and refuses one to a private host", async () => {
    const target = site("x");
    target.state.redirects["https://example.com/"] =
      "https://169.254.169.254/latest/meta-data/";
    const r = await fetchForWitness("https://example.com/", {
      fetchImpl: target.fetchImpl,
      resolveHost: async () => [PUBLIC_IP],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal.body.error).toBe("url_host_not_allowed");
    expect(target.state.hits).toEqual(["https://example.com/"]);
  });

  it("follows at most 3 redirects", async () => {
    const target = site("final");
    target.state.redirects = {
      "https://example.com/0": "/1",
      "https://example.com/1": "/2",
      "https://example.com/2": "/3",
    };
    const ok = await fetchForWitness("https://example.com/0", {
      fetchImpl: target.fetchImpl,
      resolveHost: async () => [PUBLIC_IP],
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.result.redirects).toBe(3);
      expect(ok.result.finalUrl).toBe("https://example.com/3");
      expect(ok.result.sha256).toBe(sha("final"));
    }
    target.state.redirects["https://example.com/3"] = "/4";
    const tooMany = await fetchForWitness("https://example.com/0", {
      fetchImpl: target.fetchImpl,
      resolveHost: async () => [PUBLIC_IP],
    });
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok)
      expect(tooMany.refusal.body.error).toBe("witness_too_many_redirects");
  });

  it("fails closed when DNS cannot be checked", async () => {
    const r = await fetchForWitness("https://example.com/", {
      fetchImpl: site("x").fetchImpl,
      resolveHost: async () => {
        throw new Error("doh down");
      },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.refusal.status).toBe(503);
      expect(r.refusal.body.error).toBe("witness_dns_unavailable");
    }
  });

  it("times out", async () => {
    const r = await fetchForWitness("https://example.com/", {
      timeoutMs: 20,
      resolveHost: async () => [PUBLIC_IP],
      fetchImpl: ((_: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "TimeoutError"))
          );
        })) as typeof fetch,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal.body.error).toBe("witness_fetch_timeout");
  });

  it("a paid call to a private URL is 400 and is never settled or charged", async () => {
    const target = site("x");
    const h = harness(target);
    const res = await tryHandleX402(
      post({ url: "https://127.0.0.1/admin" }, { paid: true }),
      h.env,
      undefined,
      h.opts
    );
    expect(res!.status).toBe(400);
    expect(res!.headers.get("content-type")).toContain(
      "application/problem+json"
    );
    const body = (await res!.json()) as {
      error: string;
      type: string;
      settled: boolean;
    };
    expect(body.error).toBe("url_host_not_allowed");
    expect(body.type).toBe(
      "https://authichain.com/problems/url_host_not_allowed"
    );
    expect(body.settled).toBe(false);
    expect(res!.headers.get("PAYMENT-RESPONSE")).toBeNull();
    expect(h.replay.m.size).toBe(0);
    expect(
      h.sb.calls.some(
        c => c.startsWith("POST") && c.includes("automation_logs")
      )
    ).toBe(false);
    expect(target.state.hits).toEqual([]);
  });
});

// ------------------------------------------------------------- size cap

describe("Drift Witness size cap", () => {
  it("refuses a declared Content-Length over 5 MB without reading it", async () => {
    let read = false;
    const r = await fetchForWitness("https://example.com/big", {
      resolveHost: async () => [PUBLIC_IP],
      fetchImpl: (async () =>
        new Response(
          new ReadableStream(
            {
              pull() {
                read = true;
              },
            },
            { highWaterMark: 0 }
          ),
          { headers: { "Content-Length": String(WITNESS_MAX_BYTES + 1) } }
        )) as typeof fetch,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.refusal.status).toBe(413);
      expect(r.refusal.body.error).toBe("witness_body_too_large");
    }
    expect(read).toBe(false);
  });

  it("stops a streamed body (no Content-Length) at 5 MB", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const r = await fetchForWitness("https://example.com/stream", {
      resolveHost: async () => [PUBLIC_IP],
      fetchImpl: (async () =>
        new Response(
          new ReadableStream({
            pull(c) {
              sent += 1;
              c.enqueue(chunk);
              if (sent > 10) c.close();
            },
          })
        )) as typeof fetch,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal.body.error).toBe("witness_body_too_large");
    expect(sent).toBeLessThanOrEqual(7);
  });

  it("hashes a body of exactly 5 MB", async () => {
    const body = new Uint8Array(WITNESS_MAX_BYTES);
    const r = await fetchForWitness("https://example.com/max", {
      resolveHost: async () => [PUBLIC_IP],
      fetchImpl: (async () => new Response(body)) as typeof fetch,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.result.bytesHashed).toBe(WITNESS_MAX_BYTES);
      expect(r.result.sha256).toBe(
        createHash("sha256").update(body).digest("hex")
      );
    }
  });

  it("a paid call over the cap is 413 and not settled", async () => {
    const target = site("x".repeat(WITNESS_MAX_BYTES + 1));
    const h = harness(target);
    const res = await tryHandleX402(
      post({ url: "https://example.com/" }, { paid: true }),
      h.env,
      undefined,
      h.opts
    );
    expect(res!.status).toBe(413);
    expect(h.replay.m.size).toBe(0);
  });
});

// ------------------------------------------------- observations + receipts

describe("Drift Witness paid observations", () => {
  async function observe(h: ReturnType<typeof harness>, body: unknown) {
    const res = await tryHandleX402(
      post(body, { paid: true }),
      h.env,
      undefined,
      h.opts
    );
    expect(res!.status).toBe(200);
    expect(res!.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    return (await res!.json()) as Observation;
  }

  it("first sight, repeat, and change are told apart; counts are shared across callers", async () => {
    const target = site("v1 terms");
    const h = harness(target);

    const first = await observe(h, { url: "https://example.com/terms" });
    expect(first.sha256).toBe(sha("v1 terms"));
    expect(first.subject).toEqual({
      kind: "url",
      url: "https://example.com/terms",
    });
    expect(first.observationCount).toBe(1);
    expect(first.changedSinceLastObservation).toBeNull();
    expect(first.previousSha256).toBeNull();
    expect(first.firstSeenAt).toBe(first.lastSeenAt);
    expect(first.unknowns).toEqual([...WITNESS_UNKNOWNS]);
    expect(first.verified).toBe(false);
    expect(first.fetch).toMatchObject({
      finalUrl: "https://example.com/terms",
      httpStatus: 200,
      contentType: "text/plain",
      bytesHashed: 8,
      redirects: 0,
    });
    expect(first.settlement).toMatchObject({
      payer: PAYER,
      amountAtomic: "50000",
    });

    // Same content, written differently (fragment, host case): same subject.
    const repeat = await observe(h, { url: "https://EXAMPLE.com/terms#x" });
    expect(repeat.observationCount).toBe(2);
    expect(repeat.changedSinceLastObservation).toBe(false);
    expect(repeat.previousSha256).toBe(sha("v1 terms"));
    expect(repeat.firstSeenAt).toBe(first.firstSeenAt);
    expect(repeat.previousObservedAt).toBe(first.lastSeenAt);
    expect(repeat.lastChangedAt).toBe(first.observedAt);

    target.state.body = "v2 terms";
    const changed = await observe(h, { url: "https://example.com/terms" });
    expect(changed.observationCount).toBe(3);
    expect(changed.changedSinceLastObservation).toBe(true);
    expect(changed.previousSha256).toBe(sha("v1 terms"));
    expect(changed.sha256).toBe(sha("v2 terms"));
    expect(changed.lastChangedAt).toBe(changed.observedAt);
    expect(changed.contentFirstSeenAt).toBe(changed.observedAt);
    expect(changed.firstSeenAt).toBe(first.firstSeenAt);

    // Each settled call is one spend-ledger row.
    expect(
      h.sb.calls.filter(
        c => c.startsWith("POST") && c.includes("automation_logs")
      )
    ).toHaveLength(3);
  });

  it("witnesses a caller-computed sha256 with a label", async () => {
    const h = harness(site("unused"));
    const hash = sha("package.tgz bytes");
    const a = await observe(h, {
      sha256: hash.toUpperCase(),
      label: "pkg@1.2.3",
    });
    expect(a.subject).toEqual({
      kind: "sha256",
      sha256: hash,
      label: "pkg@1.2.3",
    });
    expect(a.observationCount).toBe(1);
    expect(a.changedSinceLastObservation).toBeNull();
    expect(a.fetch).toBeNull();
    const b = await observe(h, { sha256: hash });
    expect(b.observationCount).toBe(2);
    expect(b.changedSinceLastObservation).toBe(false);
    expect(b.firstSeenAt).toBe(a.firstSeenAt);
  });

  it("the receipt verifies against the JWKS by kid and is served free by id", async () => {
    const h = harness(site("model card v7"));
    const obs = await observe(h, { url: "https://example.com/model-card" });
    expect(obs.receipt).toBeTruthy();
    expect(obs.receipt!.kid).toBe(signingEnv.RECEIPT_SIGNING_KID);
    expect(obs.receipt!.url).toBe(
      `https://authichain.com/api/v1/agent-verify/receipt/${obs.receipt!.id}`
    );
    const v = await verifyAgainstJwks(obs.receipt!.jws, publicJwks);
    expect(v.ok).toBe(true);
    expect(v.payload).toMatchObject({
      iss: "https://authichain.com",
      jti: obs.receipt!.id,
      sha256: sha("model card v7"),
      observationCount: 1,
      changedSinceLastObservation: null,
      previousSha256: null,
      unknowns: [...WITNESS_UNKNOWNS],
      settlement: { payer: PAYER, amountAtomic: "50000" },
    });

    // Tampering breaks it.
    const [hd, , sg] = obs.receipt!.jws.split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...v.payload, sha256: "0".repeat(64) })
    ).toString("base64url");
    expect(
      (await verifyAgainstJwks(`${hd}.${forged}.${sg}`, publicJwks)).ok
    ).toBe(false);

    const get = await tryHandleX402(
      new Request(
        `https://authichain.com/api/v1/agent-verify/receipt/${obs.receipt!.id}`
      ),
      h.env,
      undefined,
      h.opts
    );
    expect(get!.status).toBe(200);
    expect(get!.headers.get("cache-control")).toContain("immutable");
    const stored = (await get!.json()) as {
      jws: string;
      kid: string;
      observation: unknown;
    };
    expect(stored.jws).toBe(obs.receipt!.jws);
    expect(stored.kid).toBe(signingEnv.RECEIPT_SIGNING_KID);
    expect((await verifyAgainstJwks(stored.jws, publicJwks)).ok).toBe(true);

    const missing = await tryHandleX402(
      new Request(
        `https://authichain.com/api/v1/agent-verify/receipt/dw_${"0".repeat(32)}`
      ),
      h.env,
      undefined,
      h.opts
    );
    expect(missing!.status).toBe(404);
    expect(missing!.headers.get("content-type")).toContain("problem+json");
  });

  it("fails closed (503, not settled) when receipts cannot be signed", async () => {
    const h = harness(site("x"));
    const res = await tryHandleX402(
      post({ url: "https://example.com/" }, { paid: true }),
      { ...h.env, RECEIPT_SIGNING_KEY: "" },
      undefined,
      h.opts
    );
    expect(res!.status).toBe(503);
    expect(((await res!.json()) as { error: string }).error).toBe(
      "receipt_signing_not_configured"
    );
    expect(h.replay.m.size).toBe(0);
  });

  it("fails closed (503, not settled) without an observation store", async () => {
    const h = harness(site("x"));
    const res = await tryHandleX402(
      post({ url: "https://example.com/" }, { paid: true }),
      h.env,
      undefined,
      { ...h.opts, witness: { ...h.opts.witness, store: null } }
    );
    expect(res!.status).toBe(503);
    expect(((await res!.json()) as { error: string }).error).toBe(
      "witness_store_unavailable"
    );
    expect(h.replay.m.size).toBe(0);
  });

  it("an unpaid url call is the unchanged 402 at the unchanged price, with a real URL example", async () => {
    const h = harness(site("x"));
    const res = await tryHandleX402(
      post({ url: "https://example.com/" }),
      h.env,
      undefined,
      h.opts
    );
    expect(res!.status).toBe(402);
    const body = (await res!.json()) as {
      x402Version: number;
      resource: { description: string };
      accepts: Array<{
        amount: string;
        network: string;
        asset: string;
        payTo: string;
        outputSchema: {
          input: { body: Record<string, unknown> };
          output: Record<string, unknown>;
        };
      }>;
      extensions: {
        bazaar: {
          info: {
            input: { body: Record<string, unknown> };
            output: { example: { changedSinceLastObservation?: unknown } };
          };
        };
      };
    };
    expect(body.x402Version).toBe(2);
    expect(body.accepts[0]).toMatchObject({
      amount: "50000",
      network: "eip155:8453",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      payTo: PAY_TO,
    });
    expect(body.accepts[0].outputSchema).toBeUndefined();
    expect(body.extensions.bazaar.info.input.body).toEqual({
      url: "https://example.com/",
    });
    expect(
      body.extensions.bazaar.info.output.example.changedSinceLastObservation
    ).toBeNull();
    expect(JSON.stringify(body)).not.toContain(
      "00000000-0000-4000-8000-000000000000"
    );
    expect(body.resource.description).toMatch(/Drift Witness/);
    expect(Buffer.byteLength(JSON.stringify(body), "utf8")).toBeLessThan(4096);
    expect(h.store.receipts.size).toBe(0);
  });

  it("Idempotency-Key replays the stored answer instead of a second observation", async () => {
    const h = harness(site("same"));
    const header = proof();
    const make = () =>
      new Request("https://authichain.com/api/v1/agent-verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-payment": header,
          "Idempotency-Key": "witness-key-1",
        },
        body: JSON.stringify({ url: "https://example.com/i" }),
      });
    const a = await tryHandleX402(make(), h.env, undefined, h.opts);
    expect(a!.status).toBe(200);
    const b = await tryHandleX402(make(), h.env, undefined, h.opts);
    expect(b!.status).toBe(200);
    expect(b!.headers.get("Idempotent-Replayed")).toBe("true");
    expect(((await b!.json()) as Observation).observationCount).toBe(1);
    expect(h.store.receipts.size).toBe(1);
  });
});

// ------------------------------------------------------------- dry run

describe("Drift Witness dry_run", () => {
  type DryRunBody = {
    dryRun: boolean;
    charged: boolean;
    settled: boolean;
    persisted: boolean;
    signed: boolean;
    validated?: boolean;
    fetched?: boolean;
    fetchDeferred?: string;
    paymentProofIgnored: boolean;
    wouldRecord: Record<string, unknown> & {
      sha256: string | null;
      fetch: unknown;
      subject: Record<string, unknown>;
      observationCount?: number;
      changedSinceLastObservation?: boolean | null;
      previousSha256?: string | null;
    };
    accepts: Array<{ amount: string }>;
  };

  it("url mode is validation only: free, never fetches the URL, persists nothing", async () => {
    const target = site("pricing v1");
    const resolved: string[] = [];
    const h = harness(target);
    h.opts.witness!.resolveHost = async host => {
      resolved.push(host);
      return [PUBLIC_IP];
    };
    const res = await tryHandleX402(
      post(
        { url: "https://Example.com/pricing#frag", label: "pricing" },
        { query: "?dry_run=true", paid: true }
      ),
      h.env,
      undefined,
      h.opts
    );
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as DryRunBody;
    expect(body).toMatchObject({
      dryRun: true,
      charged: false,
      settled: false,
      persisted: false,
      signed: false,
      validated: true,
      fetched: false,
      paymentProofIgnored: true,
    });
    expect(body.fetchDeferred).toMatch(/paid call/);
    expect(body.wouldRecord.subject).toEqual({
      kind: "url",
      url: "https://example.com/pricing",
      label: "pricing",
    });
    expect(body.wouldRecord.sha256).toBeNull();
    expect(body.wouldRecord.fetch).toBeNull();
    expect(body.wouldRecord).not.toHaveProperty("observationCount");
    expect(body.accepts[0].amount).toBe("50000");
    // The target was never contacted; only the DNS check ran.
    expect(target.state.hits).toEqual([]);
    expect(resolved).toEqual(["example.com"]);
    expect(res!.headers.get("PAYMENT-RESPONSE")).toBeNull();
    expect(h.replay.m.size).toBe(0);
    expect(h.store.receipts.size).toBe(0);
    expect(h.sb.calls).toEqual([]);
  });

  it("url mode never fetches, even after a paid observation, and leaks no prior state", async () => {
    const target = site("pricing v1");
    const h = harness(target);
    const paid = await tryHandleX402(
      post({ url: "https://example.com/pricing" }, { paid: true }),
      h.env,
      undefined,
      h.opts
    );
    expect(paid!.status).toBe(200);
    const hitsAfterPaid = target.state.hits.length;
    expect(hitsAfterPaid).toBe(1);
    target.state.body = "pricing v2";
    for (let i = 0; i < 5; i++) {
      const again = await tryHandleX402(
        post(
          { url: "https://example.com/pricing" },
          { query: "?dry_run=true" }
        ),
        h.env,
        undefined,
        h.opts
      );
      expect(again!.status).toBe(200);
      const body = (await again!.json()) as DryRunBody;
      expect(body.fetched).toBe(false);
      expect(body.wouldRecord.sha256).toBeNull();
      expect(body.wouldRecord).not.toHaveProperty("previousSha256");
    }
    expect(target.state.hits.length).toBe(hitsAfterPaid);
    const state = await h.store.read(
      "url:https://example.com/pricing",
      sha("pricing v1")
    );
    expect(state.subject!.observationCount).toBe(1);
    expect(h.store.receipts.size).toBe(1);
  });

  it("sha256 mode previews the observation without recording it", async () => {
    const target = site("unused");
    const h = harness(target);
    const first = await tryHandleX402(
      post({ sha256: sha("doc v1") }, { query: "?dry_run=true" }),
      h.env,
      undefined,
      h.opts
    );
    expect(first!.status).toBe(200);
    const fb = (await first!.json()) as DryRunBody;
    expect(fb.wouldRecord.sha256).toBe(sha("doc v1"));
    expect(fb.wouldRecord.observationCount).toBe(1);
    expect(fb.wouldRecord.changedSinceLastObservation).toBeNull();
    expect(fb.persisted).toBe(false);
    const paid = await tryHandleX402(
      post({ sha256: sha("doc v1") }, { paid: true }),
      h.env,
      undefined,
      h.opts
    );
    expect(paid!.status).toBe(200);
    const again = await tryHandleX402(
      post({ sha256: sha("doc v1") }, { query: "?dry_run=true" }),
      h.env,
      undefined,
      h.opts
    );
    const ab = (await again!.json()) as DryRunBody;
    expect(ab.wouldRecord.observationCount).toBe(2);
    expect(ab.wouldRecord.changedSinceLastObservation).toBe(false);
    expect(target.state.hits).toEqual([]);
    expect(h.store.receipts.size).toBe(1);
  });

  it("validates for free: a private URL is 400 in dry run too", async () => {
    const h = harness(site("x"));
    const res = await tryHandleX402(
      post({ url: "https://192.168.0.1/" }, { query: "?dry_run=true" }),
      h.env,
      undefined,
      h.opts
    );
    expect(res!.status).toBe(400);
    expect(((await res!.json()) as { error: string }).error).toBe(
      "url_host_not_allowed"
    );
  });

  it("refuses a host that resolves to a private address, without fetching", async () => {
    const target = site("x");
    const h = harness(target);
    h.opts.witness!.resolveHost = async () => ["10.0.0.7"];
    const res = await tryHandleX402(
      post(
        { url: "https://internal.example.com/" },
        { query: "?dry_run=true" }
      ),
      h.env,
      undefined,
      h.opts
    );
    expect(res!.status).toBe(400);
    expect(((await res!.json()) as { error: string }).error).toBe(
      "url_host_not_allowed"
    );
    expect(target.state.hits).toEqual([]);
  });

  it("fails closed with 503 when DNS cannot be checked, without fetching", async () => {
    const target = site("x");
    const h = harness(target);
    h.opts.witness!.resolveHost = async () => {
      throw new Error("doh down");
    };
    const res = await tryHandleX402(
      post({ url: "https://example.com/" }, { query: "?dry_run=true" }),
      h.env,
      undefined,
      h.opts
    );
    expect(res!.status).toBe(503);
    expect(((await res!.json()) as { error: string }).error).toBe(
      "witness_dns_unavailable"
    );
    expect(target.state.hits).toEqual([]);
  });
});

// ------------------------------------------------------ sealId unchanged

describe("sealId behavior is unchanged", () => {
  it("a paid sealId call still returns the registry baseline and touches no witness state", async () => {
    const target = site("x");
    const h = harness(target);
    const res = await tryHandleX402(
      post({ sealId: SEAL, url: "https://example.com/" }, { paid: true }),
      h.env,
      undefined,
      h.opts
    );
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as Record<string, unknown>;
    expect(body.subject).toBe(SEAL);
    expect(body.registered).toBe(false);
    expect((body.details as { reasons: string[] }).reasons).toEqual([
      "seal_not_found",
    ]);
    expect(body).not.toHaveProperty("observationCount");
    expect(body).not.toHaveProperty("receipt");
    expect(target.state.hits).toEqual([]);
    expect(h.store.receipts.size).toBe(0);
    expect(h.sb.calls.some(c => c.includes("auth_seals"))).toBe(true);
  });

  it("a non-UUID sealId is still 400 unpaid and in dry run; an empty body is still 402", async () => {
    const h = harness(site("x"));
    const bad = await tryHandleX402(
      post({ sealId: "nope" }),
      h.env,
      undefined,
      h.opts
    );
    expect(bad!.status).toBe(400);
    expect(((await bad!.json()) as { error: string }).error).toBe(
      "seal_id_not_uuid"
    );
    const dry = await tryHandleX402(
      post({ sealId: SEAL }, { query: "?dry_run=true" }),
      h.env,
      undefined,
      h.opts
    );
    expect(dry!.status).toBe(200);
    expect(await dry!.json()).toMatchObject({
      dryRun: true,
      sealId: SEAL,
      sealIdValid: true,
    });
    const empty = await tryHandleX402(post({}), h.env, undefined, h.opts);
    expect(empty!.status).toBe(402);
  });

  it("the ping tier ignores url bodies and keeps the seal listing", async () => {
    const h = harness(site("x"));
    const res = await tryHandleX402(
      post({ url: "https://example.com/" }, { query: "?tier=ping" }),
      h.env,
      undefined,
      h.opts
    );
    expect(res!.status).toBe(402);
    const body = (await res!.json()) as {
      accepts: Array<{
        amount: string;
        outputSchema?: { input: { body: unknown } };
      }>;
      extensions: {
        bazaar: { info: { input: { body: unknown } } };
      };
    };
    expect(body.accepts[0].amount).toBe("10000");
    expect(body.accepts[0].outputSchema).toBeUndefined();
    expect(body.extensions.bazaar.info.input.body).toEqual({
      sealId: "00000000-0000-4000-8000-000000000000",
    });
  });
});

// -------------------------------------------------------------- discovery

describe("Drift Witness discovery", () => {
  it("openapi.json documents url/sha256 bodies, the free receipt path and new problems", async () => {
    const res = await tryHandleX402(
      new Request("https://authichain.com/openapi.json"),
      { X402_PAY_TO: PAY_TO }
    );
    const doc = (await res!.json()) as {
      info: { description: string };
      paths: Record<string, Record<string, any>>;
      components: { schemas: Record<string, unknown> };
    };
    expect(doc.info.description).toMatch(/Drift Witness/);
    const post = doc.paths["/api/v1/agent-verify"].post;
    const examples = post.requestBody.content["application/json"].examples;
    expect(examples.witnessUrl.value).toEqual({ url: "https://example.com/" });
    expect(Object.keys(examples)[0]).toBe("witnessUrl");
    expect(post.responses["413"]).toBeTruthy();
    expect(
      doc.paths["/api/x402"].post.requestBody.content["application/json"]
        .examples.witnessUrl
    ).toBeTruthy();
    expect(doc.paths["/api/v1/agent-verify/receipt/{id}"].get.operationId).toBe(
      "agentVerifyWitnessReceipt"
    );
    expect(doc.components.schemas.DriftObservation).toBeTruthy();
    expect(doc.components.schemas.VerifyRequest).toBeTruthy();
  });

  it("the agent card lists the Drift Witness skill with a real URL example", async () => {
    const res = await tryHandleX402(
      new Request("https://authichain.com/.well-known/agent-card.json"),
      { X402_PAY_TO: PAY_TO }
    );
    const card = (await res!.json()) as {
      description: string;
      skills: Array<{ id: string; examples?: string[] }>;
    };
    expect(card.description).toMatch(/Drift Witness/);
    const skill = card.skills.find(s => s.id === "drift-witness");
    expect(skill?.examples?.[0]).toContain('{"url":"https://example.com/"}');
    expect(card.skills.some(s => s.id === "paid-evidence-check")).toBe(true);
  });

  it("the x402 catalog and /.well-known/x402 describe url/sha256 mode like the 402 listing", async () => {
    process.env.X402_PAY_TO = PAY_TO;
    const unpaid = await tryHandleX402(post({}), {
      X402_PAY_TO: PAY_TO,
      X402_NETWORK: "base",
    });
    expect(unpaid!.status).toBe(402);
    const listing = (await unpaid!.json()) as {
      resource: { description: string; tags: string[] };
      accepts: Array<{ amount: string; payTo: string }>;
    };
    expect(listing.resource.description).toBe(DRIFT_WITNESS_DESCRIPTION);
    for (const path of [
      "/api/x402/catalog",
      "/.well-known/x402",
      "/.well-known/x402.json",
    ]) {
      const res = await tryHandleX402(
        new Request(`https://authichain.com${path}`),
        { X402_PAY_TO: PAY_TO, X402_NETWORK: "base" }
      );
      expect(res!.status, path).toBe(200);
      const cat = (await res!.json()) as {
        endpoints: Array<{
          method: string;
          path: string;
          paid: boolean;
          description: string;
          tags?: string[];
          priceAtomic: string | null;
          accepts?: Array<{ amount: string; payTo: string }>;
          bodyModes?: Record<string, { example: Record<string, string> }>;
          dryRun?: string;
        }>;
      };
      for (const p of ["/api/v1/agent-verify", "/api/x402"]) {
        const e = cat.endpoints.find(x => x.method === "POST" && x.path === p)!;
        expect(e.description.startsWith(DRIFT_WITNESS_DESCRIPTION), p).toBe(
          true
        );
        expect(e.tags).toEqual(listing.resource.tags);
        expect(e.bodyModes!.url.example).toEqual({
          url: "https://example.com/",
        });
        expect(e.bodyModes!.sha256.example.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(e.dryRun).toMatch(/never fetched/);
        // Price and payTo stay those of the 402 listing.
        expect(e.priceAtomic).toBe(listing.accepts[0].amount);
        expect(e.accepts![0].payTo).toBe(listing.accepts[0].payTo);
      }
      const receipt = cat.endpoints.find(
        x => x.path === "/api/v1/agent-verify/receipt/{id}"
      );
      expect(receipt).toMatchObject({ method: "GET", paid: false });
    }
  });
});

// ----------------------------------------------------------- D1 store SQL

type SqliteDb = {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...v: unknown[]): unknown;
    run(...v: unknown[]): unknown;
  };
};

async function openSqlite(): Promise<SqliteDb | null> {
  try {
    const mod = (await import("node:" + "sqlite")) as {
      DatabaseSync: new (path: string) => SqliteDb;
    };
    return new mod.DatabaseSync(":memory:");
  } catch {
    return null;
  }
}

function d1Over(db: SqliteDb): WitnessD1 {
  return {
    prepare(sql) {
      return {
        bind(...values) {
          const v = values.map(x => (x === undefined ? null : x));
          return {
            async run() {
              return db.prepare(sql).run(...v);
            },
            async first<T>() {
              return (db.prepare(sql).get(...v) ?? null) as T | null;
            },
          };
        },
      };
    },
  };
}

describe("d1WitnessStore (real SQLite)", () => {
  it("the UPSERT keeps first sight, counts, previous hash and change time", async () => {
    const db = await openSqlite();
    if (!db) return; // node:sqlite unavailable on this runtime
    const store = d1WitnessStore(d1Over(db));
    const key = "url:https://example.com/";
    const a = sha("a");
    const b = sha("b");
    const r1 = await store.record({
      subjectKey: key,
      kind: "url",
      subject: "https://example.com/",
      sha256: a,
      observedAt: "2026-01-01T00:00:00.000Z",
      label: null,
    });
    expect(r1).toMatchObject({
      observationCount: 1,
      previousSha256: null,
      previousObservedAt: null,
      firstSeenAt: "2026-01-01T00:00:00.000Z",
      lastChangedAt: "2026-01-01T00:00:00.000Z",
      contentFirstSeenAt: "2026-01-01T00:00:00.000Z",
    });
    const r2 = await store.record({
      subjectKey: key,
      kind: "url",
      subject: "https://example.com/",
      sha256: a,
      observedAt: "2026-01-02T00:00:00.000Z",
      label: null,
    });
    expect(r2).toMatchObject({
      observationCount: 2,
      previousSha256: a,
      previousObservedAt: "2026-01-01T00:00:00.000Z",
      lastChangedAt: "2026-01-01T00:00:00.000Z",
      contentFirstSeenAt: "2026-01-01T00:00:00.000Z",
    });
    const r3 = await store.record({
      subjectKey: key,
      kind: "url",
      subject: "https://example.com/",
      sha256: b,
      observedAt: "2026-01-03T00:00:00.000Z",
      label: null,
    });
    expect(r3).toMatchObject({
      observationCount: 3,
      previousSha256: a,
      lastChangedAt: "2026-01-03T00:00:00.000Z",
      contentFirstSeenAt: "2026-01-03T00:00:00.000Z",
      firstSeenAt: "2026-01-01T00:00:00.000Z",
    });
    const r4 = await store.record({
      subjectKey: key,
      kind: "url",
      subject: "https://example.com/",
      sha256: a,
      observedAt: "2026-01-04T00:00:00.000Z",
      label: null,
    });
    expect(r4).toMatchObject({
      observationCount: 4,
      previousSha256: b,
      lastChangedAt: "2026-01-04T00:00:00.000Z",
      contentFirstSeenAt: "2026-01-01T00:00:00.000Z",
    });
    const read = await store.read(key, a);
    expect(read.subject).toMatchObject({ observationCount: 4, lastSha256: a });
    await store.saveReceipt({
      id: `dw_${"a".repeat(32)}`,
      subjectKey: key,
      observedAt: "2026-01-04T00:00:00.000Z",
      payload: { x: 1 },
      jws: "h.p.s",
    });
    expect(await store.getReceipt(`dw_${"a".repeat(32)}`)).toMatchObject({
      jws: "h.p.s",
      payload: { x: 1 },
    });
    expect(await store.getReceipt(`dw_${"b".repeat(32)}`)).toBeNull();
  });

  it("the migration file creates the same schema the Worker ensures", async () => {
    const db = await openSqlite();
    if (!db) return;
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync(
      new URL("../migrations/0004_drift_witness.sql", import.meta.url),
      "utf8"
    );
    db.exec(sql);
    // The Worker's idempotent DDL runs cleanly on top of the migration.
    const store = d1WitnessStore(d1Over(db));
    expect((await store.read("sha256:x", "y")).subject).toBeNull();
  });

  it("checkTargetUrl keeps the query and drops the fragment", () => {
    const r = checkTargetUrl("https://example.com/p?a=1&b=2#top");
    expect(r.ok && r.normalized).toBe("https://example.com/p?a=1&b=2");
  });
});
