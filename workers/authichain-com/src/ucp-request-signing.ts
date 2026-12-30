/**
 * Outbound RFC 9421 (HTTP Message Signatures) + RFC 9530 (Digest Fields)
 * request signing helper for UCP MCP calls using ES256 (ECDSA P-256 / SHA-256)
 * with fixed-width raw 64-byte `r || s` signatures.
 *
 * Uses Web Crypto only (zero Node-only imports) so it runs directly inside
 * Cloudflare Workers and Node 20+.
 */
import {
  UCP_ES256_PUBLIC_KID,
  importUcpSigningKey,
  type UcpSigningEnv,
} from "./ucp-profile-route";

export const UCP_AGENT_PROFILE_URL = "https://authichain.com/.well-known/ucp";
export const UCP_AGENT_HEADER_VALUE = `profile="${UCP_AGENT_PROFILE_URL}"`;
export const UCP_SIGNATURE_ALG = "ecdsa-p256-sha256";
export const UCP_DEFAULT_SIGNATURE_LABEL = "sig1";

const BASE_COVERED_COMPONENTS = [
  "@method",
  "@authority",
  "@path",
  "ucp-agent",
  "content-digest",
  "content-type",
] as const;

export interface SignUcpMcpRequestOptions {
  url: string | URL;
  body: string | Uint8Array | Record<string, unknown>;
  env: UcpSigningEnv;
  idempotencyKey?: string;
  /** Defaults to the published ES256 kid in draft-ucp-agent-profile.json. */
  expectedKid?: string;
  /** Defaults to "POST". */
  method?: string;
  /** Defaults to "application/json". */
  contentType?: string;
  /** Defaults to UCP_AGENT_PROFILE_URL. */
  profileUrl?: string;
  /** Defaults to "sig1". */
  label?: string;
  /** Unix epoch seconds. Defaults to Math.floor(Date.now() / 1000). */
  created?: number;
  /** Optional unix epoch seconds expiration. */
  expires?: number;
  /** Optional RFC 9421 nonce. */
  nonce?: string;
}

export interface SignedUcpMcpRequest {
  url: string;
  method: string;
  body: Uint8Array;
  headers: Record<string, string>;
  kid: string;
  created: number;
  coveredComponents: string[];
  signatureBase: string;
  signatureBytes: Uint8Array;
}

export interface UcpPublicJwk {
  kid: string;
  kty: string;
  crv: string;
  x: string;
  y: string;
  use?: string;
  alg?: string;
}

export interface VerifyUcpMcpRequestOptions {
  url: string | URL;
  method?: string;
  body: string | Uint8Array | Record<string, unknown>;
  headers: Headers | Record<string, string>;
  publicJwk: UcpPublicJwk;
  label?: string;
  /** Optional unix epoch seconds for expires evaluation (defaults to current time). */
  now?: number;
}

export interface VerifyUcpMcpRequestResult {
  valid: boolean;
  reason?: string;
  kid?: string;
  coveredComponents?: string[];
}

const HEADER_VALUE_UNSAFE = /[\r\n]/;
const LABEL_PATTERN = /^[a-z][a-z0-9_.*-]*$/;

