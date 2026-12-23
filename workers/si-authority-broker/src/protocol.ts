export const PROTOCOL_VERSION = "1";
export const POLICY_VERSION = "si-remote-policy-v1";
export const OWNER_KEY_FINGERPRINT_PIN = "SHA256:EtU+0KFzTQ9hL1Sty5tsVcNAFm3I58x5yPquQrlPjHg";
export type JsonObject = Record<string, unknown>;
export type BrokerAction = { operation: string; target: string; mode: string; request_digest?: string };
export type BrokerRequest = {
  protocol_version: string; request_id: string; audience: string;
  agent_identity: { issuer: string; subject: string; audience: string; key_id?: string };
  issued_at: string; expires_at: string; task_envelope: JsonObject;
  action: BrokerAction; estimated_cost_usd: number; payment: boolean;
  approval_reference?: string; agent_signature: string;
};
export type BrokerDecision = {
  protocol_version: string; request_id: string; task_id: string; delegation_jti: string;
  nonce_digest: string; operation: string; target: string; mode: string; action_digest: string;
  decision_id: string; decision: "ALLOW" | "DENY"; reason: string; policy_version: string;
  evaluated_at: string; expires_at: string; dispatch_id: string | null;
  receipt_id: string; receipt_digest: string;
};
export type BrokerConfig = {
  audience: string; ownerSubject: string; ownerIssuer: string; ownerKeyId: string;
  ownerPublicKey: string; ownerFingerprintPin: string; agentSubject: string;
  agentIssuer: string; agentKeyId: string; agentPublicKey: string;
  appraiserSubject: string; appraiserKeyId: string; appraiserPublicKey: string;
  brokerKeyId: string; brokerPrivateKey: string;
};
export class BrokerDenied extends Error {
  constructor(public readonly reason: string, public readonly status = 403) {
    super(reason); this.name = "BrokerDenied";
  }
}
export function canonicalJson(value: unknown): string {
  const visit = (v: unknown): unknown => {
    if (v === null || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "number") { if (!Number.isFinite(v)) throw new Error("non-finite number"); return v; }
    if (Array.isArray(v)) return v.map(visit);
    if (typeof v === "object") {
      const obj = v as Record<string, unknown>, out: Record<string, unknown> = {};
      for (const key of Object.keys(obj).sort()) {
        if (obj[key] === undefined) throw new Error("undefined is not canonical JSON");
        out[key] = visit(obj[key]);
      }
      return out;
    }
    throw new Error("unsupported canonical JSON value");
  };
  return JSON.stringify(visit(value));
}
export async function sha256(value: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return "sha256:" + Array.from(d).map(x=>x.toString(16).padStart(2,"0")).join("");
}
export function fromBase64(value: string): Uint8Array {
  const b = atob(value); return Uint8Array.from(b, c => c.charCodeAt(0));
}
export function toBase64(value: Uint8Array): string {
  let b = ""; for (const x of value) b += String.fromCharCode(x); return btoa(b);
}
export async function importEd25519Public(value: string): Promise<CryptoKey> {
  const raw = fromBase64(value);
  if (raw.length !== 32) throw new Error("Ed25519 public key must be 32 raw bytes");
  return crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
}
export async function importEd25519Private(value: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("pkcs8", fromBase64(value), { name: "Ed25519" }, false, ["sign"]);
}
export async function verifyEd25519(key: CryptoKey, payload: unknown, signature: string): Promise<boolean> {
  try { return await crypto.subtle.verify({name:"Ed25519"},key,fromBase64(signature),new TextEncoder().encode(canonicalJson(payload))); }
  catch { return false; }
}
export async function signEd25519(key: CryptoKey, payload: unknown): Promise<string> {
  return toBase64(new Uint8Array(await crypto.subtle.sign({name:"Ed25519"},key,new TextEncoder().encode(canonicalJson(payload)))));
}
export async function ed25519Fingerprints(rawBase64: string): Promise<string[]> {
  const raw = fromBase64(rawBase64);
  if (raw.length !== 32) throw new Error("Ed25519 public key must be 32 bytes");
  const prefix = Uint8Array.from([0x30,0x2a,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x03,0x21,0x00]);
  const spki = new Uint8Array(prefix.length + raw.length); spki.set(prefix); spki.set(raw,prefix.length);
  const alg = new TextEncoder().encode("ssh-ed25519");
  const ssh = new Uint8Array(4 + alg.length + 4 + raw.length);
  new DataView(ssh.buffer).setUint32(0,alg.length); ssh.set(alg,4);
  new DataView(ssh.buffer).setUint32(4+alg.length,raw.length); ssh.set(raw,8+alg.length);
  const hashes = await Promise.all([raw,spki,ssh].map(async bytes =>
    "SHA256:" + toBase64(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).replace(/=+$/g,"")));
  return hashes;
}
export async function ed25519Fingerprint(rawBase64: string): Promise<string> {
  return (await ed25519Fingerprints(rawBase64))[1];
}
export function parseTime(v: unknown): number {
  if (typeof v !== "string" || !Number.isFinite(Date.parse(v))) throw new BrokerDenied("timestamp missing or malformed");
  return Date.parse(v);
}
export function ownerSignableEnvelope(e: JsonObject): JsonObject {
  const x={...e}; delete x.owner_signature;
  return {domain_separator:"authichain-si-task-envelope/1",envelope:x};
}
export function appraisalSignablePayload(a: JsonObject): JsonObject {
  const x={...a}; delete x.signature;
  return {...x,domain_separator:"authichain-si-appraisal/1"};
}
export function requestSignablePayload(r: JsonObject): JsonObject {
  const x={...r}; delete x.agent_signature;
  return {domain_separator:"authichain-si-broker-request/1",request:x};
}
export async function actionDigest(a: BrokerAction): Promise<string> {
  return sha256(canonicalJson({operation:a.operation,target:a.target,mode:a.mode,request_digest:a.request_digest??null}));
}
export function isObject(v: unknown): v is JsonObject { return !!v && typeof v==="object" && !Array.isArray(v); }
