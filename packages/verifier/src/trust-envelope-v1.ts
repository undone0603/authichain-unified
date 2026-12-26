import {
  compactVerify,
  decodeProtectedHeader,
  importJWK,
} from "jose";

export const TRUST_ENVELOPE_V1_SCHEMA = "https://authichain.com/schemas/trust-envelope/v1";
export const TRUST_ENVELOPE_V1_TYP = "AC-TRUST-ENVELOPE+JWS";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type GateResult = "pass" | "hold" | "fail";

export interface TrustEnvelopeV1 {
  schema: typeof TRUST_ENVELOPE_V1_SCHEMA;
  envelope_id: string;
  created_at: string;
  issuer: { id: string; name?: string; key_id?: string };
  subject: { id: string; type: string };
  purpose: string;
  audience: string[];
  authority: {
    principal: { id: string };
    scopes: string[];
    decision: "authorized" | "denied" | "not-established";
    issued_at?: string;
    expires_at?: string;
    delegation_chain?: Array<{
      delegator: string; delegate: string; scopes: string[];
      issued_at: string; expires_at?: string; grant_ref?: string; revocation_ref?: string;
    }>;
    revocation_ref?: string;
  };
  execution: { state: "observed" | "partially-observed" | "not-observed"; events: Array<Record<string, unknown>> };
  evidence: Array<{
    evidence_id: string; kind: string; digest: string; captured_at: string;
    source: { id: string; type: string; uri?: string };
    locator?: string;
    custody?: Array<{ actor: string; action: string; at: string; receipt_digest?: string }>;
    limitations?: string[];
  }>;
  appraisal: {
    state: "not-appraised" | "in-review" | "verified" | "hold" | "failed";
    verifier: { id: string; name?: string } | null;
    policy_id?: string; policy_version?: string; evaluated_at?: string;
    checks?: Array<{ check_id: string; result: "pass" | "fail" | "hold" | "not-applicable"; basis: string[] }>;
    limitations?: string[];
  };
  lifecycle: { registry: string; status_ref?: string; sequence?: number; supersedes?: string; expires_at?: string };
  proof: { type: "JsonWebSignature2020"; algorithm: "EdDSA"; key_id: string; jws: string };
}

export interface TrustEnvelopeVerifierOptions {
  expectedAudience: string;
  now?: number;
  resolveIssuerKey: (issuerId: string, keyId: string) => Promise<Record<string, unknown> | null>;
  resolveLifecycle: (envelope: TrustEnvelopeV1) => Promise<"active" | "revoked" | "superseded" | "expired" | "unavailable">;
  resolveDelegation?: (grant: NonNullable<TrustEnvelopeV1["authority"]["delegation_chain"]>[number]) => Promise<"active" | "revoked" | "unknown">;
  loadEvidence?: (item: TrustEnvelopeV1["evidence"][number]) => Promise<Uint8Array | null>;
}

export interface TrustEnvelopeVerification {
  decision: "PASS" | "HOLD" | "FAIL";
  envelope_id: string | null;
  gates: Array<{ id: string; result: GateResult; reason: string }>;
  reasons: string[];
  verified_at: string;
}

