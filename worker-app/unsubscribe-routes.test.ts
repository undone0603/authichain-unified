// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import {
  registerUnsubscribeRoutes,
  type UnsubscribeBindings,
} from "./unsubscribe-routes";
import {
  signedUnsubscribeUrl,
  unsubscribeCheckUrl,
} from "../server/outreach/unsubscribe-link";

const SECRET = "edge-optout-secret";
const UNSUBSCRIBED = /You(&#39;|')re unsubscribed/;
const ENV: UnsubscribeBindings = {
  OUTREACH_UNSUBSCRIBE_SECRET: SECRET,
  SUPABASE_URL: "https://db.example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-role",
};

function app() {
  const hono = new Hono();
  registerUnsubscribeRoutes(hono);
  return hono;
}

function pathOf(url: string) {
  const u = new URL(url);
  return u.pathname + u.search;
}

function stubSupabase(status = 201) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(null, { status });
    })
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.OUTREACH_UNSUBSCRIBE_SECRET;
});

describe("GET /api/outreach/unsubscribe", () => {
  it("records a valid link in guardrail_suppression_list", async () => {
    const calls = stubSupabase();
    const link = await signedUnsubscribeUrl({
      secret: SECRET,
      email: "Dana@AcmeLabs.com",
    });
    const res = await app().request(pathOf(link), {}, ENV);
    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(UNSUBSCRIBED);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      "https://db.example.supabase.co/rest/v1/guardrail_suppression_list?on_conflict=email"
    );
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Prefer).toContain("resolution=ignore-duplicates");
    expect(headers.Authorization).toBe("Bearer service-role");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      email: "dana@acmelabs.com",
      reason: "unsubscribed",
      source: "unsubscribe_link",
    });
  });

  it("rejects a tampered or foreign token without writing", async () => {
    const calls = stubSupabase();
    const link = await signedUnsubscribeUrl({
      secret: "some-other-secret",
      email: "dana@acmelabs.com",
    });
    const res = await app().request(pathOf(link), {}, ENV);
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("will not unsubscribe the reserved check address", async () => {
    const calls = stubSupabase();
    const check = await unsubscribeCheckUrl({ secret: SECRET });
    const res = await app().request(
      pathOf(check).replace("/unsubscribe/check", "/unsubscribe"),
      {},
      ENV
    );
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("answers 503 and says to reply when the edge isn't configured", async () => {
    const calls = stubSupabase();
    const link = await signedUnsubscribeUrl({
      secret: SECRET,
      email: "dana@acmelabs.com",
    });
    const res = await app().request(
      pathOf(link),
      {},
      { ...ENV, OUTREACH_UNSUBSCRIBE_SECRET: undefined }
    );
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("unsubscribe");
    expect(calls).toHaveLength(0);
  });

  it("answers 503 when the write fails, never a false success", async () => {
    stubSupabase(500);
    const link = await signedUnsubscribeUrl({
      secret: SECRET,
      email: "dana@acmelabs.com",
    });
    const res = await app().request(pathOf(link), {}, ENV);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toMatch(UNSUBSCRIBED);
  });
});

describe("POST /api/outreach/unsubscribe (RFC 8058 one-click)", () => {
  it("records the opt-out and answers plain text", async () => {
    const calls = stubSupabase();
    const link = await signedUnsubscribeUrl({
      secret: SECRET,
      email: "dana@acmelabs.com",
    });
    const res = await app().request(
      pathOf(link),
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      },
      ENV
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(calls).toHaveLength(1);
  });
});

describe("GET /api/outreach/unsubscribe/check", () => {
  it("confirms the same secret without writing", async () => {
    const calls = stubSupabase();
    const res = await app().request(
      pathOf(await unsubscribeCheckUrl({ secret: SECRET })),
      {},
      ENV
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ configured: true, tokenValid: true });
    expect(calls).toHaveLength(0);
  });

  it("reports a secret mismatch as 409", async () => {
    const res = await app().request(
      pathOf(
        await unsubscribeCheckUrl({ secret: "github-has-a-different-one" })
      ),
      {},
      ENV
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ configured: true, tokenValid: false });
  });

  it("only accepts the reserved check address", async () => {
    const res = await app().request(
      "/api/outreach/unsubscribe/check?e=dana%40acmelabs.com&t=00",
      {},
      ENV
    );
    expect(res.status).toBe(400);
  });

  it("answers 503 unconfigured", async () => {
    const res = await app().request(
      pathOf(await unsubscribeCheckUrl({ secret: SECRET })),
      {},
      { ...ENV, SUPABASE_SERVICE_ROLE_KEY: undefined }
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ configured: false, tokenValid: false });
  });
});

