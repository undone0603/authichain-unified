import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  SAMPLE_PASSPORT_CSP,
  SAMPLE_PASSPORT_KV_BINDING,
  SAMPLE_PASSPORT_TTL_SECONDS,
  SAMPLE_REMOVAL_FOOTER,
  SAMPLE_ROBOTS_META,
  SAMPLE_TOKEN_PATTERN,
  handleSamplePassport,
} from "./sample-passport-route";
import {
  BINDING,
  REMOVAL_FOOTER,
  ROBOTS_META,
  TTL_SECONDS,
  buildDeleteCommand,
  buildPutCommand,
  generateToken,
  validateSampleHtml,
} from "../scripts/put-sample-passport.mjs";

// The Worker entry (index.ts) imports .md files that Vitest cannot parse, so
// the route is tested here through its handler and the wired Worker is tested
// in sample-passport-index.test.ts (node:test, same as routing.test.ts).

const TOKEN = "AbCdEfGhIjKlMnOpQrStUv"; // 22 chars, base64url
const GOOD_HTML = `<!doctype html><html><head><meta charset="utf-8">${SAMPLE_ROBOTS_META}<title>Example</title><style>p{color:#111}</style></head><body><p>Example only.</p><a href="https://example.org/source">source</a><footer>${SAMPLE_REMOVAL_FOOTER}</footer></body></html>`;

const MISS_BODY = "MISS";
const miss = () => new Response(MISS_BODY, { status: 404 });

function kvWith(entries: Record<string, string>) {
  return { get: vi.fn(async (k: string) => entries[k] ?? null) };
}

function call(
  path: string,
  kv?: { get: (k: string) => Promise<string | null> },
  init?: RequestInit
) {
  return handleSamplePassport(
    new Request(`https://authichain.com${path}`, init),
    kv ? { SAMPLE_PASSPORT_KV: kv } : {},
    miss
  );
}