function fail(message: string): never { throw new Error(message); }
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function isDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}
function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** RFC 8785-compatible JSON serialization for the JSON value domain. */
export function canonicalizeTrustJson(value: unknown): string {
  const encode = (item: unknown): string => {
    if (item === null || typeof item === "boolean") {
      const encoded = JSON.stringify(item);
      if (typeof encoded !== "string") fail("JCS primitive serialization failed");
      return encoded;
    }
    if (typeof item === "string") {
      for (let i = 0; i < item.length; i++) {
        const c = item.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
          const next = item.charCodeAt(++i);
          if (!(next >= 0xdc00 && next <= 0xdfff)) fail("JCS rejects unpaired UTF-16 surrogates");
        } else if (c >= 0xdc00 && c <= 0xdfff) {
          fail("JCS rejects unpaired UTF-16 surrogates");
        }
      }
      const encoded = JSON.stringify(item);
      if (typeof encoded !== "string") fail("JCS string serialization failed");
      return encoded;
    }
    if (typeof item === "number") {
      if (!Number.isFinite(item)) fail("JCS rejects non-finite numbers");
      const encoded = JSON.stringify(Object.is(item, -0) ? 0 : item);
      if (typeof encoded !== "string") fail("JCS number serialization failed");
      return encoded;
    }
    if (Array.isArray(item)) return "[" + item.map(encode).join(",") + "]";
    if (!isRecord(item)) fail("JCS accepts only JSON values");
    const keys = Object.keys(item).sort();
    return "{" + keys.map(key => {
      if (item[key] === undefined) fail("JCS rejects undefined object members");
      return JSON.stringify(key) + ":" + encode(item[key]);
    }).join(",") + "}";
  };
  return encode(value);
}

