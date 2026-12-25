import { test } from "node:test";
import assert from "node:assert/strict";
import app from "./index.ts";

const baseEnv = {
  OPENCLAW_GATEWAY_URL: "",
  OPENCLAW_API_KEY: "openclaw-caller",
  AGENTZ_API_URL: "https://agentz.authichain.com",
  AGENTZ_BRIDGE_API_KEY: "bridge-caller-only",
  AGENTZ_API_KEY: "legacy-master-must-be-ignored",
  AGENTZ_API_READ_KEY: "read-scope-only",
  AGENTZ_API_RUN_KEY: "run-scope-only",
  CF_ACCESS_CLIENT_ID: "",
  CF_ACCESS_CLIENT_SECRET: "",
  OPENCLAW_API_VERSION: "v1",
  AGENTZ_TIMEOUT_MS: "4000",
};

async function withFetch(
  stub: typeof fetch,
  action: () => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    await action();
  } finally {
    globalThis.fetch = original;
  }
}

test("legacy AGENTZ_API_KEY cannot authenticate to the Claw bridge", async () => {
  let calls = 0;
  await withFetch(async () => {
    calls++;
    throw new Error("the legacy key must never reach AgentZ");
  }, async () => {
    const legacyOnly = {
      ...baseEnv,
      AGENTZ_BRIDGE_API_KEY: "",
    };
    const response = await app.request("/agents", {
      headers: { Authorization: "Bearer legacy-master-must-be-ignored" },
    }, legacyOnly as any);
    assert.equal(response.status, 401);
    assert.equal(calls, 0);
  });
});

test("AgentZ list endpoints use only the read-scoped upstream token", async () => {
  await withFetch(async (_input, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Authorization"), "Bearer read-scope-only");
    return new Response(JSON.stringify({ agents: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }, async () => {
    const response = await app.request("/agents", {
      headers: { Authorization: "Bearer bridge-caller-only" },
    }, baseEnv as any);
    assert.equal(response.status, 200);
  });
});

test("AgentZ workflow dispatch uses only the run-scoped upstream token", async () => {
  let calls = 0;
  await withFetch(async (_input, init) => {
    calls++;
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Authorization"), "Bearer run-scope-only");
    assert.equal(init?.method, "POST");
    return new Response(JSON.stringify({ status: "blocked", notes: "containment halt" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }, async () => {
    const response = await app.request("/command", {
      method: "POST",
      headers: {
        Authorization: "Bearer bridge-caller-only",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ command: "run launch_governor" }),
    }, baseEnv as any);
    assert.equal(response.status, 200);
    assert.equal(calls, 1);
  });
});

test("legacy bridge key is never used as an upstream read or run fallback", async () => {
  let calls = 0;
  await withFetch(async () => {
    calls++;
    throw new Error("must not call AgentZ without a scoped token");
  }, async () => {
    const noRead = { ...baseEnv, AGENTZ_API_READ_KEY: "" };
    const readResponse = await app.request("/agents", {
      headers: { Authorization: "Bearer bridge-caller-only" },
    }, noRead as any);
    assert.equal(readResponse.status, 200);
    assert.equal(calls, 0);

    const noRun = { ...baseEnv, AGENTZ_API_RUN_KEY: "" };
    const runResponse = await app.request("/command", {
      method: "POST",
      headers: {
        Authorization: "Bearer bridge-caller-only",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ command: "run launch_governor" }),
    }, noRun as any);
    assert.equal(runResponse.status, 200);
    assert.equal(calls, 0);
  });
});
