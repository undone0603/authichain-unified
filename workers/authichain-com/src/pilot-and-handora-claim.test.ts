import assert from "node:assert/strict";
import test from "node:test";
import worker from "./index";

test("GET /.well-known/a2a-marketplace-claim.txt returns 200 text/plain with exact Handora claim token", async () => {
  const req = new Request(
    "https://authichain.com/.well-known/a2a-marketplace-claim.txt"
  );
  const res = await worker.fetch(req, {} as never, {} as never);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await res.text(), "claim_b611a3ac2c1dc07fd6b801d629066887");
});

test("HEAD /.well-known/a2a-marketplace-claim.txt returns 200 with empty body", async () => {
  const req = new Request(
    "https://authichain.com/.well-known/a2a-marketplace-claim.txt",
    { method: "HEAD" }
  );
  const res = await worker.fetch(req, {} as never, {} as never);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await res.text(), "");
});

test("GET /pilot and /pilot/ return 200 HTML with pricing, tax, disclosures, and exclusions", async () => {
  for (const path of ["/pilot", "/pilot/"]) {
    const res = await worker.fetch(
      new Request(`https://authichain.com${path}`),
      {} as never,
      {} as never
    );
    assert.equal(res.status, 200, `${path} should return 200`);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/);
    const html = await res.text();
    assert.ok(html.includes("$250"), `${path} missing $250`);
    assert.ok(
      html.includes("https://buy.stripe.com/28E8wP3R71gWaCubDC1NE0m"),
      `${path} missing Stripe link`
    );
    assert.match(html, /tax separately/i, `${path} missing tax disclosure`);
    assert.ok(html.includes("R34XKWRJY9A5"), `${path} missing UEI`);
    assert.ok(html.includes("1PUJ6"), `${path} missing CAGE`);
    assert.ok(html.includes("Apache-2.0"), `${path} missing Apache-2.0`);
    assert.ok(html.includes("PolyForm"), `${path} missing PolyForm`);
    assert.match(html, /SOC 2/, `${path} missing exclusions`);
    assert.match(html, /quantum_safe: false/, `${path} missing crypto posture`);
    assert.match(html, /zachary@authichain\.com/, `${path} missing contact`);
    assert.ok(!html.includes("fonts.googleapis.com"), `${path} has CSP-blocked Google Fonts link`);
    assert.ok(html.includes("two business days"), `${path} missing two business days deadline`);
    assert.ok(!/48\s*hours/i.test(html), `${path} should use one delivery deadline consistently`);
  }
});

test("POST /pilot returns 405 with Allow: GET, HEAD", async () => {
  const res = await worker.fetch(
    new Request("https://authichain.com/pilot", { method: "POST" }),
    {} as never,
    {} as never
  );
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("allow"), "GET, HEAD");
});