export function validateTrustEnvelopeV1(input: unknown): TrustEnvelopeV1 {
  if (!isRecord(input)) fail("envelope must be an object");
  const required = ["schema","envelope_id","created_at","issuer","subject","purpose","audience","authority","execution","evidence","appraisal","lifecycle","proof"];
  for (const key of required) if (!(key in input)) fail(`missing required field: ${key}`);
  if (input.schema !== TRUST_ENVELOPE_V1_SCHEMA) fail("unsupported Trust Envelope schema");
  if (!nonempty(input.envelope_id) || !isDate(input.created_at)) fail("invalid envelope identity or created_at");
  if (!isRecord(input.issuer) || !nonempty(input.issuer.id)) fail("issuer.id is required");
  if (!isRecord(input.subject) || !nonempty(input.subject.id) || !nonempty(input.subject.type)) fail("subject.id and subject.type are required");
  if (!nonempty(input.purpose)) fail("purpose is required");
  if (!Array.isArray(input.audience) || input.audience.length === 0 || !input.audience.every(nonempty)) fail("audience must contain URI strings");
  if (!isRecord(input.authority) || !isRecord(input.authority.principal) || !nonempty(input.authority.principal.id)) fail("authority.principal.id is required");
  if (!Array.isArray(input.authority.scopes) || !input.authority.scopes.every(nonempty)) fail("authority.scopes must be strings");
  if (!["authorized","denied","not-established"].includes(String(input.authority.decision))) fail("invalid authority decision");
  if (!isRecord(input.execution) || !["observed","partially-observed","not-observed"].includes(String(input.execution.state)) || !Array.isArray(input.execution.events)) fail("invalid execution section");
  if (!Array.isArray(input.evidence)) fail("evidence must be an array");
  for (const [i, item] of input.evidence.entries()) {
    if (!isRecord(item) || !nonempty(item.evidence_id) || !nonempty(item.kind) ||
        typeof item.digest !== "string" || !/^sha-256:[a-fA-F0-9]{64}$/.test(item.digest) ||
        !isDate(item.captured_at) || !isRecord(item.source) || !nonempty(item.source.id) || !nonempty(item.source.type)) {
      fail(`invalid evidence item at index ${i}`);
    }
  }
  if (!isRecord(input.appraisal) || !["not-appraised","in-review","verified","hold","failed"].includes(String(input.appraisal.state))) fail("invalid appraisal state");
  if (input.appraisal.verifier !== null && (!isRecord(input.appraisal.verifier) || !nonempty(input.appraisal.verifier.id))) fail("invalid appraisal verifier");
  if (!isRecord(input.lifecycle) || !nonempty(input.lifecycle.registry)) fail("lifecycle.registry is required");
  if (!isRecord(input.proof) || input.proof.type !== "JsonWebSignature2020" || input.proof.algorithm !== "EdDSA" || !nonempty(input.proof.key_id) || typeof input.proof.jws !== "string") fail("invalid proof section");
  return input as unknown as TrustEnvelopeV1;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return "sha-256:" + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

function withoutProof(envelope: TrustEnvelopeV1): Record<string, unknown> {
  const { proof: _proof, ...payload } = envelope;
  return payload;
}

export async function verifyTrustEnvelopeV1(
  input: unknown,
  options: TrustEnvelopeVerifierOptions
): Promise<TrustEnvelopeVerification> {
  const now = options.now ?? Date.now();
  const gates: TrustEnvelopeVerification["gates"] = [];
  const add = (id: string, result: GateResult, reason: string) => gates.push({ id, result, reason });
  const finish = (envelopeId: string | null): TrustEnvelopeVerification => {
    const decision = gates.some(g => g.result === "fail") ? "FAIL" : gates.some(g => g.result === "hold") ? "HOLD" : "PASS";
    return { decision, envelope_id: envelopeId, gates, reasons: gates.filter(g => g.result !== "pass").map(g => g.reason), verified_at: new Date(now).toISOString() };
  };

  let envelope: TrustEnvelopeV1;
  try { envelope = validateTrustEnvelopeV1(input); }
  catch (error) { add("schema", "fail", error instanceof Error ? error.message : "schema validation failed"); return finish(null); }

  const header = (() => { try { return decodeProtectedHeader(envelope.proof.jws); } catch { return null; } })();
  if (!header || header.alg !== "EdDSA" || header.typ !== TRUST_ENVELOPE_V1_TYP || header.kid !== envelope.proof.key_id) {
    add("signature-header", "fail", "JWS protected header must bind typ, EdDSA, and proof.key_id");
    return finish(envelope.envelope_id);
  }
  let jwk: Record<string, unknown> | null = null;
  try { jwk = await options.resolveIssuerKey(envelope.issuer.id, envelope.proof.key_id); }
  catch { jwk = null; }
  if (!jwk) { add("issuer-key", "hold", "issuer key unavailable or not trusted"); return finish(envelope.envelope_id); }
  try {
    if (typeof jwk.kid === "string" && jwk.kid !== envelope.proof.key_id) {
      add("issuer-key", "fail", "resolved issuer JWK kid does not match proof.key_id");
      return finish(envelope.envelope_id);
    }
    const verified = await compactVerify(envelope.proof.jws, await importJWK(jwk, "EdDSA"));
    const actual = new TextDecoder("utf-8", { fatal: true }).decode(verified.payload);
    const expected = canonicalizeTrustJson(withoutProof(envelope));
    if (actual !== expected) {
      add("signature-payload", "fail", "signed payload is not the canonical envelope with proof omitted");
      return finish(envelope.envelope_id);
    }
    add("signature", "pass", "EdDSA signature and canonical payload verified");
  } catch {
    add("signature", "fail", "signature verification failed");
    return finish(envelope.envelope_id);
  }

  if (!envelope.audience.includes(options.expectedAudience)) add("audience", "fail", "expected audience is not present");
  else add("audience", "pass", "audience matched");
  if (Date.parse(envelope.created_at) > now + 300_000) add("time", "fail", "envelope creation time is in the future");
  else if (envelope.lifecycle.expires_at && Date.parse(envelope.lifecycle.expires_at) <= now) add("time", "fail", "envelope has expired");
  else if (envelope.authority.expires_at && Date.parse(envelope.authority.expires_at) <= now) add("authority-time", "fail", "authority grant has expired");
  else add("time", "pass", "envelope and authority time bounds are valid");

  if (envelope.authority.decision === "denied") add("authority", "fail", "authority was explicitly denied");
  else if (envelope.authority.decision !== "authorized") add("authority", "hold", "authority was not established");
  else if (envelope.authority.principal.id !== envelope.issuer.id && !envelope.authority.delegation_chain?.length) add("authority", "hold", "delegated authority has no delegation chain");
  else if (envelope.authority.issued_at && Date.parse(envelope.authority.issued_at) > now + 300_000) add("authority", "fail", "authority grant is issued in the future");
  else add("authority", "pass", "authority decision is authorized");

  const chain = envelope.authority.delegation_chain ?? [];
  if (chain.length && !options.resolveDelegation) add("delegation", "hold", "delegation status resolver unavailable");
  else if (chain.length) {
    let delegationFailure: GateResult = "pass";
    for (let index = 0; index < chain.length; index++) {
      const grant = chain[index]!;
      if (grant.expires_at && Date.parse(grant.expires_at) <= now) { delegationFailure = "fail"; break; }
      if (Date.parse(grant.issued_at) > now + 300_000) { delegationFailure = "fail"; break; }
      if (grant.scopes.some(scope => !envelope.authority.scopes.includes(scope))) { delegationFailure = "fail"; break; }
      if (index === 0 && grant.delegator !== envelope.issuer.id) { delegationFailure = "fail"; break; }
      if (index > 0 && chain[index - 1]!.delegate !== grant.delegator) { delegationFailure = "fail"; break; }
      if (index === chain.length - 1 && grant.delegate !== envelope.authority.principal.id) { delegationFailure = "fail"; break; }
      const status = await options.resolveDelegation!(grant).catch(() => "unknown" as const);
      if (status === "revoked") { delegationFailure = "fail"; break; }
      if (status !== "active") delegationFailure = "hold";
    }
    add("delegation", delegationFailure, delegationFailure === "pass" ? "delegation chain active" : delegationFailure === "fail" ? "delegation expired, revoked, or exceeds granted scopes" : "delegation status unavailable or unknown");
  } else add("delegation", "pass", "no delegated grant requires resolution");

  if (envelope.execution.state === "not-observed") add("execution", "hold", "execution was not observed");
  else if (envelope.execution.state === "partially-observed") add("execution", "hold", "execution evidence is partial");
  else if (envelope.execution.events.length === 0) add("execution", "hold", "execution is marked observed but contains no events");
  else add("execution", "pass", "execution marked observed; claims remain bounded by supplied events");

  if (envelope.evidence.length === 0) add("evidence", "hold", "no evidence artifacts supplied");
  else if (!options.loadEvidence) add("evidence", "hold", "evidence bytes unavailable for digest verification");
  else {
    let evidenceResult: GateResult = "pass";
    for (const item of envelope.evidence) {
      const bytes = await options.loadEvidence(item).catch(() => null);
      if (!bytes) { evidenceResult = "hold"; continue; }
      if (await sha256(bytes) !== item.digest.toLowerCase()) { evidenceResult = "fail"; break; }
    }
    add("evidence", evidenceResult, evidenceResult === "pass" ? "all evidence digests match retrieved bytes" : evidenceResult === "fail" ? "evidence digest mismatch" : "one or more evidence artifacts unavailable");
  }

  const appraisal = envelope.appraisal;
  if (appraisal.state === "failed" || appraisal.checks?.some(c => c.result === "fail")) add("appraisal", "fail", "appraisal or a required appraisal check failed");
  else if (appraisal.state !== "verified" || !appraisal.verifier || !appraisal.checks?.length) add("appraisal", "hold", "independent appraisal or its check evidence is absent");
  else if (appraisal.verifier.id === envelope.issuer.id) add("appraisal", "fail", "issuer cannot self-certify independent appraisal");
  else if (appraisal.checks.some(c => c.result === "hold")) add("appraisal", "hold", "one or more appraisal checks remain unresolved");
  else if (appraisal.checks.some(c => c.result === "not-applicable")) add("appraisal", "hold", "appraisal contains checks without an applicable determination");
  else add("appraisal", "pass", "independent verifier and appraisal are identified");

  const lifecycle = await options.resolveLifecycle(envelope).catch(() => "unavailable" as const);
  if (lifecycle === "revoked" || lifecycle === "superseded" || lifecycle === "expired") add("lifecycle", "fail", `envelope lifecycle is ${lifecycle}`);
  else if (lifecycle !== "active") add("lifecycle", "hold", "lifecycle registry unavailable; fail closed");
  else add("lifecycle", "pass", "lifecycle registry reports active");

  return finish(envelope.envelope_id);
}
