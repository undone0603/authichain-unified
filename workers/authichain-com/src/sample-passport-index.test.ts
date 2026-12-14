/**
 * The wired authichain.com Worker: GET /x/<token> through the real default
 * export. node:test, like routing.test.ts, because index.ts imports .md files.
 * Handler-level and operator-script tests are in sample-passport-route.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "./index.ts";
import {
  SAMPLE_REMOVAL_FOOTER,
  SAMPLE_ROBOTS_META,
} from "./sample-passport-route.ts";

type Env = Parameters<typeof worker.fetch>[1];

const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";
const GOOD_HTML = `<!doctype html><html><head><meta charset="utf-8">${SAMPLE_ROBOTS_META}<title>Example</title></head><body><p>Example only.</p><footer>${SAMPLE_REMOVAL_FOOTER}</footer></body></html>`;

function kvWith(entries: Record<string, string>) {
  const calls: string[] = [];
  return {
    calls,
    get: async (k: string) => {
      calls.push(k);
      return entries[k] ?? null;
    },
  };
}

function envWith(kv?: ReturnType<typeof kvWith>): Env {
  return {
    APP_WORKER: { fetch: async () => new Response("app", { status: 200 }) },
    ...(kv ? { SAMPLE_PASSPORT_KV: kv } : {}),
  } as unknown as Env;
}

function call(
  path: string,
  env: Env,
  init?: RequestInit,
  host = "authichain.com"
) {
  return worker.fetch(new Request(`https://${host}${path}`, init), env);
}

function sortedHeaders(res: Response) {
  return [...res.headers].sort(([a], [b]) => a.localeCompare(b));
}

test("a stored page is served at 200 with the privacy headers", async () => {
  const kv = kvWith({ [TOKEN]: GOOD_HTML });
  const res = await call(`/x/${TOKEN}`, envWith(kv));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), GOOD_HTML);
  assert.deepEqual(kv.calls, [TOKEN]);
  assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow, noarchive");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  assert.match(
    res.headers.get("content-security-policy") ?? "",
    /^default-src 'none'/
  );
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
});

test("an unknown token is byte-identical to the generic 404 of an unknown path", async () => {
  const kv = kvWith({});
  const env = envWith(kv);
  const missed = await call(`/x/${TOKEN}`, env);
  const generic = await call(`/y/${TOKEN}`, env);
  assert.equal(missed.status, 404);
  assert.deepEqual(kv.calls, [TOKEN]);
  const body = await missed.text();
  const genericBody = await generic.text();
  // The generic 404 page echoes the requested path, so only that differs.
  assert.equal(body, genericBody.split(`/y/${TOKEN}`).join(`/x/${TOKEN}`));
  assert.ok(body.includes("This page does not exist"));
  const stripped = sortedHeaders(missed).filter(
    ([k]) => !["x-robots-tag", "referrer-policy", "cache-control"].includes(k)
  );
  const genericStripped = sortedHeaders(generic).filter(
    ([k]) => !["x-robots-tag", "referrer-policy", "cache-control"].includes(k)
  );
  assert.deepEqual(stripped, genericStripped);
  assert.equal(
    missed.headers.get("x-robots-tag"),
    "noindex, nofollow, noarchive"
  );
  assert.equal(missed.headers.get("referrer-policy"), "no-referrer");
});

test("every /x/ refusal carries the privacy headers, including bare /x/ and the markdown 404", async () => {
  const env = envWith(kvWith({}));
  const long = "a".repeat(65);
  const kv = kvWith({ [long]: GOOD_HTML });
  const requests: [string, Promise<Response>][] = [
    ["unknown", call(`/x/${TOKEN}`, env)],
    ["bare", call("/x/", env)],
    ["short", call("/x/short", env)],
    [
      "markdown unknown",
      call(`/x/${TOKEN}`, env, { headers: { Accept: "text/markdown" } }),
    ],
    [
      "markdown bare",
      call("/x/", env, { headers: { Accept: "text/markdown" } }),
    ],
    ["long", call(`/x/${long}`, envWith(kv))],
    ["no binding", call(`/x/${TOKEN}`, envWith())],
    ["POST", call(`/x/${TOKEN}`, env, { method: "POST", body: "x" })],
  ];
  for (const [name, pending] of requests) {
    const res = await pending;
    assert.equal(res.status, 404, name);
    assert.equal(
      res.headers.get("x-robots-tag"),
      "noindex, nofollow, noarchive",
      name
    );
    assert.equal(res.headers.get("referrer-policy"), "no-referrer", name);
    assert.equal(res.headers.get("cache-control"), "private, no-store", name);
    assert.equal(res.headers.get("cdn-cache-control"), "no-store", name);
  }
  const md = await call(`/x/${TOKEN}`, env, {
    headers: { Accept: "text/markdown" },
  });
  assert.match(md.headers.get("content-type") ?? "", /markdown/);
  assert.deepEqual(kv.calls, []);
});

test("a binding that is not set, a bad token and a page without the footer all 404 like any other path", async () => {
  const noFooter = kvWith({
    [TOKEN]: GOOD_HTML.replace(SAMPLE_REMOVAL_FOOTER, ""),
  });
  const reference = await (
    await call(`/x/${TOKEN}`, envWith(kvWith({})))
  ).text();
  for (const [path, env] of [
    [`/x/${TOKEN}`, envWith()],
    [`/x/${TOKEN}`, envWith(noFooter)],
  ] as const) {
    const res = await call(path, env);
    assert.equal(res.status, 404);
    assert.equal(await res.text(), reference);
  }
  const kv = kvWith({ short: GOOD_HTML });
  const short = await call("/x/short", envWith(kv));
  assert.equal(short.status, 404);
  assert.deepEqual(kv.calls, []);
});

test("POST and other methods are the generic 404 with no KV read; HEAD works", async () => {
  const kv = kvWith({ [TOKEN]: GOOD_HTML });
  const env = envWith(kv);
  const head = await call(`/x/${TOKEN}`, env, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  kv.calls.length = 0;
  for (const method of ["POST", "PUT", "DELETE"]) {
    const res = await call(`/x/${TOKEN}`, env, { method, body: "x" });
    assert.equal(res.status, 404, method);
    assert.equal(
      res.headers.get("x-robots-tag"),
      "noindex, nofollow, noarchive"
    );
  }
  assert.deepEqual(kv.calls, []);
});

test("the route is apex only: other hosts never read KV", async () => {
  const kv = kvWith({ [TOKEN]: GOOD_HTML });
  const env = envWith(kv);
  const fallback = await call(
    `/x/${TOKEN}`,
    env,
    undefined,
    "authichain.govchain.us"
  );
  assert.equal(fallback.status, 404);
  const www = await worker.fetch(
    new Request(`https://www.authichain.com/x/${TOKEN}`, {
      redirect: "manual",
    }),
    env
  );
  assert.equal(www.status, 301);
  assert.deepEqual(kv.calls, []);
});

test("no sitemap entry, no robots.txt line, no analytics or og tags; other routes unchanged", async () => {
  const env = envWith(kvWith({ [TOKEN]: GOOD_HTML }));
  const body = await (await call(`/x/${TOKEN}`, env)).text();
  assert.doesNotMatch(body, /og:|twitter:|apollo|analytics|<script/i);
  const sitemap = await (await call("/sitemap.xml", env)).text();
  assert.ok(!sitemap.includes("/x/"));
  const robots = await (await call("/robots.txt", env)).text();
  assert.doesNotMatch(robots, /\/x\/|Disallow/);
  assert.equal((await call("/robots.txt", env)).status, 200);
  assert.equal((await call("/nope-xyz123", env)).status, 404);
});
