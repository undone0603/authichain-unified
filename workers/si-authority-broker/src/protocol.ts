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
export type RevocationAck = { delegation_jti:string; owner_subject:string; owner_key_id:string; revoked_at:string; revocation_digest:string; recorded_at:string };
export type DispatchAck = { protocol_version:string; dispatch_id:string; request_id:string; redemption_request_id:string; agent_subject:string; receipt_id:string; action_digest:string; consumed_at:string; expires_at:string };
export type BrokerConfig = {
  audience: string; ownerSubject: string; ownerIssuer: string; ownerKeyId: string;
  ownerPublicKey: string; ownerFingerprintPin: string; agentSubject: string;
  agentIssuer: string; agentKeyId: string; agentPublicKey: string;
  appraiserSubject: string; appraiserKeyId: string; appraiserPublicKey: string;
  brokerKeyId: string; brokerPublicKey: string; brokerPrivateKey: string;
};
export class BrokerDenied extends Error {
  readonly reason: string;
  readonly status: number;
  constructor(reason: string, status = 403) {
    super(reason);
    this.name = "BrokerDenied";
    this.reason = reason;
    this.status = status;
  }
}
const numericLexemes = new WeakMap<object, Map<string,string>>();
function copyNumericLexemes(from:object,to:object):void {
  const fields=numericLexemes.get(from);
  if(fields) numericLexemes.set(to,new Map(fields));
}
export function parseJsonPreservingNumbers(source:string):unknown {
  let i=0;
  const ws=()=>{while(i<source.length&&/\s/.test(source[i]))i++;};
  const string=():string=>{
    const begin=i++;
    while(i<source.length) {
      const ch=source[i++];
      if(ch==='"') return JSON.parse(source.slice(begin,i));
      if(ch==="\\") i++;
    }
    throw new Error("unterminated JSON string");
  };
  const value=(parent?:object,key?:string):unknown=>{
    ws(); const ch=source[i];
    if(ch==="{") {
      i++; const obj:Record<string,unknown>=Object.create(null); numericLexemes.set(obj,new Map()); ws();
      if(source[i]==="}") {i++;return obj;}
      while(i<source.length) {
        ws(); if(source[i]!=='"') throw new Error("invalid JSON object key");
        const k=string(); ws(); if(source[i++]!==":") throw new Error("missing JSON colon");
        obj[k]=value(obj,k); ws();
        if(source[i]==="}") {i++;return obj;}
        if(source[i++]!==",") throw new Error("invalid JSON object separator");
      }
      throw new Error("unterminated JSON object");
    }
    if(ch==="[") {
      i++; const arr:unknown[]=[]; numericLexemes.set(arr,new Map()); ws();
      if(source[i]==="]") {i++;return arr;}
      while(i<source.length) {
        const k=String(arr.length); arr.push(value(arr,k)); ws();
        if(source[i]==="]") {i++;return arr;}
        if(source[i++]!==",") throw new Error("invalid JSON array separator");
      }
      throw new Error("unterminated JSON array");
    }
    if(ch==='"') return string();
    for(const [token,result] of [["true",true],["false",false],["null",null]] as const) {
      if(source.slice(i,i+token.length)===token) {i+=token.length;return result;}
    }
    const match=source.slice(i).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if(match) {
      i+=match[0].length;
      const n=Number(match[0]); if(!Number.isFinite(n)) throw new Error("non-finite JSON number");
      if(parent&&key!==undefined) numericLexemes.get(parent)?.set(key,match[0]);
      return n;
    }
    throw new Error("invalid JSON value");
  };
  const result=value(); ws();
  if(i!==source.length) throw new Error("trailing JSON data");
  return result;
}
export function canonicalJson(value:unknown):string {
  const emit=(v:unknown,parent?:object,key?:string):string=>{
    if(v===null) return "null";
    if(typeof v==="string"||typeof v==="boolean") return JSON.stringify(v);
    if(typeof v==="number") {
      if(!Number.isFinite(v)) throw new Error("non-finite number");
      const raw=parent&&key!==undefined?numericLexemes.get(parent)?.get(key):undefined;
      return raw!==undefined&&Number(raw)===v?raw:JSON.stringify(v);
    }
    if(Array.isArray(v)) return "["+v.map((x,i)=>emit(x,v,String(i))).join(",")+"]";
    if(typeof v==="object") {
      const obj=v as Record<string,unknown>;
      return "{"+Object.keys(obj).sort().map(k=>JSON.stringify(k)+":"+emit(obj[k],obj,k)).join(",")+"}";
    }
    throw new Error("unsupported canonical JSON value");
  };
  return emit(value);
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
function base58(bytes:Uint8Array):string {
  const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let zeros=0; while(zeros<bytes.length&&bytes[zeros]===0) zeros++;
  const digits:number[]=[];
  for(let i=zeros;i<bytes.length;i++) {
    let carry=bytes[i];
    for(let j=0;j<digits.length;j++) { carry+=digits[j]<<8; digits[j]=carry%58; carry=Math.floor(carry/58); }
    while(carry>0) { digits.push(carry%58); carry=Math.floor(carry/58); }
  }
  return "1".repeat(zeros)+digits.reverse().map(d=>alphabet[d]).join("");
}
export function ed25519DidKey(rawBase64:string):string {
  const raw=fromBase64(rawBase64);
  if(raw.length!==32) throw new Error("Ed25519 public key must be 32 bytes");
  const multicodec=new Uint8Array(34); multicodec[0]=0xed; multicodec[1]=0x01; multicodec.set(raw,2);
  return "did:key:z"+base58(multicodec);
}
export function parseTime(v: unknown): number {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(v) || !Number.isFinite(Date.parse(v))) throw new BrokerDenied("timestamp must be timezone-aware ISO-8601");
  return Date.parse(v);
}
export function ownerSignableEnvelope(e: JsonObject): JsonObject {
  const x={...e}; copyNumericLexemes(e,x); delete x.owner_signature;
  return {domain_separator:"authichain-si-task-envelope/1",envelope:x};
}
export function appraisalSignablePayload(a: JsonObject): JsonObject {
  const x={...a}; copyNumericLexemes(a,x); delete x.signature;
  return {...x,domain_separator:"authichain-si-appraisal/1"};
}
export function dispatchConsumeSignablePayload(r: JsonObject): JsonObject {
  const x={...r}; copyNumericLexemes(r,x); delete x.agent_signature;
  return {domain_separator:"authichain-si-dispatch-consume/1",request:x};
}
export function requestSignablePayload(r: JsonObject): JsonObject {
  const x={...r}; copyNumericLexemes(r,x); delete x.agent_signature;
  return {domain_separator:"authichain-si-broker-request/1",request:x};
}
export async function actionDigest(a: BrokerAction): Promise<string> {
  return sha256(canonicalJson({operation:a.operation,target:a.target,mode:a.mode,request_digest:a.request_digest??null}));
}
export function isObject(v: unknown): v is JsonObject { return !!v && typeof v==="object" && !Array.isArray(v); }
