/**
 * A2A v1.0 §8.4 Agent Card JWS signer abstraction.
 *
 * Deliberately not wired into the public Agent Card route. Production signing
 * remains disabled until a dedicated Agent Card key is provisioned, published,
 * and independently verified. The receipt key is not an eligible input.
 *
 * The caller supplies a resolver so key loading stays outside this module.
 * This keeps filesystem paths out of the Worker runtime and makes secret
 * access an explicit adapter concern.
 */
import { RECEIPT_PUBLIC_KID } from "./protocol-jwks-route";

export type AgentCardSigningKeyDescriptor = {
  kid: string;
  alg: string;
  privateKeyPath: string;
};

export type AgentCardSignature = {
  protected: string;
  signature: string;
};

export type AgentCardPrivateKeyResolver = (
  descriptor: AgentCardSigningKeyDescriptor
) => Promise<CryptoKey>;

export const AGENT_CARD_PRODUCTION_SIGNING_ENABLED = false;

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/**
 * RFC 8785-compatible canonical JSON for JSON data values.
 * JSON.stringify supplies ECMAScript number serialization; object keys are
 * sorted by UTF-16 code units as required by JCS.
 */
export function canonicalizeAgentCard(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("JCS does not permit non-finite numbers");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => {
      if (item === undefined) throw new Error("JCS does not permit undefined array items");
      return canonicalizeAgentCard(item);
    }).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map(key => {
      const item = record[key];
      if (item === undefined) throw new Error("JCS does not permit undefined object values");
      return `${JSON.stringify(key)}:${canonicalizeAgentCard(item)}`;
    }).join(",")}}`;
  }
  throw new Error("JCS accepts JSON values only");
}

function signingPayload(agentCard: Record<string, unknown>): string {
  const { signatures: _excluded, ...unsignedCard } = agentCard;
  return base64url(new TextEncoder().encode(canonicalizeAgentCard(unsignedCard)));
}

function validateDescriptors(
  descriptors: AgentCardSigningKeyDescriptor[]
): void {
  const kids = new Set<string>();
  for (const descriptor of descriptors) {
    const trimmedKid = descriptor.kid.trim();
    if (!trimmedKid) throw new Error("Agent Card signing kid is required");
    if (descriptor.kid !== trimmedKid) {
      throw new Error("Agent Card signing kid must not have leading or trailing whitespace");
    }
    if (!descriptor.privateKeyPath.trim()) throw new Error("privateKeyPath is required");
    if (trimmedKid === RECEIPT_PUBLIC_KID) {
      throw new Error("receipt signing kid is not eligible for Agent Card signing");
    }
    if (descriptor.alg !== "EdDSA") {
      throw new Error(`unsupported Agent Card signing algorithm: ${descriptor.alg}`);
    }
    if (kids.has(trimmedKid)) {
      throw new Error(`duplicate Agent Card signing kid: ${trimmedKid}`);
    }
    kids.add(trimmedKid);
  }
}

/**
 * Produce one RFC 7515 flattened JWS component per configured key.
 * Returns no signatures unless explicitly enabled by the caller.
 */
export async function createAgentCardSignatures(
  agentCard: Record<string, unknown>,
  descriptors: AgentCardSigningKeyDescriptor[],
  resolvePrivateKey: AgentCardPrivateKeyResolver,
  enabled = AGENT_CARD_PRODUCTION_SIGNING_ENABLED
): Promise<AgentCardSignature[]> {
  if (!enabled) return [];
  validateDescriptors(descriptors);
  const payload = signingPayload(agentCard);
  const signatures: AgentCardSignature[] = [];

  for (const descriptor of descriptors) {
    const protectedHeader = base64url(
      new TextEncoder().encode(JSON.stringify({
        alg: descriptor.alg,
        typ: "JOSE",
        kid: descriptor.kid,
      }))
    );
    const signingInput = new TextEncoder().encode(`${protectedHeader}.${payload}`);
    const privateKey = await resolvePrivateKey(descriptor);
    if (privateKey.type !== "private" || !privateKey.usages.includes("sign")) {
      throw new Error(`resolved key cannot sign for kid: ${descriptor.kid}`);
    }
    if (privateKey.algorithm.name !== "Ed25519") {
      throw new Error(
        `resolved key algorithm must be Ed25519 for kid: ${descriptor.kid} (got ${privateKey.algorithm.name})`
      );
    }
    const signature = await crypto.subtle.sign(
      { name: "Ed25519" },
      privateKey,
      signingInput
    );
    signatures.push({
      protected: protectedHeader,
      signature: base64url(new Uint8Array(signature)),
    });
  }
  return signatures;
}