describe("POST /api/outreach/unsubscribe/mint", () => {
  const AUTH = "mint-token-for-tests-0123456789-abcdefgh";
  const MINT_ENV: UnsubscribeBindings = { ...ENV, OUTREACH_MINT_TOKEN: AUTH };
  const MINT = "/api/outreach/unsubscribe/mint";

  function mint(
    body: unknown,
    headers: Record<string, string> = { Authorization: `Bearer ${AUTH}` },
    env: UnsubscribeBindings = MINT_ENV
  ) {
    return app().request(
      MINT,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
      env
    );
  }

  it("mints links that the verify route accepts (roundtrip)", async () => {
    const res = await mint({
      emails: ["Dana@AcmeLabs.com", "lee@example.org"],
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const { links } = (await res.json()) as {
      links: Array<{ email: string; url: string }>;
    };
    expect(links.map(l => l.email)).toEqual([
      "dana@acmelabs.com",
      "lee@example.org",
    ]);
    expect(Object.keys(links[0]).sort()).toEqual(["email", "url"]);
    expect(
      links[0].url.startsWith(
        "https://authichain.com/api/outreach/unsubscribe?e="
      )
    ).toBe(true);

    // Same token the sender-side helper produces with the secret.
    expect(links[0].url).toBe(
      await signedUnsubscribeUrl({ secret: SECRET, email: "dana@acmelabs.com" })
    );

    // And the real unsubscribe route accepts it.
    const calls = stubSupabase();
    const verify = await app().request(pathOf(links[0].url), {}, MINT_ENV);
    expect(verify.status).toBe(200);
    expect(await verify.text()).toMatch(UNSUBSCRIBED);
    expect(calls).toHaveLength(1);

    // The pre-send style check also accepts a mint-style token path.
    const check = await app().request(
      pathOf(await unsubscribeCheckUrl({ secret: SECRET })),
      {},
      MINT_ENV
    );
    expect(check.status).toBe(200);
  });

  it("rejects a tampered minted token", async () => {
    const res = await mint({ emails: ["dana@acmelabs.com"] });
    const { links } = (await res.json()) as { links: Array<{ url: string }> };
    const u = new URL(links[0].url);
    const t = u.searchParams.get("t") as string;
    u.searchParams.set("t", (t[0] === "0" ? "1" : "0") + t.slice(1));
    const calls = stubSupabase();
    const verify = await app().request(u.pathname + u.search, {}, MINT_ENV);
    expect(verify.status).toBe(400);
    expect(calls).toHaveLength(0);

    // A valid token for one address does not work for another.
    u.searchParams.set("t", t);
    u.searchParams.set("e", "someone-else@example.com");
    const other = await app().request(u.pathname + u.search, {}, MINT_ENV);
    expect(other.status).toBe(400);
  });

  it("answers 401 without credentials or with a wrong one, and mints nothing", async () => {
    for (const headers of [
      {},
      { Authorization: "Bearer wrong" },
      { Authorization: `Bearer ${AUTH}x` },
      { "x-mint-token": "wrong" },
    ]) {
      const res = await mint({ emails: ["dana@acmelabs.com"] }, headers);
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await res.text()).not.toContain("authichain.com/api");
    }
  });

  it("accepts the x-mint-token header too", async () => {
    const res = await mint(
      { emails: ["dana@acmelabs.com"] },
      { "x-mint-token": AUTH }
    );
    expect(res.status).toBe(200);
  });

  it("does not accept INTERNAL_API_SECRET for the mint route", async () => {
    const env = {
      ...MINT_ENV,
      INTERNAL_API_SECRET: "internal-secret-value-0123456789abcdef",
    } as UnsubscribeBindings;
    for (const headers of [
      { "x-internal-secret": "internal-secret-value-0123456789abcdef" },
      { Authorization: "Bearer internal-secret-value-0123456789abcdef" },
    ]) {
      const res = await mint({ emails: ["dana@acmelabs.com"] }, headers, env);
      expect(res.status).toBe(401);
    }
    // And with no mint token bound, INTERNAL_API_SECRET alone does not open it.
    const only = await mint(
      { emails: ["dana@acmelabs.com"] },
      { "x-internal-secret": "internal-secret-value-0123456789abcdef" },
      {
        ...ENV,
        INTERNAL_API_SECRET: "internal-secret-value-0123456789abcdef",
      } as UnsubscribeBindings
    );
    expect(only.status).toBe(503);
  });

  it("fails closed with 503 when a secret is unset or the mint token is short", async () => {
    const noAuth = await mint(
      { emails: ["a@b.co"] },
      { Authorization: "Bearer x" },
      { ...ENV }
    );
    expect(noAuth.status).toBe(503);
    const short = await mint(
      { emails: ["a@b.co"] },
      { Authorization: "Bearer short" },
      { ...ENV, OUTREACH_MINT_TOKEN: "short" }
    );
    expect(short.status).toBe(503);
    const noHmac = await mint({ emails: ["a@b.co"] }, undefined, {
      ...MINT_ENV,
      OUTREACH_UNSUBSCRIBE_SECRET: undefined,
    });
    expect(noHmac.status).toBe(503);
  });

  it("never puts either secret in a response", async () => {
    const ok = await mint({ emails: ["dana@acmelabs.com"] });
    const bad = await mint({ emails: ["dana@acmelabs.com"] }, {});
    const nope = await mint({ emails: [] });
    for (const res of [ok, bad, nope]) {
      const text = await res.text();
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(AUTH);
    }
  });

  it("validates the body and caps the batch", async () => {
    expect((await mint("not json")).status).toBe(400);
    expect((await mint({})).status).toBe(400);
    expect((await mint({ emails: [] })).status).toBe(400);
    expect((await mint({ emails: "a@b.co" })).status).toBe(400);
    expect((await mint({ emails: [42] })).status).toBe(400);
    expect((await mint({ emails: ["not-an-email"] })).status).toBe(400);
    expect(
      (await mint({ emails: ["optout-check@authichain.invalid"] })).status
    ).toBe(400);

    const bad = await mint({ emails: ["not-an-email"] });
    expect(await bad.text()).not.toContain("not-an-email");

    const fifty = Array.from({ length: 50 }, (_, i) => `u${i}@example.com`);
    expect((await mint({ emails: fifty })).status).toBe(200);
    const tooMany = [...fifty, "u50@example.com"];
    const res = await mint({ emails: tooMany });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "too_many_emails", max: 50 });

    const big = await mint(
      JSON.stringify({ emails: ["a@b.co"], pad: "x".repeat(20000) })
    );
    expect(big.status).toBe(413);
  });

  it("caps a chunked body with no Content-Length at 16 KB (413) while streaming", async () => {
    const enc = new TextEncoder();
    let pulled = 0;
    const chunk = enc.encode("x".repeat(4096));
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(enc.encode('{"emails":["a@b.co"],"pad":"'));
      },
      pull(ctrl) {
        pulled++;
        if (pulled > 1000) {
          ctrl.enqueue(enc.encode('"}'));
          ctrl.close();
          return;
        }
        ctrl.enqueue(chunk);
      },
    });
    const req = new Request("http://x" + MINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${AUTH}` },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();
    const res = await app().fetch(req, MINT_ENV);
    expect(res.status).toBe(413);
    // Stopped soon after the cap, not after reading the whole 4 MB body.
    expect(pulled).toBeLessThan(10);
  });

  it("still accepts a small chunked body with no Content-Length", async () => {
    const enc = new TextEncoder();
    const parts = ['{"emails":', '["dana@acmelabs.com"]}'];
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        for (const p of parts) ctrl.enqueue(enc.encode(p));
        ctrl.close();
      },
    });
    const req = new Request("http://x" + MINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${AUTH}` },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();
    const res = await app().fetch(req, MINT_ENV);
    expect(res.status).toBe(200);
    const { links } = (await res.json()) as { links: Array<{ email: string }> };
    expect(links.map(l => l.email)).toEqual(["dana@acmelabs.com"]);
  });

  it("de-duplicates addresses after normalising", async () => {
    const res = await mint({ emails: ["A@b.co", "a@B.co ", "c@d.co"] });
    const { links } = (await res.json()) as { links: Array<{ email: string }> };
    expect(links.map(l => l.email)).toEqual(["a@b.co", "c@d.co"]);
  });

  it("does not log addresses or tokens", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(m =>
      vi.spyOn(console, m).mockImplementation(() => {})
    );
    await mint({ emails: ["dana@acmelabs.com"] });
    await mint({ emails: ["dana@acmelabs.com"] }, {});
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    spies.forEach(s => s.mockRestore());
  });

  it("does not make GET on the mint path a mint", async () => {
    const res = await app().request(MINT, {}, MINT_ENV);
    expect(res.status).toBe(404);
  });
});
