import test from "node:test";
import assert from "node:assert/strict";
import { runPilot } from "./remote-interoperability-assurance.mjs";

function fixture() {
  return {
    pilot_id: "fixture-pilot-001",
    target_origin: "http://127.0.0.1:8787",
    description: "Local mock only",
    cases: [{
      id: "valid-record",
      method: "POST",
      path: "/api/test/records",
      headers: { "content-type": "application/json", "idempotency-key": "fixture-0001" },
      body: { records: [{ id: "synthetic-001", value: "fixture" }] },
      expected: {
        statuses: [201],
        json: [{ path: "accepted", equals: true }],
      },
    }],
  };
}

function approval(overrides = {}) {
  return {
    environment: "nonproduction",
    authorized_by: "Buyer QA representative",
    authorization_reference: "BUYER-TEST-AUTH-001",
    origin: "http://127.0.0.1:8787",
    expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    allowed_paths: ["/api/test/*"],
    max_requests: 10,
    ...overrides,
  };
}

test("dry-run creates BLOCKED cases and sends no request", async () => {
  let calls = 0;
  const result = await runPilot({
    plan: fixture(),
    execute: false,
    token: "not-used",
    fetchImpl: async () => { calls++; throw new Error("must not run"); },
  });
  assert.equal(calls, 0);
  assert.equal(result.verdict, "BLOCKED");
  assert.equal(result.requests_executed, 0);
  assert.equal(result.cases[0].verdict, "BLOCKED");
  assert.match(result.cases[0].runs[0].reasons[0], /dry_run_only/);
});

test("authorized loopback run evaluates response and keeps bearer secret out of output", async () => {
  let calls = 0;
  let sentAuthorization = "";
  const result = await runPilot({
    plan: fixture(),
    approval: approval(),
    execute: true,
    token: "secret-test-token-value",
    fetchImpl: async (url, init) => {
      calls++;
      sentAuthorization = new Headers(init.headers).get("authorization");
      assert.equal(new URL(url).origin, "http://127.0.0.1:8787");
      assert.equal(new URL(url).pathname, "/api/test/records");
      return new Response(JSON.stringify({ accepted: true, count: 1 }), {
        status: 201,
        headers: { "content-type": "application/json", "x-request-id": "req-fixture-1" },
      });
    },
  });
  assert.equal(calls, 1);
  assert.equal(sentAuthorization, "Bearer secret-test-token-value");
  assert.equal(result.verdict, "PASS");
  assert.equal(result.requests_planned, 1);
  assert.equal(result.requests_executed, 1);
  assert.equal(result.cases[0].runs[0].verdict, "PASS");
  assert.equal(JSON.stringify(result).includes("secret-test-token-value"), false);
});

test("rejects an approval whose origin does not match the plan", async () => {
  await assert.rejects(
    runPilot({ plan: fixture(), approval: approval({ origin: "https://different.example" }), execute: true, token: "secret-token" }),
    /approval origin does not match/,
  );
});

test("rejects an expired or wrong-environment approval", async () => {
  await assert.rejects(
    runPilot({ plan: fixture(), approval: approval({ expires_at: "2020-01-01T00:00:00Z" }), execute: true, token: "secret-token" }),
    /expired/,
  );
  await assert.rejects(
    runPilot({ plan: fixture(), approval: approval({ environment: "production" }), execute: true, token: "secret-token" }),
    /nonproduction/,
  );
});

test("rejects unapproved paths, destructive methods, and secret-bearing plan fields", async () => {
  const badPath = fixture();
  badPath.cases[0].path = "/admin/delete";
  await assert.rejects(
    runPilot({ plan: badPath, approval: approval(), execute: true, token: "secret-token" }),
    /outside the buyer-authorized allowlist/,
  );

  const destructive = fixture();
  destructive.cases[0].method = "DELETE";
  await assert.rejects(runPilot({ plan: destructive }), /unsupported method/);

  const withSecret = fixture();
  withSecret.cases[0].body = { api_token: "do-not-put-this-here" };
  await assert.rejects(runPilot({ plan: withSecret }), /sensitive field name/);
});

test("rejects more than 50 request/record entries", async () => {
  const plan = fixture();
  plan.cases[0].repeat = 3;
  plan.cases = Array.from({ length: 17 }, (_, index) => ({
    ...plan.cases[0],
    id: "case-" + index,
    repeat: 3,
  }));
  await assert.rejects(runPilot({ plan }), /planned HTTP requests exceed/);

  const tooManyRecords = fixture();
  tooManyRecords.cases[0].body.records = Array.from({ length: 51 }, (_, index) => ({ id: "synthetic-" + index }));
  await assert.rejects(runPilot({ plan: tooManyRecords }), /more than 50 record entries/);
});

test("reports a failed expected response without promoting it to PASS", async () => {
  const result = await runPilot({
    plan: fixture(),
    approval: approval(),
    execute: true,
    token: "test-token-123",
    fetchImpl: async () => new Response(JSON.stringify({ accepted: false }), { status: 500 }),
  });
  assert.equal(result.verdict, "FAIL");
  assert.equal(result.cases[0].verdict, "FAIL");
  assert.ok(result.cases[0].runs[0].reasons.includes("unexpected_http_status"));
  assert.ok(result.cases[0].runs[0].reasons.includes("json_assertion_failed:accepted"));
});
