import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const vector = JSON.parse(readFileSync(
  new URL("../../../tests/fixtures/si_remote_broker_conformance_v1.json", import.meta.url),
  "utf8",
));

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const object = value as Record<string, unknown>;
  return "{" + Object.keys(object).sort().map(
    key => JSON.stringify(key) + ":" + canonical(object[key])
  ).join(",") + "}";
}

function digest(value: unknown): string {
  return "sha256:" + createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

test("Worker and AgentZ consume the same action-digest vector", () => {
  const request = vector.agent_request;
  const requestDigest = digest(request.request_payload);
  const action = {
    task_id: request.task_id,
    operation: request.operation,
    target: request.target,
    mode: request.mode,
    request_digest: requestDigest,
  };
  assert.equal(Object.keys(action).sort().join(","), "mode,operation,request_digest,target,task_id");
  assert.equal(digest(request.request_payload), vector.expected_digests.request_digest);
  assert.equal(digest(action), vector.expected_digests.action_digest);
});

test("Worker vector binds owner grant JTI and nonce", () => {
  assert.equal(vector.agent_request.grant_jti, vector.owner_envelope.replay_guard.jti);
  assert.equal(vector.agent_request.grant_nonce, vector.owner_envelope.replay_guard.nonce);
  assert.equal(vector.agent_request.delegation_jti, vector.owner_envelope.delegation_jti);
  assert.notEqual(vector.agent_request.jti, vector.owner_envelope.replay_guard.jti);
  assert.equal(vector.standing_delegation.jti, vector.owner_envelope.delegation_jti);
  assert.equal(vector.owner_envelope.replay_guard.single_use, true);
});

test("action mutations alter the canonical action digest", () => {
  const request = vector.agent_request;
  const base = {
    task_id: request.task_id,
    operation: request.operation,
    target: request.target,
    mode: request.mode,
    request_digest: digest(request.request_payload),
  };
  for (const [field, value] of [
    ["task_id", "task-conformance-002"],
    ["operation", "github.write"],
    ["target", "github:other/repo"],
    ["mode", "write"],
  ]) {
    assert.notEqual(digest(base), digest({ ...base, [field]: value }));
  }
});
