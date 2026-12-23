import test from "node:test";
import assert from "node:assert/strict";
import {
  ExecutionBroker,
  evaluateTaskPolicy,
  validateTaskEnvelope,
} from "./execution.mjs";

const NOW = Date.parse("2026-12-22T20:00:00.000Z");
const envelope = () => ({
  schema_version: "1.0.0",
  task_id: "task-0000001",
  objective: "Read one public repository file",
  domain: "repository-audit",
  requesting_principal: { issuer: "https://authichain.com", subject: "owner:1", audience: "agentz" },
  executing_agent: { issuer: "https://authichain.com", subject: "agentz:worker", audience: "execution-broker" },
  issued_at: new Date(NOW - 60_000).toISOString(),
  expires_at: new Date(NOW + 60_000).toISOString(),
  permitted_actions: [{ operation: "read_file", target: "repo://owner/project/path", mode: "read" }],
  spend_limit_usd: 0,
  payment_authorized: false,
  human_approval: { required: false, approval_scope: [] },
  evidence_requirements: [{ claim: "file content", evidence_type: "source_record", minimum_sources: 1 }],
  output_contract: { format: "json", required_fields: ["content"] },
  replay_guard: { jti: "replay-0000001", single_use: true },
});

const request = () => ({
  operation: "read_file",
  target: "repo://owner/project/path",
  mode: "read",
  spend_usd: 0,
});

const authorities = (overrides = {}) => ({
  now: NOW,
  policyVersion: "test-policy-1",
  verifyPrincipal: async () => true,
  verifyExecutingAgent: async () => true,
  verifyDelegation: async () => true,
  checkRevocation: async () => false,
  checkApproval: async () => true,
  consumeReplay: async () => true,
  appendAudit: async () => true,
  ...overrides,
});

test("valid envelope passes structural validation", () => {
  assert.deepEqual(validateTaskEnvelope(envelope(), { now: NOW }), []);
});

test("expired envelope is denied", async () => {
  const e = envelope();
  e.expires_at = new Date(NOW - 1).toISOString();
  const result = await evaluateTaskPolicy(e, request(), authorities());
  assert.equal(result.decision, "DENY");
  assert.ok(result.reason_codes.includes("task_expired"));
});

test("wrong target or operation is denied", async () => {
  const result = await evaluateTaskPolicy(envelope(), { ...request(), target: "repo://other/path" }, authorities());
  assert.equal(result.decision, "DENY");
  assert.ok(result.reason_codes.includes("action_not_in_envelope"));
});

test("missing authoritative identity callback produces HOLD", async () => {
  const services = authorities();
  delete services.verifyPrincipal;
  const result = await evaluateTaskPolicy(envelope(), request(), services);
  assert.equal(result.decision, "HOLD");
});

test("positive spend is denied when payment is not authorized", async () => {
  const result = await evaluateTaskPolicy(envelope(), { ...request(), spend_usd: 0.01 }, authorities());
  assert.equal(result.decision, "DENY");
  assert.ok(result.reason_codes.includes("spend_limit_exceeded"));
});

test("write action requires human approval even if envelope omits it", async () => {
  const e = envelope();
  e.permitted_actions[0].mode = "write";
  const result = await evaluateTaskPolicy(e, { ...request(), mode: "write" }, authorities({
    checkApproval: async () => null,
  }));
  assert.equal(result.decision, "HOLD");
  assert.ok(result.reason_codes.includes("human_approval_missing"));
});

test("replay denial prevents handler invocation", async () => {
  let invoked = false;
  const broker = new ExecutionBroker({
    handlers: new Map([["read_file", async () => { invoked = true; return { ok: true }; }]]),
    services: authorities({ consumeReplay: async () => false }),
  });
  const result = await broker.dispatch(envelope(), request(), {});
  assert.equal(result.status, "DENY");
  assert.equal(invoked, false);
});

test("missing durable replay or audit adapter prevents handler invocation", async () => {
  let invoked = false;
  const services = authorities();
  delete services.consumeReplay;
  const broker = new ExecutionBroker({
    handlers: new Map([["read_file", async () => { invoked = true; }]]),
    services,
  });
  const result = await broker.dispatch(envelope(), request(), {});
  assert.equal(result.status, "HOLD");
  assert.equal(invoked, false);
});

test("intent receipt must commit before handler invocation", async () => {
  let invoked = false;
  const broker = new ExecutionBroker({
    handlers: new Map([["read_file", async () => { invoked = true; }]]),
    services: authorities({ appendAudit: async (event) => event !== "execution_intent_committed" }),
  });
  const result = await broker.dispatch(envelope(), request(), {});
  assert.equal(result.status, "HOLD");
  assert.ok(result.decision.reason_codes.includes("intent_receipt_not_committed"));
  assert.equal(invoked, false);
});

test("authorized read executes through trusted handler and emits receipt", async () => {
  const events = [];
  const broker = new ExecutionBroker({
    handlers: new Map([["read_file", async () => ({ content: "fixture" })]]),
    services: authorities({ appendAudit: async (event) => { events.push(event); return true; } }),
  });
  const result = await broker.dispatch(envelope(), request(), {});
  assert.equal(result.status, "EXECUTED");
  assert.equal(result.receipt.appraisal, "NOT_APPRAISED");
  assert.deepEqual(events, ["execution_intent_committed", "execution_completed"]);
});
