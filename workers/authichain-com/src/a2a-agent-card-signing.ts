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
export const AGENT_CARD_JWKS_URL = "https://authichain.com/.well-known/jwks.json";

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/** Narrow guard for Protobuf JSON object values. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function omitEmptyRepeated(record: Record<string, unknown>, field: string): void {
  if (Array.isArray(record[field]) && (record[field] as unknown[]).length === 0) {
    delete record[field];
  }
}

function requireString(record: Record<string, unknown>, field: string, label: string): void {
  if (!Object.prototype.hasOwnProperty.call(record, field) || typeof record[field] !== "string") {
    throw new Error(label + " required field is missing or invalid: " + field);
  }
}

function normalizeSecurityRequirements(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((item, index) => {
    if (!isRecord(item)) throw new Error("SecurityRequirement is invalid at index " + index);
    const requirement = { ...item };
    if (isRecord(requirement.schemes)) {
      const schemes: Record<string, unknown> = { ...requirement.schemes };
      for (const [name, rawList] of Object.entries(schemes)) {
        if (!isRecord(rawList)) continue;
        const list = { ...rawList };
        omitEmptyRepeated(list, "list");
        schemes[name] = list;
      }
      if (Object.keys(schemes).length === 0) delete requirement.schemes;
      else requirement.schemes = schemes;
    }
    return requirement;
  });
}

/**
 * Apply A2A v1.0 Protobuf field-presence rules before RFC 8785 JCS.
 * Explicit optional defaults remain; non-optional scalar defaults and empty
 * non-required repeated/map fields are omitted. Unknown extension fields are
 * preserved so the signature covers all of the served JSON.
 */
export function normalizeAgentCardForSigning(input: Record<string, unknown>): Record<string, unknown> {
  const card: Record<string, unknown> = { ...input };
  delete card.signatures;

  for (const field of ["name", "description", "version"]) {
    requireString(card, field, "AgentCard");
  }
  for (const field of ["supportedInterfaces", "defaultInputModes", "defaultOutputModes", "skills"]) {
    if (!Array.isArray(card[field])) {
      throw new Error("AgentCard required repeated field is missing or invalid: " + field);
    }
  }
  if (!isRecord(card.capabilities)) {
    throw new Error("AgentCard required field is missing or invalid: capabilities");
  }

  card.supportedInterfaces = (card.supportedInterfaces as unknown[]).map((item, index) => {
    if (!isRecord(item)) throw new Error("AgentInterface is invalid at index " + index);
    for (const field of ["url", "protocolBinding", "protocolVersion"]) {
      requireString(item, field, "AgentInterface");
    }
    const value = { ...item };
    if (value.tenant === "") delete value.tenant;
    return value;
  });

  const capabilities: Record<string, unknown> = { ...card.capabilities };
  omitEmptyRepeated(capabilities, "extensions");
  if (Array.isArray(capabilities.extensions)) {
    capabilities.extensions = (capabilities.extensions as unknown[]).map((item, index) => {
      if (!isRecord(item)) throw new Error("AgentExtension is invalid at index " + index);
      const value = { ...item };
      if (value.uri === "") delete value.uri;
      if (value.description === "") delete value.description;
      if (value.required === false) delete value.required;
      return value;
    });
  }
  // streaming, pushNotifications and extendedAgentCard are optional bools:
  // if they are present, even an explicit false must remain in the payload.
  card.capabilities = capabilities;

  card.skills = (card.skills as unknown[]).map((item, index) => {
    if (!isRecord(item)) throw new Error("AgentSkill is invalid at index " + index);
    for (const field of ["id", "name", "description"]) {
      requireString(item, field, "AgentSkill");
    }
    if (!Array.isArray(item.tags)) {
      throw new Error("AgentSkill required repeated field is missing or invalid: tags");
    }
    const value = { ...item };
    for (const field of ["examples", "inputModes", "outputModes", "securityRequirements"]) {
      omitEmptyRepeated(value, field);
    }
    if (Array.isArray(value.securityRequirements)) {
      value.securityRequirements = normalizeSecurityRequirements(value.securityRequirements);
    }
    return value;
  });

  omitEmptyRepeated(card, "securityRequirements");
  if (Array.isArray(card.securityRequirements)) {
    card.securityRequirements = normalizeSecurityRequirements(card.securityRequirements);
  }
  if (isRecord(card.securitySchemes) && Object.keys(card.securitySchemes).length === 0) {
    delete card.securitySchemes;
  }
  if (card.provider !== undefined) {
    if (!isRecord(card.provider)) throw new Error("AgentProvider must be a JSON object");
    const provider = { ...card.provider };
    requireString(provider, "url", "AgentProvider");
    requireString(provider, "organization", "AgentProvider");
    card.provider = provider;
  }
  return card;
}

/** RFC 8785 JCS over the A2A-normalized Agent Card JSON. */
export function canonicalizeAgentCard(value: unknown): string {
  if (!isRecord(value)) throw new Error("A2A AgentCard must be a JSON object");
  return canonicalizeJson(normalizeAgentCardForSigning(value));
}

/**
 * RFC 8785 JCS serialization: ECMAScript JSON number/string serialization and
 * lexicographic property ordering by UTF-16 code units.
 */
function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("JCS does not permit non-finite numbers");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(item => {
      if (item === undefined) throw new Error("JCS does not permit undefined array items");
      return canonicalizeJson(item);
    }).join(",") + "]";
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return "{" + keys.map(key => {
      const item = record[key];
      if (item === undefined) throw new Error("JCS does not permit undefined object values");
      return JSON.stringify(key) + ":" + canonicalizeJson(item);
    }).join(",") + "}";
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
        jku: AGENT_CARD_JWKS_URL,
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
