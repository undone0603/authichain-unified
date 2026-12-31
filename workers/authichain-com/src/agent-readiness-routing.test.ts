/**
 * The agent-readiness discovery documents are reachable through the worker's
 * real fetch handler on authichain.com (nothing earlier in index.ts swallows
 * them), and a made-up sibling path still 404s (no catch-all).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "./index.ts";

type Env = Parameters<typeof worker.fetch>[1];
const ENV = {
  APP_WORKER: { fetch: async () => new Response("app", { status: 404 }) },
} as unknown as Env;

const get = (path: string) =>
  worker.fetch(new Request(`https://authichain.com${path}`), ENV);

test("discovery documents are served by the worker", async () => {
  const cases: Array<[string, RegExp]> = [
    ["/.well-known/api-catalog", /^application\/linkset\+json/],
    ["/apis.yml", /^application\/yaml/],
    ["/apis.json", /^application\/json/],
    ["/.well-known/apis.json", /^application\/json/],
    ["/.well-known/api-onboarding", /^application\/json/],
    ["/problems", /^application\/json/],
    ["/problems/idempotency_key_reused", /^application\/json/],
    ["/.well-known/mcp/server-card.json", /mcp-server-card\+json/],
  ];
  for (const [path, ct] of cases) {
    const res = await get(path);
    assert.equal(res.status, 200, `${path} should be 200`);
    assert.match(res.headers.get("content-type") ?? "", ct, path);
  }
});

test("a made-up well-known path is still a 404", async () => {
  const res = await get("/.well-known/apis-io-negative-control-7f3a");
  assert.equal(res.status, 404);
});

test("llms.txt points agents at the api-catalog and apis.yml", async () => {
  const body = await (await get("/llms.txt")).text();
  assert.match(body, /\/\.well-known\/api-catalog/);
  assert.match(body, /\/apis\.yml/);
  assert.match(body, /\/agents\.md/);
});

test("agent-card.json exposes Founder Stewardship, /agents.md, and GET-vs-POST disambiguation", async () => {
  const res = await get("/.well-known/agent-card.json");
  assert.equal(res.status, 200);
  const card = (await res.json()) as {
    agentsMdUrl: string;
    founderStewardship: { name: string };
    endpointDisambiguation: { authichain: { mcpUrl: string } };
  };
  assert.equal(card.agentsMdUrl, "https://authichain.com/agents.md");
  assert.equal(card.founderStewardship.name, "Zachary Kietzman");
  assert.equal(
    card.endpointDisambiguation.authichain.mcpUrl,
    "https://authichain.com/mcp"
  );
  const agentsRes = await get("/agents.md");
  assert.equal(agentsRes.status, 200);
});
