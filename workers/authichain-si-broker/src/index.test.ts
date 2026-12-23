import assert from "node:assert/strict";
import test from "node:test";
import broker from "./index.ts";

const db = {
  prepare() {
    return {
      bind() { return this; },
      async first() { return null; },
      async run() { return { success: true, meta: { changes: 1 } }; },
    };
  },
};

test("broker rejects missing service authentication before reading task data", async () => {
  const response = await broker.fetch(
    new Request("https://broker.test/v1/authorize", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }),
    { SI_DB: db, SI_SERVICE_TOKEN: "configured" },
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "SERVICE_AUTH_REQUIRED");
});

test("broker holds when the pinned owner trust root is not configured", async () => {
  const response = await broker.fetch(
    new Request("https://broker.test/v1/authorize", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer configured",
      },
      body: JSON.stringify({}),
    }),
    { SI_DB: db, SI_SERVICE_TOKEN: "configured" },
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "OWNER_TRUST_ROOT_NOT_CONFIGURED");
});

test("broker exposes no read or mutation endpoint through GET", async () => {
  const response = await broker.fetch(
    new Request("https://broker.test/v1/authorize", {
      method: "GET",
      headers: { authorization: "Bearer configured" },
    }),
    { SI_DB: db, SI_SERVICE_TOKEN: "configured" },
  );
  assert.equal(response.status, 405);
});
