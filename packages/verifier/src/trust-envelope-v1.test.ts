// @vitest-environment node
import { describe, expect, it } from "vitest";
import { exportJWK, generateKeyPair, calculateJwkThumbprint, CompactSign } from "jose";
import {
  canonicalizeTrustJson, TRUST_ENVELOPE_V1_SCHEMA, TRUST_ENVELOPE_V1_TYP,
  validateTrustEnvelopeV1, verifyTrustEnvelopeV1,
} from "./trust-envelope-v1";
import type { TrustEnvelopeVerifierOptions } from "./trust-envelope-v1";

const now = Date.parse("2026-12-22T12:00:00.000Z");
const bytes = new TextEncoder().encode("evidence artifact");
const hex = (input: Uint8Array) => Array.from(input, b => b.toString(16).padStart(2, "0")).join("");

async function fixture(overrides: Record<string, unknown> = {}) {
  const { privateKey, publicKey } = await generateKeyPair("Ed25519");
  const jwk = await exportJWK(publicKey);
  const kid = await calculateJwkThumbprint(jwk);
  const payload: Record<string, unknown> = {
    schema: TRUST_ENVELOPE_V1_SCHEMA,
    envelope_id: "urn:uuid:11111111-1111-4111-8111-111111111111",
    created_at: "2026-12-22T11:00:00.000Z",
    issuer: { id: "https://issuer.example", name: "Issuer" },
    subject: { id: "agent:demo", type: "agent" },
    purpose: "bounded interoperability test",
    audience: ["https://verifier.example"],
    authority: { principal: { id: "https://issuer.example" }, scopes: ["mcp:tools/read"], decision: "authorized" },
    execution: { state: "observed", events: [{ event_id: "evt-1", kind: "tool-call", observed_at: "2026-12-22T11:01:00.000Z" }] },
    evidence: [{ evidence_id: "ev-1", kind: "trace", digest: "sha-256:" + hex(await crypto.subtle.digest("SHA-256", bytes)), captured_at: "2026-12-22T11:02:00.000Z", source: { id: "runtime-1", type: "runtime" } }],
    appraisal: { state: "verified", verifier: { id: "https://independent.example" }, checks: [{ check_id: "trace-integrity", result: "pass", basis: ["ev-1"] }] },
    lifecycle: { registry: "https://registry.example/status" },
    ...overrides,
  };
  const signing = new TextEncoder().encode(canonicalizeTrustJson(payload));
  const jws = await new CompactSign(signing).setProtectedHeader({ alg: "EdDSA", kid, typ: TRUST_ENVELOPE_V1_TYP }).sign(privateKey);
  const envelope = { ...payload, proof: { type: "JsonWebSignature2020", algorithm: "EdDSA", key_id: kid, jws } };
  return { envelope, jwk: { ...jwk, kid } };
}
function options(jwk: Record<string, unknown>, extra: Partial<TrustEnvelopeVerifierOptions> = {}) {
  return {
    expectedAudience: "https://verifier.example",
    now,
    resolveIssuerKey: async () => jwk,
    resolveLifecycle: async () => "active" as const,
    loadEvidence: async () => bytes,
    ...extra,
  };
}