describe("handleSamplePassport", () => {
  it("serves a stored page with every privacy header", async () => {
    const kv = kvWith({ [TOKEN]: GOOD_HTML });
    const res = await call(`/x/${TOKEN}`, kv);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(GOOD_HTML);
    expect(kv.get).toHaveBeenCalledTimes(1);
    expect(kv.get).toHaveBeenCalledWith(TOKEN);
    expect(res.headers.get("x-robots-tag")).toBe(
      "noindex, nofollow, noarchive"
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("content-security-policy")).toBe(
      SAMPLE_PASSPORT_CSP
    );
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toMatch(/script-src|connect-src|https:/);
  });

  it("a KV miss is the miss response", async () => {
    const kv = kvWith({});
    const res = await call(`/x/${TOKEN}`, kv);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(MISS_BODY);
    expect(kv.get).toHaveBeenCalledTimes(1);
  });

  it("a short or malformed token is a miss with no KV read", async () => {
    const kv = kvWith({ short: GOOD_HTML, [TOKEN]: GOOD_HTML });
    for (const path of [
      "/x/short",
      "/x/AbCdEfGhIjKlMnOpQrStU", // 21 chars
      "/x/AbCdEfGhIjKlMnOpQrStUv!",
      `/x/${TOKEN}/`,
      `/x/${TOKEN}/extra`,
      "/x/%41bCdEfGhIjKlMnOpQrStUv",
      "/x/",
      "/x",
      "/other",
    ]) {
      const res = await call(path, kv);
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).toBe(MISS_BODY);
    }
    expect(kv.get).not.toHaveBeenCalled();
  });

  it("fails closed when the stored page lacks the robots meta tag", async () => {
    const html = GOOD_HTML.replace(SAMPLE_ROBOTS_META, "");
    const res = await call(`/x/${TOKEN}`, kvWith({ [TOKEN]: html }));
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(MISS_BODY);
  });

  it("fails closed when the stored page has a weaker robots meta tag", async () => {
    const html = GOOD_HTML.replace(
      SAMPLE_ROBOTS_META,
      '<meta name="robots" content="noindex">'
    );
    const res = await call(`/x/${TOKEN}`, kvWith({ [TOKEN]: html }));
    expect(res.status).toBe(404);
  });

  it("fails closed when the stored page lacks the removal footer", async () => {
    const html = GOOD_HTML.replace(SAMPLE_REMOVAL_FOOTER, "");
    const res = await call(`/x/${TOKEN}`, kvWith({ [TOKEN]: html }));
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(MISS_BODY);
  });

  it("fails closed when the binding is missing or KV throws, and never logs the token", async () => {
    expect((await call(`/x/${TOKEN}`)).status).toBe(404);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = {
      get: vi.fn(async () => {
        throw new Error(`kv down for ${TOKEN}`);
      }),
    };
    const res = await call(`/x/${TOKEN}`, broken);
    expect(res.status).toBe(404);
    expect(err.mock.calls.flat().join(" ")).not.toContain(TOKEN);
    err.mockRestore();
  });

  it("HEAD serves the headers with no body; POST and other methods are a miss with no KV read", async () => {
    const kv = kvWith({ [TOKEN]: GOOD_HTML });
    const head = await call(`/x/${TOKEN}`, kv, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect(head.headers.get("x-robots-tag")).toBe(
      "noindex, nofollow, noarchive"
    );
    kv.get.mockClear();
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      const res = await call(`/x/${TOKEN}`, kv, { method, body: "x" });
      expect(res.status, method).toBe(404);
      expect(res.headers.get("x-robots-tag"), method).toBe(
        "noindex, nofollow, noarchive"
      );
    }
    expect(kv.get).not.toHaveBeenCalled();
  });

  it("a 65-character token is a miss with no KV read", async () => {
    const long = "a".repeat(65);
    const kv = kvWith({ [long]: GOOD_HTML });
    const res = await call(`/x/${long}`, kv);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(MISS_BODY);
    expect(kv.get).not.toHaveBeenCalled();
    const ok = "a".repeat(64);
    const kv64 = kvWith({ [ok]: GOOD_HTML });
    expect((await call(`/x/${ok}`, kv64)).status).toBe(200);
  });

  it("every refusal carries the noindex, no-referrer and no-store headers", async () => {
    const throwing = {
      get: vi.fn(async () => {
        throw new Error("down");
      }),
    };
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const noFooter = GOOD_HTML.replace(SAMPLE_REMOVAL_FOOTER, "");
    const cases: [string, Promise<Response>][] = [
      ["unknown token", call(`/x/${TOKEN}`, kvWith({}))],
      ["bare /x/", call("/x/", kvWith({}))],
      ["short token", call("/x/short", kvWith({}))],
      ["long token", call(`/x/${"a".repeat(65)}`, kvWith({}))],
      ["no binding", call(`/x/${TOKEN}`)],
      ["kv error", call(`/x/${TOKEN}`, throwing)],
      ["no footer", call(`/x/${TOKEN}`, kvWith({ [TOKEN]: noFooter }))],
      ["POST", call(`/x/${TOKEN}`, kvWith({}), { method: "POST", body: "x" })],
    ];
    for (const [name, pending] of cases) {
      const res = await pending;
      expect(res.status, name).toBe(404);
      expect(res.headers.get("x-robots-tag"), name).toBe(
        "noindex, nofollow, noarchive"
      );
      expect(res.headers.get("referrer-policy"), name).toBe("no-referrer");
      expect(res.headers.get("cache-control"), name).toBe("private, no-store");
      expect(res.headers.get("cdn-cache-control"), name).toBe("no-store");
      expect(await res.text(), name).toBe(MISS_BODY);
    }
    err.mockRestore();
  });

  it("the token pattern accepts 22+ base64url and nothing else", () => {
    expect(SAMPLE_TOKEN_PATTERN.test(TOKEN)).toBe(true);
    expect(SAMPLE_TOKEN_PATTERN.test(TOKEN + "x")).toBe(true);
    expect(SAMPLE_TOKEN_PATTERN.test("a".repeat(64))).toBe(true);
    expect(SAMPLE_TOKEN_PATTERN.test("a".repeat(65))).toBe(false);
    expect(SAMPLE_TOKEN_PATTERN.test(TOKEN.slice(1))).toBe(false);
    expect(SAMPLE_TOKEN_PATTERN.test(TOKEN + "=")).toBe(false);
    expect(SAMPLE_TOKEN_PATTERN.test(TOKEN + "\n")).toBe(false);
  });
});

