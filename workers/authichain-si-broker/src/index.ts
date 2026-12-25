type D1Result = { success: boolean; meta?: { changes?: number } };
interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<D1Result>;
}
interface D1Database {
  prepare(sql: string): D1Statement;
}
interface Env {
  SI_DB: D1Database;
  SI_SERVICE_TOKEN?: string;
  SI_OWNER_PUBLIC_KEY_ED25519_B64?: string;
  SI_APPRAISER_ATTESTATION_JWS?: string;
  SI_BROKER_SIGNING_PRIVATE_KEY_ED25519_B64?: string;
  SI_BROKER_PUBLIC_KEY_ED25519_B64?: string;
  SI_BROKER_KEY_ID?: string;
}
const POLICY_VERSION = "authichain-si-policy/1";
const OWNER_KEY_FINGERPRINT_PIN = "SHA256:EtU+0KFzTQ9hL1Sty5tsVcNAFm3I58x5yPquQrlPjHg";
const MAX_CLOCK_SKEW_MS = 60_000;
const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function fromB64url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  return Uint8Array.from(atob(padded), c => c.charCodeAt(0));
}
function fromB64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), c => c.charCodeAt(0));
}
function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}
async function ownerKeyMatchesPin(publicKeyB64: string): Promise<boolean> {
  const raw = fromB64(publicKeyB64);
  if (raw.length !== 32) return false;
  const utf8 = enc.encode("ssh-ed25519");
  const u32 = (n: number) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  const sshBlob = concatBytes(u32(utf8.length), utf8, u32(raw.length), raw);
  const spkiPrefix = new Uint8Array([0x30,0x2a,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x03,0x21,0x00]);
  for (const candidate of [raw, concatBytes(spkiPrefix, raw), sshBlob]) {
    const hash = await crypto.subtle.digest("SHA-256", candidate);
    const fingerprint = "SHA256:" + btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/=+$/g, "");
    if (fingerprint === OWNER_KEY_FINGERPRINT_PIN) return true;
  }
  return false;
}
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const obj = value as Record<string, unknown>;
  return "{" + Object.keys(obj).sort().map(k => JSON.stringify(k) + ":" + canonical(obj[k])).join(",") + "}";
}
export async function digest(value: unknown): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", enc.encode(canonical(value)));
  return "sha256:" + [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
}
function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
function fail(code: string, status = 403): Response { return json({ allowed: false, gate_status: "HOLD", code }, status); }
function parseCompactJws(token: string): { header: Record<string, unknown>; payload: Record<string, unknown>; signingInput: Uint8Array; signature: Uint8Array } {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("JWS compact serialization required");
  const header = JSON.parse(new TextDecoder().decode(fromB64url(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(fromB64url(parts[1])));
  if (!header || header.alg !== "EdDSA" || !payload || typeof payload !== "object") throw new Error("EdDSA JWS required");
  return { header, payload, signingInput: enc.encode(parts[0] + "." + parts[1]), signature: fromB64url(parts[2]) };
}
async function verifyJws(token: string, publicKeyB64: string, expectedTyp?: string): Promise<Record<string, unknown>> {
  const parsed = parseCompactJws(token);
  if (expectedTyp && parsed.header.typ !== expectedTyp) throw new Error("unexpected JWS typ");
  const key = await crypto.subtle.importKey("raw", fromB64(publicKeyB64), { name: "Ed25519" }, false, ["verify"]);
  if (!await crypto.subtle.verify({ name: "Ed25519" }, key, parsed.signature, parsed.signingInput)) throw new Error("JWS signature invalid");
  return parsed.payload;
}
async function signJws(payload: Record<string, unknown>, env: Env): Promise<string> {
  if (!env.SI_BROKER_SIGNING_PRIVATE_KEY_ED25519_B64 || !env.SI_BROKER_KEY_ID) throw new Error("broker signing key unavailable");
  const header = { alg: "EdDSA", typ: "JWT", kid: env.SI_BROKER_KEY_ID };
  const h = b64url(enc.encode(canonical(header)));
  const p = b64url(enc.encode(canonical(payload)));
  const input = enc.encode(h + "." + p);
  const key = await crypto.subtle.importKey("pkcs8", fromB64(env.SI_BROKER_SIGNING_PRIVATE_KEY_ED25519_B64), { name: "Ed25519" }, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, key, input);
  return h + "." + p + "." + b64url(new Uint8Array(signature));
}
function validIssuedTime(value: unknown, now: number): boolean {
  if (typeof value !== "string") return false;
  const t = Date.parse(value);
  return Number.isFinite(t) && t <= now + MAX_CLOCK_SKEW_MS && t > now - 30 * 86_400_000;
}
function validRecentIssuedTime(value: unknown, now: number): boolean {
  if (typeof value !== "string") return false;
  const t = Date.parse(value);
  return Number.isFinite(t) && t <= now + MAX_CLOCK_SKEW_MS && t > now - 86_400_000;
}
function validFutureTime(value: unknown, now: number, maxFutureMs = 30 * 86_400_000): boolean {
  if (typeof value !== "string") return false;
  const t = Date.parse(value);
  return Number.isFinite(t) && t > now && t <= now + maxFutureMs;
}
function validNotBeforeEpoch(value: unknown, now: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value * 1000 <= now + MAX_CLOCK_SKEW_MS;
}
function validIssuedEpoch(value: unknown, now: number): boolean {
  return typeof value === "number" && Number.isFinite(value) &&
    value * 1000 <= now + MAX_CLOCK_SKEW_MS && value * 1000 > now - 86_400_000;
}
async function isRevoked(db: D1Database, jti: string): Promise<boolean> {
  return (await db.prepare("SELECT 1 AS found FROM si_revocations WHERE jti = ? LIMIT 1").bind(jti).first()) !== null;
}
function matchesAction(envelope: Record<string, any>, operation: string, target: string, mode: string): boolean {
  const rows = Array.isArray(envelope.permitted_actions) ? envelope.permitted_actions : [];
  return rows.filter((a: any) => a && a.operation === operation && a.target === target && a.mode === mode).length === 1;
}
function hasScope(chain: any[], operation: string, target: string, mode: string): boolean {
  const scope = operation + "|" + target + "|" + mode;
  return chain.length === 1 && Array.isArray(chain[0]?.scope) && chain[0].scope.includes(scope);
}
export async function verifySignedRequestChain(
  ownerEnvelopeJws: string,
  agentAttestationJws: string,
  agentRequestJws: string,
  ownerPublicKeyB64: string,
): Promise<{ envelope: Record<string, any>; attestation: Record<string, any>; agentRequest: Record<string, any> }> {
  const envelope = await verifyJws(ownerEnvelopeJws, ownerPublicKeyB64, "JWT");
  const attestation = await verifyJws(agentAttestationJws, ownerPublicKeyB64, "JWT");
  const agentRequest = await verifyJws(agentRequestJws, String(attestation.public_key_ed25519_b64 || ""), "JWT");
  const taskId = String(envelope.task_id || "");
  const taskJti = String(envelope.replay_guard?.jti || "");
  const taskNonce = String(envelope.replay_guard?.nonce || envelope.replay_guard?.idempotency_key || "");
  if (envelope.schema_version !== "2.0.0" || !taskId || !taskJti || !taskNonce ||
      envelope.replay_guard?.single_use !== true || typeof envelope.delegation_jti !== "string" ||
      !envelope.delegation_jti || attestation.iss !== "authichain-owner" ||
      attestation.sub !== envelope.executing_agent?.subject ||
      attestation.aud !== envelope.executing_agent?.audience ||
      agentRequest.sub !== attestation.sub || agentRequest.aud !== envelope.executing_agent?.audience || agentRequest.task_id !== taskId ||
      agentRequest.grant_jti !== taskJti || agentRequest.grant_nonce !== taskNonce ||
      agentRequest.delegation_jti !== envelope.delegation_jti) {
    throw new Error("signed principal or task-grant binding mismatch");
  }
  return { envelope, attestation, agentRequest };
}

export function matchesStandingDelegation(
  delegation: Record<string, any>,
  envelope: Record<string, any>,
  operation: string,
  target: string,
  mode: string,
): boolean {
  const scope = operation + "|" + target + "|" + mode;
  return delegation.jti === envelope.delegation_jti &&
    delegation.delegator?.subject === envelope.requesting_principal?.subject &&
    delegation.delegate?.subject === envelope.executing_agent?.subject &&
    delegation.aud === envelope.executing_agent?.audience &&
    Array.isArray(delegation.scope) && delegation.scope.includes(scope) &&
    Date.parse(String(envelope.expires_at)) <= Number(delegation.exp) * 1000 &&
    Number(envelope.spend_limit_usd) <= Number(delegation.spend_limit_usd);
}

export async function verifyStandingDelegation(
  delegationJws: string,
  ownerPublicKeyB64: string,
  now = Date.now(),
): Promise<Record<string, any>> {
  const delegation = await verifyJws(delegationJws, ownerPublicKeyB64, "JWT");
  if (delegation.schema_version !== "authichain-si-standing-delegation/1" ||
      delegation.iss !== "authichain-owner" || delegation.aud !== "authichain-si-broker" ||
      typeof delegation.jti !== "string" || !delegation.jti ||
      typeof delegation.delegator?.subject !== "string" || typeof delegation.delegate?.subject !== "string" ||
      !Array.isArray(delegation.scope) || delegation.scope.length < 1 ||
      !Number.isFinite(delegation.spend_limit_usd) || delegation.spend_limit_usd < 0 ||
      !validNotBeforeEpoch(delegation.nbf, now) || typeof delegation.exp !== "number" ||
      !Number.isFinite(delegation.exp) || delegation.exp * 1000 <= now || delegation.exp * 1000 > now + 90 * 86_400_000) {
    throw new Error("standing delegation schema or time invalid");
  }
  return delegation;
}

export async function consumeTaskAndRequestNonces(
  db: D1Database, taskJti: string, requestJti: string, taskId: string,
  actionDigest: string, consumedAt: string, expiresAt: string,
): Promise<boolean> {
  if (!taskJti || !requestJti || taskJti === requestJti) return false;
  const result = await db.prepare(
    "INSERT INTO si_execution_nonces (jti, task_id, action_digest, consumed_at, expires_at) " +
    "SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM si_execution_nonces WHERE jti IN (?, ?)) " +
    "UNION ALL SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM si_execution_nonces WHERE jti IN (?, ?))"
  ).bind(taskJti, taskId, actionDigest, consumedAt, expiresAt, taskJti, requestJti,
    requestJti, taskId, actionDigest, consumedAt, expiresAt, taskJti, requestJti).run();
  return result.meta?.changes === 2;
}

async function authorize(request: Request, env: Env): Promise<Response> {
  if (!env.SI_OWNER_PUBLIC_KEY_ED25519_B64) return fail("OWNER_TRUST_ROOT_NOT_CONFIGURED", 503);
  if (!await ownerKeyMatchesPin(env.SI_OWNER_PUBLIC_KEY_ED25519_B64)) return fail("OWNER_KEY_PIN_MISMATCH", 503);
  const body = await request.json() as Record<string, any>;
  const { owner_envelope_jws, delegation_jws, agent_attestation_jws, agent_request_jws, approval_jws, appraisal_jws,
    operation, target, mode, request_payload, estimated_cost_usd = 0, evidence = [] } = body;
  if ([owner_envelope_jws, delegation_jws, agent_attestation_jws, agent_request_jws, operation, target, mode].some(x => typeof x !== "string") ||
      !Array.isArray(evidence)) return fail("MALFORMED_REQUEST", 400);
  let envelope: Record<string, any>, attestation: Record<string, any>, agentRequest: Record<string, any>;
  let delegation: Record<string, any> | null = null;
  try {
    ({ envelope, attestation, agentRequest } = await verifySignedRequestChain(
      owner_envelope_jws, agent_attestation_jws, agent_request_jws, env.SI_OWNER_PUBLIC_KEY_ED25519_B64
    ));
    if (typeof delegation_jws === "string") {
      delegation = await verifyStandingDelegation(delegation_jws, env.SI_OWNER_PUBLIC_KEY_ED25519_B64);
    }
  } catch { return fail("SIGNATURE_OR_ATTESTATION_INVALID"); }
  const now = Date.now();
  if (envelope.schema_version !== "2.0.0" || typeof envelope.objective !== "string" ||
      typeof envelope.domain !== "string" || !Array.isArray(envelope.permitted_actions) ||
      envelope.permitted_actions.length < 1 || envelope.permitted_actions.length > 100 ||
      !envelope.requesting_principal?.subject || !envelope.executing_agent?.subject ||
      !Number.isFinite(envelope.spend_limit_usd) || envelope.spend_limit_usd < 0 ||
      typeof envelope.payment_authorized !== "boolean" ||
      !envelope.human_approval || typeof envelope.human_approval.required !== "boolean") return fail("TASK_ENVELOPE_SCHEMA_INVALID");
  const taskId = String(envelope.task_id || "");
  const taskJti = String(envelope.replay_guard?.jti || "");
  const requestJti = String(agentRequest.jti || "");
  if (!taskId || !taskJti || !requestJti || envelope.replay_guard?.single_use !== true ||
      !(envelope.replay_guard?.nonce || envelope.replay_guard?.idempotency_key) ||
      !validIssuedTime(envelope.issued_at, now) || !validFutureTime(envelope.expires_at, now) ||
      Date.parse(String(envelope.expires_at)) <= Date.parse(String(envelope.issued_at))) return fail("TASK_TIME_OR_ID_INVALID");
  if (typeof attestation.jti !== "string" || !attestation.jti || attestation.iss !== "authichain-owner" || attestation.sub !== envelope.executing_agent?.subject || attestation.aud !== envelope.executing_agent?.audience ||
      !validNotBeforeEpoch(attestation.nbf, now) || typeof attestation.exp !== "number" ||
      !Number.isFinite(attestation.exp) || attestation.exp * 1000 <= now ||
      attestation.exp * 1000 > now + 90 * 86_400_000) return fail("AGENT_ATTESTATION_SCOPE_INVALID");
  if (agentRequest.sub !== attestation.sub || agentRequest.task_id !== taskId || agentRequest.grant_jti !== taskJti ||
      agentRequest.grant_nonce !== String(envelope.replay_guard?.nonce || envelope.replay_guard?.idempotency_key || "") ||
      agentRequest.delegation_jti !== String(envelope.delegation_jti || "") ||
      agentRequest.aud !== envelope.executing_agent?.audience ||
      !validIssuedEpoch(agentRequest.iat, now) || typeof agentRequest.exp !== "number" ||
      !Number.isFinite(agentRequest.exp) || agentRequest.exp * 1000 <= now || agentRequest.exp * 1000 > now + 300_000) return fail("AGENT_REQUEST_BINDING_INVALID");
  if (await isRevoked(env.SI_DB, taskJti) || await isRevoked(env.SI_DB, String(attestation.jti || "")) || await isRevoked(env.SI_DB, requestJti)) return fail("AUTHORITY_REVOKED");
  if (typeof agentRequest.jti !== "string" || !agentRequest.jti || agentRequest.operation !== operation || agentRequest.target !== target || agentRequest.mode !== mode) return fail("SIGNED_ACTION_MISMATCH");
  const actionScope = operation + "|" + target + "|" + mode;
  if (!Array.isArray(attestation.scopes) || !attestation.scopes.includes(actionScope)) return fail("AGENT_CAPABILITY_SCOPE_DENIED");
  if (typeof agentRequest.plan_digest !== "string" || !/^sha256:[a-f0-9]{64}$/i.test(agentRequest.plan_digest)) return fail("PLAN_DIGEST_REQUIRED");
  const computedRequestDigest = await digest(request_payload ?? null);
  const evidenceDigest = await digest(evidence);
  if (agentRequest.request_digest !== computedRequestDigest) return fail("REQUEST_DIGEST_MISMATCH");
  const actionDigest = await digest({ task_id: taskId, operation, target, mode, request_digest: computedRequestDigest });
  if (agentRequest.action_digest !== actionDigest) return fail("ACTION_DIGEST_MISMATCH");
  if (!matchesAction(envelope, operation, target, mode)) return fail("ACTION_NOT_PERMITTED");
  const matchingAction = envelope.permitted_actions.find((a: any) => a.operation === operation && a.target === target && a.mode === mode);
  if (["write", "execute"].includes(mode) || /payment|charge|transfer|purchase|refund/i.test(operation)) {
    if (matchingAction?.request_digest !== computedRequestDigest ||
        envelope.replay_guard?.request_digest !== computedRequestDigest) return fail("OWNER_REQUEST_DIGEST_MISMATCH");
  }
  if (envelope.requesting_principal?.audience !== envelope.executing_agent?.audience) return fail("AUDIENCE_MISMATCH");
  if (envelope.requesting_principal?.subject !== envelope.executing_agent?.subject) {
    if (!delegation || !matchesStandingDelegation(delegation, envelope, operation, target, mode) ||
        await isRevoked(env.SI_DB, String(delegation.jti))) return fail("DELEGATION_INVALID");
  } else if (delegation_jws !== undefined && delegation_jws !== null) {
    return fail("UNNECESSARY_DELEGATION");
  }
  const paymentAction = /payment|charge|transfer|purchase|refund/i.test(operation);
  if (!Number.isFinite(estimated_cost_usd) || estimated_cost_usd < 0 || estimated_cost_usd > Number(envelope.spend_limit_usd)) return fail("SPEND_LIMIT_EXCEEDED");
  if (paymentAction && (envelope.payment_authorized !== true || estimated_cost_usd <= 0)) return fail("PAYMENT_NOT_AUTHORIZED");
  const needsApproval = envelope.human_approval?.required === true || ["write", "execute"].includes(mode) || paymentAction;
  if (needsApproval) {
    if (typeof approval_jws !== "string") return fail("OWNER_APPROVAL_REQUIRED");
    try {
      const approval = await verifyJws(approval_jws, env.SI_OWNER_PUBLIC_KEY_ED25519_B64, "JWT");
      const requiredApprovalScope = paymentAction ? "payment" : mode === "write" ? "data_mutation" : "other";
      if (approval.iss !== "authichain-owner" || approval.task_id !== taskId || approval.action_digest !== actionDigest ||
          !Array.isArray(envelope.human_approval?.approval_scope) ||
          !envelope.human_approval.approval_scope.includes(requiredApprovalScope) ||
          !validRecentIssuedTime(approval.issued_at, now) ||
          !validFutureTime(approval.expires_at, now, 86_400_000) ||
          !Array.isArray(approval.scopes) || !approval.scopes.includes(paymentAction ? "payment" : mode === "write" ? "data_mutation" : "other") ||
          await isRevoked(env.SI_DB, String(approval.jti || ""))) return fail("OWNER_APPROVAL_INVALID");
    } catch { return fail("OWNER_APPROVAL_SIGNATURE_INVALID"); }
  }
  const risk = String(body.risk_level || "unknown");
  const dependencies = Array.isArray(agentRequest.dependency_step_ids) ? agentRequest.dependency_step_ids : [];
  const independentEvidenceRequired = Array.isArray(envelope.evidence_requirements) &&
    envelope.evidence_requirements.some((item: any) => item?.independent_source_required === true);
  if (["high", "critical"].includes(risk) || ["write", "execute"].includes(mode) ||
      paymentAction || dependencies.length > 0 || independentEvidenceRequired) {
    if (typeof appraisal_jws !== "string" || !env.SI_APPRAISER_ATTESTATION_JWS) return fail("AUTHICHAIN_APPRAISAL_REQUIRED");
    try {
      const appraiserAttestation = await verifyJws(
        env.SI_APPRAISER_ATTESTATION_JWS, env.SI_OWNER_PUBLIC_KEY_ED25519_B64, "JWT"
      );
      if (appraiserAttestation.iss !== "authichain-owner" ||
          appraiserAttestation.sub !== "authichain-appraiser" ||
          appraiserAttestation.aud !== "authichain-si-broker" ||
          !Array.isArray(appraiserAttestation.scopes) ||
          !appraiserAttestation.scopes.includes("APPRAISE_SI_ACTION") ||
          typeof appraiserAttestation.jti !== "string" ||
          !validNotBeforeEpoch(appraiserAttestation.nbf, now) ||
          typeof appraiserAttestation.exp !== "number" || !Number.isFinite(appraiserAttestation.exp) ||
          appraiserAttestation.exp * 1000 <= now || appraiserAttestation.exp * 1000 > now + 90 * 86_400_000 ||
          typeof appraiserAttestation.public_key_ed25519_b64 !== "string" ||
          await isRevoked(env.SI_DB, appraiserAttestation.jti)) return fail("APPRAISER_ATTESTATION_INVALID");
      const appraisal = await verifyJws(appraisal_jws, appraiserAttestation.public_key_ed25519_b64, "JWT");
      if (appraisal.iss !== "authichain-appraiser" || appraisal.task_id !== taskId ||
          appraisal.action_digest !== actionDigest || appraisal.plan_digest !== agentRequest.plan_digest ||
          appraisal.evidence_digest !== evidenceDigest || appraisal.verdict !== "ALLOW" ||
          !Array.isArray(appraisal.verified_dependency_step_ids) ||
          dependencies.some((id: string) => !appraisal.verified_dependency_step_ids.includes(id)) ||
          !validRecentIssuedTime(appraisal.issued_at, now) || !validFutureTime(appraisal.expires_at, now, 900_000) ||
          typeof appraisal.jti !== "string" || !appraisal.jti || await isRevoked(env.SI_DB, appraisal.jti)) return fail("AUTHICHAIN_APPRAISAL_INVALID");
    } catch { return fail("AUTHICHAIN_APPRAISAL_SIGNATURE_INVALID"); }
  }
  const consumedAt = new Date(now).toISOString();
  const expiresAt = new Date(Math.min(Date.parse(String(envelope.expires_at)), now + 86_400_000)).toISOString();
  // Both the owner task grant and AgentZ dispatch JTI are consumed together.
  if (!await consumeTaskAndRequestNonces(
    env.SI_DB, taskJti, requestJti, taskId, actionDigest, consumedAt, expiresAt
  )) return fail("REPLAYED_OR_NONCE_STORE_UNAVAILABLE", 409);
  const receiptId = crypto.randomUUID();
  const receipt = {
    receipt_id: receiptId, task_id: taskId, authorization_jti: requestJti, action_digest: actionDigest,
    request_digest: computedRequestDigest, plan_digest: agentRequest.plan_digest,
    principal: envelope.requesting_principal.subject,
    agent: envelope.executing_agent.subject, operation, target, mode, policy_version: POLICY_VERSION,
    status: "authorized", created_at: consumedAt, evidence,
  };
  await env.SI_DB.prepare(
    "INSERT INTO si_execution_receipts (receipt_id, task_id, authorization_jti, action_digest, request_digest, plan_digest, principal, agent, operation, target, mode, policy_version, evidence_json, created_at, receipt_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(receiptId, taskId, requestJti, actionDigest, computedRequestDigest, agentRequest.plan_digest,
    receipt.principal, receipt.agent, operation, target, mode, POLICY_VERSION,
    JSON.stringify(evidence), consumedAt, JSON.stringify(receipt)).run();
  const grant = await signJws({ ...receipt, typ: "si-execution-grant", expires_at: expiresAt }, env);
  return json({ allowed: true, gate_status: "AUTHORIZED_FOR_SINGLE_DISPATCH", grant_jws: grant, receipt_id: receiptId, policy_version: POLICY_VERSION });
}
async function complete(request: Request, env: Env): Promise<Response> {
  if (!env.SI_BROKER_SIGNING_PRIVATE_KEY_ED25519_B64) return fail("BROKER_SIGNING_KEY_NOT_CONFIGURED", 503);
  const body = await request.json() as Record<string, any>;
  const { grant_jws, status, result_digest, evidence = [] } = body;
  if (typeof grant_jws !== "string" || !["executed", "failed", "unknown"].includes(status)) return fail("MALFORMED_COMPLETION", 400);
  let grant: Record<string, any>;
  try {
    grant = await verifyJws(grant_jws, env.SI_BROKER_PUBLIC_KEY_ED25519_B64 || "", "JWT");
  } catch { return fail("INVALID_BROKER_GRANT"); }
  if (grant.typ !== "si-execution-grant" || !grant.receipt_id || !grant.authorization_jti || typeof grant.expires_at !== "string" || Date.parse(grant.expires_at) <= Date.now()) return fail("INVALID_BROKER_GRANT");
  const authorization = await env.SI_DB.prepare(
    "SELECT receipt_id, task_id, authorization_jti, action_digest FROM si_execution_receipts WHERE receipt_id = ? AND authorization_jti = ?"
  ).bind(grant.receipt_id, grant.authorization_jti).first<Record<string, string>>();
  if (!authorization) return fail("GRANT_NOT_FOUND", 404);

  const requestedDigest = typeof result_digest === "string" ? result_digest : null;
  const existing = await env.SI_DB.prepare(
    "SELECT status, result_digest, receipt_jws FROM si_execution_completions WHERE receipt_id = ?"
  ).bind(grant.receipt_id).first<{status:string; result_digest:string|null; receipt_jws:string}>();
  if (existing) {
    if (existing.status === status && existing.result_digest === requestedDigest) {
      return json({ completed: true, receipt_jws: existing.receipt_jws });
    }
    return fail("GRANT_ALREADY_FINALIZED", 409);
  }

  const completedAt = new Date().toISOString();
  const receipt = {
    ...grant, typ: "si-execution-receipt", status,
    result_digest: requestedDigest, evidence, completed_at: completedAt,
    result_semantics: "agent_reported_not_independently_verified",
  };
  const signedReceipt = await signJws(receipt, env);
  const inserted = await env.SI_DB.prepare(
    "INSERT OR IGNORE INTO si_execution_completions (receipt_id, status, result_digest, evidence_json, completed_at, receipt_jws) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(grant.receipt_id, status, requestedDigest, JSON.stringify(evidence), completedAt, signedReceipt).run();
  if (inserted.meta?.changes !== 1) {
    const raced = await env.SI_DB.prepare(
      "SELECT status, result_digest, receipt_jws FROM si_execution_completions WHERE receipt_id = ?"
    ).bind(grant.receipt_id).first<{status:string; result_digest:string|null; receipt_jws:string}>();
    if (raced && raced.status === status && raced.result_digest === requestedDigest) {
      return json({ completed: true, receipt_jws: raced.receipt_jws });
    }
    return fail("GRANT_ALREADY_FINALIZED", 409);
  }
  return json({ completed: true, receipt_jws: signedReceipt });
}
async function revoke(request: Request, env: Env): Promise<Response> {
  if (!env.SI_OWNER_PUBLIC_KEY_ED25519_B64) return fail("OWNER_TRUST_ROOT_NOT_CONFIGURED", 503);
  if (!await ownerKeyMatchesPin(env.SI_OWNER_PUBLIC_KEY_ED25519_B64)) return fail("OWNER_KEY_PIN_MISMATCH", 503);
  const body = await request.json() as Record<string, any>;
  if (typeof body.revocation_jws !== "string") return fail("REVOCATION_JWS_REQUIRED", 400);
  let record: Record<string, any>;
  try {
    record = await verifyJws(body.revocation_jws, env.SI_OWNER_PUBLIC_KEY_ED25519_B64, "JWT");
  } catch { return fail("REVOCATION_SIGNATURE_INVALID"); }
  const allowedKinds = ["task", "agent_attestation", "delegation", "approval", "appraisal"];
  if (record.iss !== "authichain-owner" || typeof record.sub !== "string" || !record.sub ||
      typeof record.target_jti !== "string" || !record.target_jti ||
      !allowedKinds.includes(record.kind) || typeof record.reason !== "string" ||
      !record.reason.trim() || !validRecentIssuedTime(record.issued_at, Date.now()) ||
      typeof record.revocation_jti !== "string" || !record.revocation_jti) return fail("REVOCATION_RECORD_INVALID");
  const inserted = await env.SI_DB.prepare(
    "INSERT OR IGNORE INTO si_revocations (jti, revocation_id, subject, kind, revoked_at, reason, revoked_by, evidence_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(record.target_jti, record.revocation_jti, String(record.target_subject || "unknown"), record.kind,
    new Date().toISOString(), record.reason, record.sub, typeof record.evidence_ref === "string" ? record.evidence_ref : null).run();
  if (inserted.meta?.changes !== 1) return fail("REVOCATION_ALREADY_EXISTS", 409);
  return json({ revoked: true, target_jti: record.target_jti, kind: record.kind });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!env.SI_SERVICE_TOKEN || request.headers.get("authorization") !== "Bearer " + env.SI_SERVICE_TOKEN) return fail("SERVICE_AUTH_REQUIRED", 401);
    const url = new URL(request.url);
    if (request.method !== "POST") return fail("METHOD_NOT_ALLOWED", 405);
    try {
      if (url.pathname === "/v1/authorize") return await authorize(request, env);
      if (url.pathname === "/v1/complete") return await complete(request, env);
      if (url.pathname === "/v1/revoke") return await revoke(request, env);
      return fail("NOT_FOUND", 404);
    } catch {
      return fail("BROKER_INTERNAL_ERROR", 500);
    }
  },
};
