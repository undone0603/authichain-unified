import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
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


function b64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function b64url(bytes: Uint8Array): string {
  return b64(bytes).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const object = value as Record<string, unknown>;
  return "{" + Object.keys(object).sort().map(key => JSON.stringify(key) + ":" + canonical(object[key])).join(",") + "}";
}
async function keyPair() {
  return crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
}
async function publicB64(key: CryptoKey) {
  return b64(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
}
async function sign(payload: Record<string, unknown>, privateKey: CryptoKey) {
  const header = b64url(new TextEncoder().encode(canonical({ alg: "EdDSA", typ: "JWT" })));
  const body = b64url(new TextEncoder().encode(canonical(payload)));
  const input = header + "." + body;
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, new TextEncoder().encode(input));
  return input + "." + b64url(new Uint8Array(signature));
}

test("end-to-end Ed25519 JWS chain verifies owner envelope, owner attestation, and AgentZ request", async () => {
  const { verifySignedRequestChain } = await import("./index.ts");
  const owner = await keyPair();
  const agent = await keyPair();
  const ownerPublic = await publicB64(owner.publicKey);
  const agentPublic = await publicB64(agent.publicKey);
  const envelope = {
    schema_version: "2.0.0",
    task_id: "task-jws-positive",
    delegation_jti: "standing-jti",
    replay_guard: { jti: "task-jti", nonce: "task-nonce", single_use: true },
    requesting_principal: { subject: "did:key:owner", audience: "authichain-si-broker" },
    executing_agent: { subject: "did:key:agentz", audience: "authichain-si-broker" },
  };
  const attestation = {
    iss: "authichain-owner", sub: "did:key:agentz", aud: "authichain-si-broker",
    public_key_ed25519_b64: agentPublic, jti: "attestation-jti",
  };
  const request = { sub: "did:key:agentz", aud: "authichain-si-broker", task_id: "task-jws-positive", grant_jti: "task-jti", grant_nonce: "task-nonce", delegation_jti: "standing-jti", jti: "request-jti" };
  const [envelopeJws, attestationJws, requestJws] = await Promise.all([
    sign(envelope, owner.privateKey), sign(attestation, owner.privateKey), sign(request, agent.privateKey),
  ]);
  const verified = await verifySignedRequestChain(envelopeJws, attestationJws, requestJws, ownerPublic);
  assert.equal(verified.envelope.task_id, envelope.task_id);
  assert.equal(verified.attestation.public_key_ed25519_b64, agentPublic);
  assert.equal(verified.agentRequest.jti, request.jti);
});

test("end-to-end JWS chain rejects an AgentZ request signed by a different key", async () => {
  const { verifySignedRequestChain } = await import("./index.ts");
  const owner = await keyPair();
  const agent = await keyPair();
  const impostor = await keyPair();
  const ownerPublic = await publicB64(owner.publicKey);
  const attestation = {
    iss: "authichain-owner", sub: "did:key:agentz", aud: "authichain-si-broker",
    public_key_ed25519_b64: await publicB64(agent.publicKey), jti: "attestation-jti",
  };
  const envelope = { schema_version: "2.0.0", task_id: "task-jws-negative", delegation_jti: "standing-jti",
    replay_guard: { jti: "task-jti", nonce: "task-nonce", single_use: true }, requesting_principal: { subject: "did:key:owner" }, executing_agent: { subject: "did:key:agentz", audience: "authichain-si-broker" } };
  // Fully valid request (matching audience and bindings): the signing key is
  // the only difference between the accepted and the rejected copy.
  const request = { sub: "did:key:agentz", aud: "authichain-si-broker", task_id: "task-jws-negative", grant_jti: "task-jti", grant_nonce: "task-nonce", delegation_jti: "standing-jti", jti: "request-jti" };
  const [e, a, genuine, forged] = await Promise.all([
    sign(envelope, owner.privateKey), sign(attestation, owner.privateKey),
    sign(request, agent.privateKey), sign(request, impostor.privateKey),
  ]);
  const accepted = await verifySignedRequestChain(e, a, genuine, ownerPublic);
  assert.equal(accepted.agentRequest.jti, request.jti);
  await assert.rejects(() => verifySignedRequestChain(e, a, forged, ownerPublic), /JWS signature invalid/);
});

test("standing delegation is independently owner-signed, scoped, and time-bounded", async () => {
  const { verifyStandingDelegation } = await import("./index.ts");
  const owner = await keyPair();
  const ownerPublic = await publicB64(owner.publicKey);
  const now = Date.now();
  const delegation = {
    schema_version: "authichain-si-standing-delegation/1",
    iss: "authichain-owner", aud: "authichain-si-broker", jti: "standing-delegation-1",
    delegator: { subject: "did:key:owner" }, delegate: { subject: "did:key:agentz" },
    scope: ["github.read_public_probe|github:undone0603/authichain-unified|read"],
    spend_limit_usd: 0, nbf: Math.floor((now - 1000) / 1000), exp: Math.floor((now + 3600000) / 1000),
  };
  const token = await sign(delegation, owner.privateKey);
  const verified = await verifyStandingDelegation(token, ownerPublic, now);
  assert.equal(verified.jti, delegation.jti);
  assert.equal(verified.spend_limit_usd, 0);
  const expired = await sign({ ...delegation, exp: Math.floor((now - 1000) / 1000) }, owner.privateKey);
  await assert.rejects(() => verifyStandingDelegation(expired, ownerPublic, now));
  const wrongIssuer = await sign({ ...delegation, iss: "agentz" }, owner.privateKey);
  await assert.rejects(() => verifyStandingDelegation(wrongIssuer, ownerPublic, now));
});


