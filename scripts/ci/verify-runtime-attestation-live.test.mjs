import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateEndpoint,
  assertAttestationResult,
  inspectLive,
} from "./verify-runtime-attestation-live.mjs";

const SHA = "a".repeat(40);
const URL = "https://authichain.com/api/internal/runtime-db-attestation";
const TOKEN = "t".repeat(40);
const IDENTITY = "sha256:" + "b".repeat(20);

function attestation(overrides = {}) {
  return {
    verified: true,
    deployedVersion: SHA,
    checkedAt: new Date().toISOString(),
    connections: {
      databaseUrl: {
        path: "postgres-js:getDb",
        identity: IDENTITY,
        verified: true,
      },
      webhookSupabase: {
        path: "stripe-webhook:supabase-js",
        identity: IDENTITY,
        verified: true,
      },
    },
    ...overrides,
  };
}

test("only AuthiChain hosts can be used for protected runtime attestation", () => {
  assert.equal(validateEndpoint(URL), URL);
  assert.equal(
    validateEndpoint(
      "https://app.authichain.com/api/internal/runtime-db-attestation"
    ),
    "https://app.authichain.com/api/internal/runtime-db-attestation"
  );
  for (const bad of [
    "http://authichain.com/api/internal/runtime-db-attestation",
    "https://qron.space/api/internal/runtime-db-attestation",
    "https://authichain.com/api/internal/runtime-db-attestation?token=x",
    "https://user:pass@authichain.com/api/internal/runtime-db-attestation",
    "https://authichain.com:444/api/internal/runtime-db-attestation",
  ]) {
    assert.throws(() => validateEndpoint(bad));
  }
});

test("attestation requires exact deployment and matching independent DB fingerprints", () => {
  assert.equal(assertAttestationResult(attestation(), SHA), true);
  assert.throws(() => assertAttestationResult(attestation(), "c".repeat(40)));
  assert.throws(() =>
    assertAttestationResult(
      attestation({
        connections: {
          databaseUrl: {
            path: "postgres-js:getDb",
            identity: IDENTITY,
            verified: true,
          },
          webhookSupabase: {
            path: "stripe-webhook:supabase-js",
            identity: "sha256:" + "c".repeat(20),
            verified: true,
          },
        },
      }),
      SHA
    )
  );
});

test("live gate first requires anonymous 401, then authenticated 200", async () => {
  const calls = [];
  const fetchImpl = async (_url, options = {}) => {
    calls.push(options);
    if (calls.length === 1) return new Response('{"verified":false}', { status: 401 });
    return new Response(JSON.stringify(attestation()), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  assert.equal(await inspectLive({ url: URL, token: TOKEN, sha: SHA, fetchImpl }), true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.equal(calls[1].headers.Authorization, "Bearer " + TOKEN);
});

test("live gate fails closed if anonymous access is not rejected", async () => {
  for (const status of [200, 403, 503]) {
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      return new Response("{}", { status });
    };
    await assert.rejects(
      inspectLive({ url: URL, token: TOKEN, sha: SHA, fetchImpl }),
      /anonymous runtime attestation did not return 401/
    );
    assert.equal(calls, 1);
  }
});

test("live gate fails closed when server credential does not attest", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return calls === 1
      ? new Response("{}", { status: 401 })
      : new Response("{}", { status: 503 });
  };
  await assert.rejects(
    inspectLive({ url: URL, token: TOKEN, sha: SHA, fetchImpl }),
    /authenticated runtime attestation did not return 200/
  );
  assert.equal(calls, 2);
});
