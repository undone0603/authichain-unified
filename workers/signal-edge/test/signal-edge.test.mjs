// node --test workers/signal-edge/test  (uses a loader-free copy of the logic)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/index.js", import.meta.url), "utf8")
  .replace(/^import .*$/gm, "")
  .replace(
    "export const SNAPSHOTS = {",
    'const offer=\'{"o":1}\',x402=\'{"x":1}\',openapi=\'{"a":1}\',agentCard=\'{"c":1}\',taifoonClaim=\'{"taifoon_listing":"test"}\',llms="LLMS";\nexport const SNAPSHOTS = {',
  );
const mod = await import("data:text/javascript," + encodeURIComponent(src));

test("530 and 52x count as origin down; 402 and 200 do not", () => {
  for (const s of [502, 503, 504, 520, 523, 530]) assert.equal(mod.originDown(s), true);
  for (const s of [200, 301, 402, 404, 500]) assert.equal(mod.originDown(s), false);
});

test("free docs served from snapshot with marker", async () => {
  const r = mod.fallback(new Request("https://signal.authichain.com/.well-known/x402"));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-signal-origin"), "offline");
  assert.ok(r.headers.get("x-signal-snapshot"));
  assert.deepEqual(await r.json(), { x: 1 });
  const claim = mod.fallback(new Request("https://signal.authichain.com/.well-known/taifoon-claim"));
  assert.deepEqual(await claim.json(), { taifoon_listing: "test" });
  const l = mod.fallback(new Request("https://signal.authichain.com/llms.txt/"));
  assert.equal(await l.text(), "LLMS");
  const root = mod.fallback(new Request("https://signal.authichain.com/"));
  assert.equal(root.status, 200);
  assert.equal(root.headers.get("x-signal-origin"), "offline");
  const rootBody = await root.json();
  assert.equal(rootBody.status, "ok");
  assert.ok(rootBody.links.agentCard);
});

test("paid paths never get a 402 while offline", async () => {
  for (const p of ["/api/x402/signal", "/api/x402/pass", "/api/x402/discovery", "/api/x402/token-verdict"]) {
    const r = mod.fallback(new Request("https://signal.authichain.com" + p));
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("retry-after"), "300");
  }
  const post = mod.fallback(new Request("https://signal.authichain.com/offer", { method: "POST" }));
  assert.equal(post.status, 503);
});

test("live origin responses pass through untouched", async () => {
  const live = new Response("quote", { status: 402 });
  globalThis.fetch = async () => live;
  const r = await mod.default.fetch(new Request("https://signal.authichain.com/api/x402/signal"));
  assert.equal(r, live);
  globalThis.fetch = async () => { throw new Error("tunnel gone"); };
  const d = await mod.default.fetch(new Request("https://signal.authichain.com/offer"));
  assert.equal(d.status, 200);
  globalThis.fetch = async () => new Response("", { status: 530 });
  const p = await mod.default.fetch(new Request("https://signal.authichain.com/api/x402/pass"));
  assert.equal(p.status, 503);
});