test("task-grant and AgentZ request JTIs are atomically single-use", async () => {
  const { consumeTaskAndRequestNonces } = await import("./index.ts");
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE si_execution_nonces (jti TEXT PRIMARY KEY, task_id TEXT NOT NULL, action_digest TEXT NOT NULL, consumed_at TEXT NOT NULL, expires_at TEXT NOT NULL)");
  const db = {
    prepare(sql: string) {
      return { bind(...values: unknown[]) {
        return { async run() {
          const result = sqlite.prepare(sql).run(...values as any[]);
          return { success: true, meta: { changes: Number(result.changes) } };
        } };
      } };
    },
  };
  const args = ["task-jti-1", "request-jti-1", "task-1", "sha256:" + "a".repeat(64),
    "2026-12-22T00:00:00.000Z", "2026-12-23T00:00:00.000Z"] as const;
  assert.equal(await consumeTaskAndRequestNonces(db, args[0], args[1], args[2], args[3], args[4], args[5]), true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM si_execution_nonces").get().n, 2);
  assert.equal(await consumeTaskAndRequestNonces(db, args[0], "fresh-request-jti", args[2], args[3], args[4], args[5]), false,
    "same task grant cannot be replayed with a new request JTI");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM si_execution_nonces").get().n, 2);
  assert.equal(await consumeTaskAndRequestNonces(db, "fresh-task-jti", args[1], "task-2", args[3], args[4], args[5]), false,
    "same request JTI cannot be replayed with a new task grant");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM si_execution_nonces").get().n, 2);
  sqlite.close();
});


test("signed JWS chain rejects a task-grant nonce or audience mismatch", async () => {
  const { verifySignedRequestChain } = await import("./index.ts");
  const owner = await keyPair();
  const agent = await keyPair();
  const ownerPublic = await publicB64(owner.publicKey);
  const envelope = { schema_version: "2.0.0", task_id: "task-jws-binding",
    delegation_jti: "delegation-jti", replay_guard: { jti: "task-jti", nonce: "owner-nonce", single_use: true },
    executing_agent: { subject: "did:key:agentz", audience: "authichain-si-broker" } };
  const attestation = { iss: "authichain-owner", sub: "did:key:agentz", aud: "authichain-si-broker",
    public_key_ed25519_b64: await publicB64(agent.publicKey), jti: "attestation-jti" };
  const request = { sub: "did:key:agentz", aud: "wrong-audience", task_id: "task-jws-binding",
    grant_jti: "task-jti", grant_nonce: "wrong-nonce", delegation_jti: "delegation-jti" };
  const [e, a, r] = await Promise.all([
    sign(envelope, owner.privateKey), sign(attestation, owner.privateKey), sign(request, agent.privateKey),
  ]);
  await assert.rejects(() => verifySignedRequestChain(e, a, r, ownerPublic));
});


test("standing delegation must exactly bind the task principal, audience, scope, expiry, and spend", async () => {
  const { matchesStandingDelegation } = await import("./index.ts");
  const delegation = {
    jti: "standing-jti", aud: "authichain-si-broker",
    delegator: { subject: "did:key:owner" }, delegate: { subject: "did:key:agentz" },
    scope: ["github.read_public_probe|github:undone0603/authichain-unified|read"],
    spend_limit_usd: 0, exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const envelope = {
    delegation_jti: "standing-jti",
    requesting_principal: { subject: "did:key:owner" },
    executing_agent: { subject: "did:key:agentz", audience: "authichain-si-broker" },
    expires_at: new Date((delegation.exp - 60) * 1000).toISOString(),
    spend_limit_usd: 0,
  };
  assert.equal(matchesStandingDelegation(delegation, envelope,
    "github.read_public_probe", "github:undone0603/authichain-unified", "read"), true);
  assert.equal(matchesStandingDelegation({ ...delegation, scope: ["github.write|*|write"] }, envelope,
    "github.read_public_probe", "github:undone0603/authichain-unified", "read"), false);
  assert.equal(matchesStandingDelegation({ ...delegation, delegate: { subject: "did:key:other" } }, envelope,
    "github.read_public_probe", "github:undone0603/authichain-unified", "read"), false);
  assert.equal(matchesStandingDelegation({ ...delegation, spend_limit_usd: 0.01 }, envelope,
    "github.read_public_probe", "github:undone0603/authichain-unified", "read"), true);
  assert.equal(matchesStandingDelegation(delegation, { ...envelope, spend_limit_usd: 0.01 },
    "github.read_public_probe", "github:undone0603/authichain-unified", "read"), false);
  assert.equal(matchesStandingDelegation({ ...delegation, exp: Math.floor(Date.now() / 1000) - 1 }, envelope,
    "github.read_public_probe", "github:undone0603/authichain-unified", "read"), false);
});