describe("operator script put-sample-passport.mjs", () => {
  it("shares its constants with the route", () => {
    expect(ROBOTS_META).toBe(SAMPLE_ROBOTS_META);
    expect(REMOVAL_FOOTER).toBe(SAMPLE_REMOVAL_FOOTER);
    expect(TTL_SECONDS).toBe(SAMPLE_PASSPORT_TTL_SECONDS);
    expect(TTL_SECONDS).toBe(30 * 24 * 60 * 60);
    expect(BINDING).toBe(SAMPLE_PASSPORT_KV_BINDING);
  });

  it("accepts a clean page (anchors to sources are text, not resources)", () => {
    expect(validateSampleHtml(GOOD_HTML)).toEqual([]);
  });

  it("rejects <script, external resources, and a missing meta tag or footer", () => {
    const bad = (html: string) => validateSampleHtml(html).length > 0;
    expect(bad(GOOD_HTML.replace("<body>", "<body><script>1</script>"))).toBe(
      true
    );
    expect(
      bad(GOOD_HTML.replace("<body>", "<body><SCRIPT src=x></SCRIPT>"))
    ).toBe(true);
    expect(
      bad(
        GOOD_HTML.replace(
          "<body>",
          '<body><img src="https://cdn.example/x.png">'
        )
      )
    ).toBe(true);
    expect(
      bad(GOOD_HTML.replace("<body>", "<body><img src='//cdn.example/x.png'>"))
    ).toBe(true);
    expect(
      bad(
        GOOD_HTML.replace(
          "<body>",
          '<body><iframe src="http://example.org"></iframe>'
        )
      )
    ).toBe(true);
    expect(
      bad(
        GOOD_HTML.replace(
          "<head>",
          '<head><link rel="stylesheet" href="https://fonts.example/a.css">'
        )
      )
    ).toBe(true);
    expect(
      bad(
        GOOD_HTML.replace(
          "p{color:#111}",
          "p{background:url(https://x.example/a.png)}"
        )
      )
    ).toBe(true);
    expect(bad(GOOD_HTML.replace("p{color:#111}", "@import 'a.css';"))).toBe(
      true
    );
    expect(bad(GOOD_HTML.replace(SAMPLE_ROBOTS_META, ""))).toBe(true);
    expect(bad(GOOD_HTML.replace(SAMPLE_REMOVAL_FOOTER, ""))).toBe(true);
    expect(
      bad(
        GOOD_HTML.replace(
          SAMPLE_REMOVAL_FOOTER,
          "Want this removed? Reply remove."
        )
      )
    ).toBe(true);
    expect(bad("")).toBe(true);
    expect(
      bad(
        GOOD_HTML.replace(
          "<head>",
          '<head><meta http-equiv="refresh" content="0;url=https://x.example/">'
        )
      )
    ).toBe(true);
    expect(
      bad(
        GOOD_HTML.replace(
          "<head>",
          "<head><META HTTP-EQUIV='Refresh' content='5'>"
        )
      )
    ).toBe(true);
    expect(
      bad(
        GOOD_HTML.replace("<head>", "<head><meta content=0 http-equiv=refresh>")
      )
    ).toBe(true);
    expect(
      bad(GOOD_HTML.replace("<head>", '<head><base href="https://x.example/">'))
    ).toBe(true);
    expect(bad(GOOD_HTML.replace("<head>", "<head><BASE href=/>"))).toBe(true);
  });

  it("allows data: images", () => {
    expect(
      validateSampleHtml(
        GOOD_HTML.replace(
          "<body>",
          '<body><img src="data:image/png;base64,AAAA">'
        )
      )
    ).toEqual([]);
  });

  it("generates distinct 22-char base64url tokens from 16 random bytes", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const t = generateToken();
      expect(t).toMatch(/^[A-Za-z0-9_-]{22}$/);
      seen.add(t);
    }
    expect(seen.size).toBe(200);
    const bytes: number[] = [];
    const fake = {
      getRandomValues: (a: Uint8Array) => {
        for (let i = 0; i < a.length; i++) a[i] = 255;
        bytes.push(a.length);
        return a;
      },
    } as unknown as Crypto;
    expect(generateToken(fake)).toBe("_____________________w");
    expect(bytes).toEqual([16]);
  });

  it("prints the exact wrangler commands and never runs them", () => {
    expect(buildPutCommand(TOKEN, "page.html")).toBe(
      `npx wrangler kv key put --binding SAMPLE_PASSPORT_KV --remote --ttl 2592000 --path 'page.html' ${TOKEN}`
    );
    expect(buildDeleteCommand(TOKEN)).toBe(
      `npx wrangler kv key delete --binding SAMPLE_PASSPORT_KV --remote ${TOKEN}`
    );
    expect(() => buildPutCommand("short", "p.html")).toThrow();
    const src = readFileSync(
      join(import.meta.dirname, "..", "scripts", "put-sample-passport.mjs"),
      "utf8"
    );
    expect(src).not.toMatch(
      /child_process|spawn|execSync|execFile|fetch\(|writeFileSync/
    );
  });
});

describe("wrangler.toml", () => {
  it("binds SAMPLE_PASSPORT_KV to the authichain-sample-passports namespace", () => {
    const toml = readFileSync(
      join(import.meta.dirname, "..", "wrangler.toml"),
      "utf8"
    );
    expect(toml).toMatch(
      /\[\[kv_namespaces\]\]\s*\nbinding = "SAMPLE_PASSPORT_KV"\s*\nid = "eca61e8724df4dd2a3aa1122e408aae0"/
    );
    // The existing replay binding is untouched.
    expect(toml).toMatch(
      /binding = "X402_REPLAY_KV"\s*\nid = "ab391dc529884161bd84707d7627a9f0"/
    );
  });
});