describe("Trust Envelope v1 independent verifier", () => {
  it("passes a valid signed envelope with independently appraised, digest-matching evidence", async () => {
    const f = await fixture();
    const result = await verifyTrustEnvelopeV1(f.envelope, options(f.jwk));
    expect(result.decision).toBe("PASS");
    expect(result.gates.every(g => g.result === "pass")).toBe(true);
  });

  it("rejects tampered payload after signature", async () => {
    const f = await fixture();
    const altered = structuredClone(f.envelope) as any;
    altered.subject.id = "agent:tampered";
    expect((await verifyTrustEnvelopeV1(altered, options(f.jwk))).decision).toBe("FAIL");
  });

  it("rejects wrong audience", async () => {
    const f = await fixture({ audience: ["https://other.example"] });
    expect((await verifyTrustEnvelopeV1(f.envelope, options(f.jwk))).decision).toBe("FAIL");
  });

  it("rejects issuer self-appraisal", async () => {
    const f = await fixture({ appraisal: { state: "verified", verifier: { id: "https://issuer.example" }, checks: [] } });
    const result = await verifyTrustEnvelopeV1(f.envelope, options(f.jwk));
    expect(result.decision).toBe("FAIL");
    expect(result.reasons.join(" ")).toMatch(/self-certify/);
  });

  it("holds when issuer key is unknown", async () => {
    const f = await fixture();
    const result = await verifyTrustEnvelopeV1(f.envelope, options(f.jwk, { resolveIssuerKey: async () => null }));
    expect(result.decision).toBe("HOLD");
  });

  it("rejects a different issuer key", async () => {
    const f = await fixture();
    const { publicKey: otherPublicKey } = await generateKeyPair("Ed25519");
    const otherJwk = await exportJWK(otherPublicKey);
    const result = await verifyTrustEnvelopeV1(f.envelope, options(otherJwk));
    expect(result.decision).toBe("FAIL");
  });

  it("fails closed on revoked, superseded, and expired lifecycle states", async () => {
    const f = await fixture();
    for (const state of ["revoked", "superseded", "expired"] as const) {
      const result = await verifyTrustEnvelopeV1(f.envelope, options(f.jwk, { resolveLifecycle: async () => state }));
      expect(result.decision).toBe("FAIL");
    }
  });

  it("holds when lifecycle registry is unavailable", async () => {
    const f = await fixture();
    const result = await verifyTrustEnvelopeV1(f.envelope, options(f.jwk, { resolveLifecycle: async () => "unavailable" }));
    expect(result.decision).toBe("HOLD");
  });

  it("rejects evidence digest mismatch", async () => {
    const f = await fixture();
    const result = await verifyTrustEnvelopeV1(f.envelope, options(f.jwk, { loadEvidence: async () => new TextEncoder().encode("different bytes") }));
    expect(result.decision).toBe("FAIL");
  });

  it("holds when evidence bytes are unavailable", async () => {
    const f = await fixture();
    const result = await verifyTrustEnvelopeV1(f.envelope, options(f.jwk, { loadEvidence: async () => null }));
    expect(result.decision).toBe("HOLD");
  });

  it("rejects explicit denial and holds unknown authority", async () => {
    const denied = await fixture({ authority: { principal: { id: "https://issuer.example" }, scopes: [], decision: "denied" } });
    expect((await verifyTrustEnvelopeV1(denied.envelope, options(denied.jwk))).decision).toBe("FAIL");
    const unknown = await fixture({ authority: { principal: { id: "https://issuer.example" }, scopes: [], decision: "not-established" } });
    expect((await verifyTrustEnvelopeV1(unknown.envelope, options(unknown.jwk))).decision).toBe("HOLD");
  });

  it("rejects revoked or expired delegation", async () => {
    const grant = { delegator: "https://issuer.example", delegate: "https://agent.example", scopes: ["mcp:tools/read"], issued_at: "2026-12-22T10:00:00Z", expires_at: "2026-12-22T11:30:00Z" };
    const f = await fixture({ authority: { principal: { id: "https://agent.example" }, scopes: ["mcp:tools/read"], decision: "authorized", delegation_chain: [grant] } });
    const expired = await verifyTrustEnvelopeV1(f.envelope, options(f.jwk));
    expect(expired.decision).toBe("FAIL");
    const revoked = await fixture({ authority: { principal: { id: "https://agent.example" }, scopes: ["mcp:tools/read"], decision: "authorized", delegation_chain: [{ ...grant, expires_at: "2026-12-23T11:30:00Z" }] } });
    const revokedResult = await verifyTrustEnvelopeV1(revoked.envelope, options(revoked.jwk, { resolveDelegation: async () => "revoked" }));
    expect(revokedResult.decision).toBe("FAIL");
  });

  it("holds when a delegation status cannot be established", async () => {
    const grant = { delegator: "https://issuer.example", delegate: "https://agent.example", scopes: ["mcp:tools/read"], issued_at: "2026-12-22T10:00:00Z", expires_at: "2026-12-23T11:30:00Z" };
    const f = await fixture({ authority: { principal: { id: "https://agent.example" }, scopes: ["mcp:tools/read"], decision: "authorized", delegation_chain: [grant] } });
    const result = await verifyTrustEnvelopeV1(f.envelope, options(f.jwk, { resolveDelegation: async () => "unknown" }));
    expect(result.decision).toBe("HOLD");
    expect(result.reasons.join(" ")).toMatch(/delegation status unavailable/);
  });

  it("holds for partial or unobserved execution and missing appraisal", async () => {
    const partial = await fixture({ execution: { state: "partially-observed", events: [] } });
    expect((await verifyTrustEnvelopeV1(partial.envelope, options(partial.jwk))).decision).toBe("HOLD");
    const noAppraisal = await fixture({ appraisal: { state: "not-appraised", verifier: null } });
    expect((await verifyTrustEnvelopeV1(noAppraisal.envelope, options(noAppraisal.jwk))).decision).toBe("HOLD");
  });

  it("rejects non-canonical payload bytes and malformed envelopes", async () => {
    const f = await fixture();
    expect(() => validateTrustEnvelopeV1({ ...f.envelope, proof: null })).toThrow();
    expect(() => canonicalizeTrustJson({ x: Number.NaN })).toThrow(/non-finite/);
    expect(() => canonicalizeTrustJson({ x: "\ud800" })).toThrow(/surrogates/);
  });
});
