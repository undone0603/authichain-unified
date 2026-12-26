import test from "node:test";
import assert from "node:assert/strict";
import {
  createIdentity, createChallenge, verifyChallenge, randomNonce,
  observeCapabilities, signAgreement, verifyMutualAgreement,
  issueGrant, verifyGrant, recordExecution, verifyExecution, verifyFulfillment,
  signFulfillmentDecision, verifyFulfillmentDecision,
} from "./index.mjs";

const alice = createIdentity("did:aha:test:alice");
const bob = createIdentity("did:aha:test:bob");
const verifier = createIdentity("did:aha:test:independent");
const now = 1_800_000_000;

test("mutual challenge-response authenticates both parties and rejects replay", () => {
  const seenA = new Set(), seenB = new Set();
  const ab = createChallenge({ sessionId: "s1", from: alice, to: bob, nonce: randomNonce(), issuedAt: now, expiresAt: now + 60, binding: "https://alice.example/a2a" });
  const ba = createChallenge({ sessionId: "s1", from: bob, to: alice, nonce: randomNonce(), issuedAt: now, expiresAt: now + 60, binding: "https://bob.example/mcp" });
  assert.equal(verifyChallenge(ab, bob, now, seenB).authenticatedSubject, alice.subject);
  assert.equal(verifyChallenge(ba, alice, now, seenA).authenticatedSubject, bob.subject);
  assert.throws(() => verifyChallenge(ab, bob, now, seenB), /replayed nonce/);
  assert.throws(() => verifyChallenge(ab, bob, now + 60, new Set()), /expired/);
});

test("capability observations pin deterministic tool schemas", () => {
  const a = observeCapabilities({ protocol: "MCP", version: "2025-06-18", endpointOrigin: "https://agent.example", tools: [{ name: "lookup", inputSchema: { type: "object", properties: { id: { type: "string" } } } }] });
  const b = observeCapabilities({ protocol: "MCP", version: "2025-06-18", endpointOrigin: "https://agent.example", tools: [{ name: "lookup", inputSchema: { properties: { id: { type: "string" } }, type: "object" } }] });
  assert.equal(a.toolsetDigest, b.toolsetDigest);
  const reversed = observeCapabilities({ protocol: "MCP", version: "2025-06-18", endpointOrigin: "https://agent.example", tools: [{ name: "z" }, { name: "a" }] });
  const ordered = observeCapabilities({ protocol: "MCP", version: "2025-06-18", endpointOrigin: "https://agent.example", tools: [{ name: "a" }, { name: "z" }] });
  assert.equal(reversed.toolsetDigest, ordered.toolsetDigest);
  assert.throws(() => observeCapabilities({ protocol: "MCP", version: "x", endpointOrigin: "http://insecure", tools: [{ name: "x" }] }), /HTTPS/);
});

test("both parties must sign the exact same agreement", () => {
  const agreement = { protocol: "AHA-1", version: "0.1.0-draft", agreementId: "a1", deliverables: ["report"], priceMinor: 0, tools: ["lookup"] };
  const signatures = [signAgreement(agreement, alice), signAgreement(agreement, bob)];
  assert.ok(verifyMutualAgreement(agreement, alice, bob, signatures));
  assert.throws(() => verifyMutualAgreement(agreement, alice, alice, signatures), /distinct identities/);
  assert.throws(() => verifyMutualAgreement({ ...agreement, priceMinor: 1 }, alice, bob, signatures), /mismatched/);
});

test("authorization enforces allowlist, expiry, call limit, revocation and attenuation", () => {
  const parent = { grantId: "p", agreementDigest: "d", actor: "agent-b", target: "service-a", tools: ["lookup", "read"], expiresAt: now + 100, maxCalls: 5 };
  const child = { ...parent, grantId: "c", parentGrantId: "p", tools: ["lookup"], expiresAt: now + 50, maxCalls: 2 };
  const parentSigned = issueGrant(parent, alice);
  const signed = issueGrant(child, alice);
  const context = { issuer: alice, parentGrantSigned: parentSigned, parentIssuer: alice, now, actor: "agent-b", target: "service-a" };
  assert.equal(verifyGrant({ ...context, signedGrant: signed, tool: "lookup" }), true);
  assert.throws(() => verifyGrant({ ...context, signedGrant: signed, tool: "read" }), /not authorized/);
  assert.throws(() => verifyGrant({ ...context, signedGrant: signed, revoked: new Set(["c"]), tool: "lookup" }), /revoked/);
  assert.throws(() => verifyGrant({ ...context, signedGrant: issueGrant({ ...child, tools: ["lookup", "admin"] }, alice), tool: "admin" }), /expands tool scope/);
  const tamperedParent = { ...parentSigned, grant: { ...parent, tools: ["admin"] } };
  assert.throws(() => verifyGrant({ ...context, parentGrantSigned: tamperedParent, signedGrant: signed, tool: "lookup" }), /parent grant digest mismatch/);
  assert.throws(() => verifyGrant({ ...context, revoked: new Set(["p"]), signedGrant: signed, tool: "lookup" }), /parent grant revoked/);
});

test("execution evidence is signed and independently checkable", () => {
  const event = recordExecution({ agreementDigest: "agreement-hash", grantId: "grant-1", actor: bob.subject, tool: "lookup", schemaDigest: "schema-hash", request: { id: "x" }, response: { ok: true }, timestamp: now }, bob);
  assert.equal(verifyExecution(event, bob), true);
  assert.throws(() => verifyExecution({ ...event, event: { ...event.event, actor: "spoofed" } }, bob), /digest mismatch/);
});

test("fulfillment requires an independent verifier and complete criterion evidence", () => {
  const criteria = [{ id: "delivery" }, { id: "quality" }];
  const evidence = [
    { criterionId: "delivery", agreementDigest: "a", artifactDigest: "sha256:1", passed: true },
    { criterionId: "quality", agreementDigest: "a", artifactDigest: "sha256:2", passed: true },
  ];
  assert.throws(() => verifyFulfillment({ agreementDigest: "a", requiredCriteria: criteria, evidence, verifier: bob, providerSubject: bob.subject }), /cannot independently/);
  const decision = verifyFulfillment({ agreementDigest: "a", requiredCriteria: criteria, evidence, verifier, providerSubject: bob.subject });
  assert.equal(decision.status, "ACCEPTED");
  const signed = signFulfillmentDecision(decision, verifier);
  assert.equal(verifyFulfillmentDecision(signed, verifier), true);
  assert.equal(verifyFulfillment({ agreementDigest: "a", requiredCriteria: criteria, evidence: evidence.slice(0, 1), verifier, providerSubject: bob.subject }).status, "HOLD");
});