function assertCleanHeaderValue(name: string, value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${name} must be non-empty`);
  }
  if (HEADER_VALUE_UNSAFE.test(value)) {
    throw new Error(`${name} must not contain CR or LF characters`);
  }
  return trimmed;
}

function assertCleanLabel(label: string): string {
  if (!LABEL_PATTERN.test(label)) {
    throw new Error(`Invalid RFC 9421 signature label: ${label}`);
  }
  return label;
}

function assertSafeStructuredString(name: string, value: string): string {
  const clean = assertCleanHeaderValue(name, value);
  if (clean.includes('"') || clean.includes("\\")) {
    throw new Error(`${name} must not contain quotes or backslashes`);
  }
  return clean;
}

function parseHttpsUrl(input: string | URL): URL {
  const parsed = input instanceof URL ? new URL(input.toString()) : new URL(input);
  if (parsed.protocol !== "https:") {
    throw new Error(`UCP MCP request URL must use https: (got ${parsed.protocol})`);
  }
  return parsed;
}

function encodeBody(
  body: string | Uint8Array | Record<string, unknown>
): Uint8Array {
  if (body instanceof Uint8Array) {
    return new Uint8Array(body);
  }
  if (typeof body === "string") {
    return new TextEncoder().encode(body);
  }
  return new TextEncoder().encode(JSON.stringify(body));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function readDerLength(bytes: Uint8Array, offset: number): { length: number; nextOffset: number } {
  if (offset >= bytes.length) {
    throw new Error("Truncated DER signature length");
  }
  const first = bytes[offset]!;
  if ((first & 0x80) === 0) {
    return { length: first, nextOffset: offset + 1 };
  }
  const octets = first & 0x7f;
  if (octets === 0 || octets > 2 || offset + 1 + octets > bytes.length) {
    throw new Error("Invalid DER signature length");
  }
  let length = 0;
  for (let i = 0; i < octets; i++) {
    length = (length << 8) | bytes[offset + 1 + i]!;
  }
  return { length, nextOffset: offset + 1 + octets };
}

function copyFixed32Integer(rawInt: Uint8Array, label: string): Uint8Array {
  let start = 0;
  while (start < rawInt.length - 1 && rawInt[start] === 0) {
    start++;
  }
  const stripped = rawInt.subarray(start);
  if (stripped.length > 32) {
    throw new Error(`DER ECDSA ${label} component exceeds 32 bytes`);
  }
  const out = new Uint8Array(32);
  out.set(stripped, 32 - stripped.length);
  return out;
}

/**
 * Ensures an ES256 signature is fixed-width raw IEEE P1363 64-byte `r || s`.
 * Web Crypto produces 64 bytes directly; ASN.1 DER signatures are converted.
 */
export function normalizeEs256SignatureToRaw64(sigBytes: Uint8Array): Uint8Array {
  if (sigBytes.length === 64) {
    return new Uint8Array(sigBytes);
  }
  if (sigBytes.length < 8 || sigBytes[0] !== 0x30) {
    throw new Error(
      `ES256 signature must be 64-byte raw r||s or valid ASN.1 DER (got ${sigBytes.length} bytes)`
    );
  }

  const seq = readDerLength(sigBytes, 1);
  if (seq.nextOffset + seq.length !== sigBytes.length) {
    throw new Error("Invalid ASN.1 DER signature sequence length");
  }

  let cursor = seq.nextOffset;
  if (sigBytes[cursor] !== 0x02) {
    throw new Error("Invalid ASN.1 DER signature: missing INTEGER r");
  }
  const rLen = readDerLength(sigBytes, cursor + 1);
  const rEnd = rLen.nextOffset + rLen.length;
  if (rLen.length === 0 || rEnd > sigBytes.length) {
    throw new Error("Invalid ASN.1 DER signature: invalid INTEGER r length");
  }
  const r = copyFixed32Integer(sigBytes.subarray(rLen.nextOffset, rEnd), "r");

  cursor = rEnd;
  if (sigBytes[cursor] !== 0x02) {
    throw new Error("Invalid ASN.1 DER signature: missing INTEGER s");
  }
  const sLen = readDerLength(sigBytes, cursor + 1);
  const sEnd = sLen.nextOffset + sLen.length;
  if (sLen.length === 0 || sEnd !== sigBytes.length) {
    throw new Error("Invalid ASN.1 DER signature: invalid INTEGER s length");
  }
  const s = copyFixed32Integer(sigBytes.subarray(sLen.nextOffset, sEnd), "s");

  const out = new Uint8Array(64);
  out.set(r, 0);
  out.set(s, 32);
  return out;
}

async function computeContentDigestHeader(bodyBytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", toArrayBuffer(bodyBytes));
  return `sha-256=:${bytesToBase64(new Uint8Array(hash))}:`;
}

function getHeaderLower(
  headers: Headers | Record<string, string>,
  lowerName: string
): string | null {
  if (headers instanceof Headers) {
    return headers.get(lowerName);
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lowerName) {
      return v;
    }
  }
  return null;
}

function resolveComponentValue(
  component: string,
  method: string,
  parsedUrl: URL,
  headers: Headers | Record<string, string>
): string {
  switch (component) {
    case "@method":
      return method.toUpperCase();
    case "@authority":
      return parsedUrl.host;
    case "@path":
      return parsedUrl.pathname || "/";
    case "@query":
      return parsedUrl.search || "?";
    default: {
      const value = getHeaderLower(headers, component);
      if (value === null) {
        throw new Error(`Missing covered header component: ${component}`);
      }
      return value.trim();
    }
  }
}

function buildSignatureParams(
  coveredComponents: readonly string[],
  params: { created: number; keyid: string; alg: string; expires?: number; nonce?: string }
): string {
  const inner = coveredComponents.map(c => `"${c}"`).join(" ");
  let out = `(${inner});created=${params.created};keyid="${params.keyid}";alg="${params.alg}"`;
  if (params.expires !== undefined) {
    out += `;expires=${params.expires}`;
  }
  if (params.nonce !== undefined) {
    out += `;nonce="${params.nonce}"`;
  }
  return out;
}

function buildSignatureBase(
  coveredComponents: readonly string[],
  signatureParams: string,
  method: string,
  parsedUrl: URL,
  headers: Headers | Record<string, string>
): string {
  const lines = coveredComponents.map(component => {
    const value = resolveComponentValue(component, method, parsedUrl, headers);
    return `"${component}": ${value}`;
  });
  lines.push(`"@signature-params": ${signatureParams}`);
  return lines.join("\n");
}

function splitStructuredMembers(headerValue: string, delimiter: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let inQuotes = false;
  let escaped = false;
  for (let i = 0; i < headerValue.length; i++) {
    const ch = headerValue[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inQuotes) {
      if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inQuotes = false;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      parts.push(headerValue.slice(start, i));
      start = i + 1;
    }
  }
  if (inQuotes || escaped) {
    throw new Error("Unterminated quoted string in structured header");
  }
  parts.push(headerValue.slice(start));
  return parts;
}

function parseLabeledMember(headerValue: string, label: string): string | null {
  let parts: string[];
  try {
    parts = splitStructuredMembers(headerValue, ",");
  } catch {
    return null;
  }
  const prefix = `${label}=`;
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length);
    }
  }
  return null;
}

function parseSignatureParams(
  signatureParams: string
): {
  coveredComponents: string[];
  keyid?: string;
  alg?: string;
  created?: number;
  expires?: number;
} {
  const trimmed = signatureParams.trim();
  const match = /^\(([^)]*)\)([\s\S]*)$/.exec(trimmed);
  if (!match) {
    throw new Error("Malformed Signature-Input parameters");
  }
  const innerList = match[1]!.trim();
  const coveredComponents: string[] = [];
  if (innerList.length > 0) {
    const tokens = innerList.split(/\s+/);
    for (const token of tokens) {
      const m = /^"([^"]+)"$/.exec(token);
      if (!m) {
        throw new Error(`Malformed covered component identifier: ${token}`);
      }
      coveredComponents.push(m[1]!);
    }
  }

  let keyid: string | undefined;
  let alg: string | undefined;
  let created: number | undefined;
  let expires: number | undefined;
  const paramStr = match[2] ?? "";
  if (paramStr) {
    if (!paramStr.startsWith(";")) {
      throw new Error("Malformed Signature-Input parameters");
    }
    for (const seg of splitStructuredMembers(paramStr.slice(1), ";")) {
      const eq = seg.indexOf("=");
      if (eq <= 0) continue;
      const k = seg.slice(0, eq).trim();
      const rawVal = seg.slice(eq + 1).trim();
      if (k === "keyid") {
        keyid = rawVal.replace(/^"|"$/g, "");
      } else if (k === "alg") {
        alg = rawVal.replace(/^"|"$/g, "");
      } else if (k === "created") {
        const n = Number(rawVal);
        if (!Number.isInteger(n)) {
          throw new Error(`Invalid created parameter: ${rawVal}`);
        }
        created = n;
      } else if (k === "expires") {
        const n = Number(rawVal);
        if (!Number.isInteger(n) || n < 0) {
          throw new Error(`Invalid expires parameter: ${rawVal}`);
        }
        expires = n;
      }
    }
  }
  return { coveredComponents, keyid, alg, created, expires };
}

/**
 * Signs an outbound UCP MCP request per RFC 9421 + RFC 9530 using ES256
 * (fixed-width raw 64-byte `r || s`).
 */
export async function signUcpMcpRequest(
  options: SignUcpMcpRequestOptions
): Promise<SignedUcpMcpRequest> {
  const parsedUrl = parseHttpsUrl(options.url);
  const method = assertCleanHeaderValue("method", options.method ?? "POST").toUpperCase();
  const contentType = assertCleanHeaderValue(
    "contentType",
    options.contentType ?? "application/json"
  );
  const profileUrl = assertSafeStructuredString(
    "profileUrl",
    options.profileUrl ?? UCP_AGENT_PROFILE_URL
  );
  const label = assertCleanLabel(options.label ?? UCP_DEFAULT_SIGNATURE_LABEL);

  const idempotencyKey =
    options.idempotencyKey !== undefined
      ? assertCleanHeaderValue("idempotencyKey", options.idempotencyKey)
      : undefined;

  const created = options.created ?? Math.floor(Date.now() / 1000);
  if (!Number.isInteger(created) || created < 0) {
    throw new Error("created must be a non-negative integer unix timestamp");
  }
  if (options.expires !== undefined && (!Number.isInteger(options.expires) || options.expires < created)) {
    throw new Error("expires must be an integer unix timestamp >= created");
  }
  const nonce =
    options.nonce !== undefined
      ? assertSafeStructuredString("nonce", options.nonce)
      : undefined;

  const expectedKid = options.expectedKid ?? UCP_ES256_PUBLIC_KID;
  const { key, kid } = await importUcpSigningKey(options.env, expectedKid);

  const bodyBytes = encodeBody(options.body);
  const contentDigest = await computeContentDigestHeader(bodyBytes);
  const ucpAgent = `profile="${profileUrl}"`;

  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Content-Digest": contentDigest,
    "UCP-Agent": ucpAgent,
  };

  const coveredComponents: string[] = [...BASE_COVERED_COMPONENTS];
  if (parsedUrl.search !== "") {
    coveredComponents.splice(3, 0, "@query");
  }
  if (idempotencyKey !== undefined) {
    headers["Idempotency-Key"] = idempotencyKey;
    coveredComponents.push("idempotency-key");
  }

  const signatureParams = buildSignatureParams(coveredComponents, {
    created,
    keyid: assertSafeStructuredString("kid", kid),
    alg: UCP_SIGNATURE_ALG,
    expires: options.expires,
    nonce,
  });

  const signatureBase = buildSignatureBase(
    coveredComponents,
    signatureParams,
    method,
    parsedUrl,
    headers
  );

  const baseBytes = new TextEncoder().encode(signatureBase);
  const rawSigBuffer = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    toArrayBuffer(baseBytes)
  );
  const signatureBytes = normalizeEs256SignatureToRaw64(new Uint8Array(rawSigBuffer));

  headers["Signature-Input"] = `${label}=${signatureParams}`;
  headers["Signature"] = `${label}=:${bytesToBase64(signatureBytes)}:`;

  return {
    url: parsedUrl.toString(),
    method,
    body: bodyBytes,
    headers,
    kid,
    created,
    coveredComponents,
    signatureBase,
    signatureBytes,
  };
}

/**
 * Verifies an RFC 9421 + RFC 9530 ES256-signed UCP MCP request against a public
 * EC P-256 JWK. Rejects non-64-byte signatures and digest/component tampering.
 */
export async function verifyUcpMcpRequest(
  options: VerifyUcpMcpRequestOptions
): Promise<VerifyUcpMcpRequestResult> {
  const { publicJwk } = options;
  if (publicJwk.kty !== "EC" || publicJwk.crv !== "P-256") {
    return { valid: false, reason: "invalid_public_jwk" };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = parseHttpsUrl(options.url);
  } catch {
    return { valid: false, reason: "invalid_url" };
  }

  const method = (options.method ?? "POST").toUpperCase();
  const label = options.label ?? UCP_DEFAULT_SIGNATURE_LABEL;
  const bodyBytes = encodeBody(options.body);

  const contentDigest = getHeaderLower(options.headers, "content-digest");
  if (!contentDigest) {
    return { valid: false, reason: "missing_content_digest" };
  }
  const expectedDigest = await computeContentDigestHeader(bodyBytes);
  if (contentDigest.trim() !== expectedDigest) {
    return { valid: false, reason: "content_digest_mismatch" };
  }

  const sigInputHeader = getHeaderLower(options.headers, "signature-input");
  const sigHeader = getHeaderLower(options.headers, "signature");
  if (!sigInputHeader || !sigHeader) {
    return { valid: false, reason: "missing_signature_headers" };
  }

  const signatureParams = parseLabeledMember(sigInputHeader, label);
  const sigMember = parseLabeledMember(sigHeader, label);
  if (!signatureParams || !sigMember) {
    return { valid: false, reason: "missing_signature_label" };
  }

  const sigByteSeqMatch = /^:([A-Za-z0-9+/=]+):$/.exec(sigMember.trim());
  if (!sigByteSeqMatch) {
    return { valid: false, reason: "malformed_signature_bytes" };
  }

  let sigBytes: Uint8Array;
  try {
    sigBytes = base64ToBytes(sigByteSeqMatch[1]!);
  } catch {
    return { valid: false, reason: "invalid_signature_base64" };
  }
  if (sigBytes.length !== 64) {
    return { valid: false, reason: "invalid_signature_length" };
  }

  let parsedParams: ReturnType<typeof parseSignatureParams>;
  try {
    parsedParams = parseSignatureParams(signatureParams);
  } catch {
    return { valid: false, reason: "malformed_signature_input" };
  }

  if (parsedParams.alg !== UCP_SIGNATURE_ALG) {
    return { valid: false, reason: "unsupported_signature_alg" };
  }
  if (parsedParams.keyid !== publicJwk.kid) {
    return { valid: false, reason: "kid_mismatch" };
  }
  if (parsedParams.expires !== undefined) {
    if (
      parsedParams.created !== undefined &&
      parsedParams.expires < parsedParams.created
    ) {
      return { valid: false, reason: "invalid_signature_window" };
    }
    const now = options.now ?? Math.floor(Date.now() / 1000);
    if (now >= parsedParams.expires) {
      return { valid: false, reason: "signature_expired" };
    }
  }
  const coveredSet = new Set(parsedParams.coveredComponents);
  if (coveredSet.size !== parsedParams.coveredComponents.length) {
    return { valid: false, reason: "duplicate_covered_component" };
  }
  for (const required of BASE_COVERED_COMPONENTS) {
    if (!coveredSet.has(required)) {
      return { valid: false, reason: "missing_required_component" };
    }
  }
  if (
    getHeaderLower(options.headers, "idempotency-key") !== null &&
    !coveredSet.has("idempotency-key")
  ) {
    return { valid: false, reason: "missing_idempotency_key_component" };
  }
  if (parsedUrl.search !== "" && !coveredSet.has("@query")) {
    return { valid: false, reason: "missing_query_component" };
  }

  let signatureBase: string;
  try {
    signatureBase = buildSignatureBase(
      parsedParams.coveredComponents,
      signatureParams,
      method,
      parsedUrl,
      options.headers
    );
  } catch {
    return { valid: false, reason: "missing_covered_component" };
  }

  const pubKey = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x: publicJwk.x, y: publicJwk.y },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"]
  );

  const ok = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    pubKey,
    toArrayBuffer(sigBytes),
    toArrayBuffer(new TextEncoder().encode(signatureBase))
  );

  if (!ok) {
    return {
      valid: false,
      reason: "signature_verification_failed",
      kid: parsedParams.keyid,
      coveredComponents: parsedParams.coveredComponents,
    };
  }

  return {
    valid: true,
    kid: parsedParams.keyid,
    coveredComponents: parsedParams.coveredComponents,
  };
}
