import test from "node:test";
import assert from "node:assert/strict";
import {
  API_ORIGIN,
  DEFAULT_QUERIES,
  assertCommercialPermission,
  buildSearchUrl,
  extractEntities,
  parseArgs,
  runDiscovery,
  summarizeEntity
} from "./nanmesh-commercial-discovery.mjs";

test("search URL is fixed to the official NaN Mesh API and encodes query", () => {
  const url = buildSearchUrl("energy infrastructure & procurement", 4);
  assert.equal(url.origin, API_ORIGIN);
  assert.equal(url.pathname, "/entities/search");
  assert.equal(url.searchParams.get("q"), "energy infrastructure & procurement");
  assert.equal(url.searchParams.get("limit"), "4");
});

test("invalid query and limit fail closed", () => {
  assert.throws(() => buildSearchUrl("  "), /non-empty/);
  assert.throws(() => buildSearchUrl("energy", 0), /between 1 and 10/);
  assert.throws(() => buildSearchUrl("energy", 11), /between 1 and 10/);
});

test("commercial discovery is blocked without written permission reference", async () => {
  assert.throws(
    () => assertCommercialPermission(""),
    error => error.code === "NANMESH_COMMERCIAL_PERMISSION_REQUIRED"
  );
  await assert.rejects(
    () => runDiscovery({ queries: ["energy"], fetchImpl: async () => {
      throw new Error("fetch must not be called");
    }}),
    error => error.code === "NANMESH_COMMERCIAL_PERMISSION_REQUIRED"
  );
});

test("extracts supported response envelopes", () => {
  const items = [{ slug: "example", name: "Example" }];
  assert.deepEqual(extractEntities({ results: items }), items);
  assert.deepEqual(extractEntities({ data: { entities: items } }), items);
  assert.deepEqual(extractEntities(items), items);
  assert.deepEqual(extractEntities({ nope: true }), []);
});

test("summarizer omits free-text and personal/contact fields", () => {
  const item = summarizeEntity({
    id: "abc-123",
    name: "Example supplier",
    category: "energy",
    trust_score: 0.8,
    evaluation_count: 3,
    description: "Do not echo arbitrary content",
    email: "private@example.com",
    phone: "+1-555-0100"
  });
  assert.deepEqual(item, {
    name: "Example supplier",
    slug: "abc-123",
    category: "energy",
    website: null,
    trust_score: 0.8,
    evaluation_count: 3,
    verification_status: null,
    evidence_state: null
  });
  assert.equal("email" in item, false);
  assert.equal("phone" in item, false);
});

test("argument parser defaults to conservative query count and dry-run", () => {
  const args = parseArgs([]);
  assert.equal(args.live, false);
  assert.equal(args.limit, 5);
  assert.deepEqual(args.queries, [...DEFAULT_QUERIES]);
});

test("argument parser bounds query count and result limit", () => {
  assert.throws(() => parseArgs(["--limit", "11"]), /1 to 10/);
  assert.throws(() => parseArgs([
    "--query","a","--query","b","--query","c","--query","d","--query","e","--query","f"
  ]), /At most five/);
});

test("authorized test fixture performs only GET to official search route", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), method: init.method, headers: init.headers });
    return new Response(JSON.stringify({
      results: [{
        slug: "energy-evidence-ledger",
        name: "Energy Evidence Ledger",
        category: "service",
        trust_score: 0.75,
        evaluation_count: 2,
        verification_status: "unverified",
        evidence_state: "insufficient"
      }]
    }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  const report = await runDiscovery({
    fetchImpl,
    queries: ["energy procurement"],
    limit: 3,
    permissionRef: "TEST-FIXTURE-ONLY"
  });

  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, "GET");
  assert.equal(new URL(seen[0].url).origin, API_ORIGIN);
  assert.equal(new URL(seen[0].url).pathname, "/entities/search");
  assert.equal("X-Agent-Key" in seen[0].headers, false);
  assert.equal(report.external_writes, 0);
  assert.equal(report.messages_sent, 0);
  assert.equal(report.searches[0].results[0].evidence_state, "insufficient");
});
