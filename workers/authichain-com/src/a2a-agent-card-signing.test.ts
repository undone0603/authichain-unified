import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AGENT_CARD_JWKS_URL,
  AGENT_CARD_PRODUCTION_SIGNING_ENABLED,
  canonicalizeAgentCard,
  createAgentCardSignatures,
  normalizeAgentCardForSigning,
  type AgentCardSigningKeyDescriptor,
} from "./a2a-agent-card-signing";
import { RECEIPT_PUBLIC_KID } from "./protocol-jwks-route";

const fixture = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "a2a-agent-card-signing.json"), "utf8")
) as Record<string, unknown>;

function decodeBase64url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
}

function encodeBase64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).split("=").join("").split("+").join("-").split("/").join("_");
}

function protectedHeader(signature: { protected: string }) {
  return JSON.parse(new TextDecoder().decode(decodeBase64url(signature.protected)));
}

describe("A2A Agent Card JWS signer abstraction", () => {
  it("keeps production signing disabled and does not resolve keys", async () => {
    let resolved = false;
    const signatures = await createAgentCardSignatures(
      fixture,
      [{ kid: "agent-card-test", alg: "EdDSA", privateKeyPath: "/not-loaded/test-key.pk8" }],
      async () => {
        resolved = true;
        throw new Error("must not be called");
      }
    );
    expect(AGENT_CARD_PRODUCTION_SIGNING_ENABLED).toBe(false);
    expect(signatures).toEqual([]);
    expect(resolved).toBe(false);
  });

  it("creates an independently verifiable Ed25519 JWS using the A2A signing input", async () => {
    const pair = await crypto.subtle.generateKey(
      { name: "Ed25519" },
      true,
      ["sign", "verify"]
    ) as CryptoKeyPair;
    const descriptor: AgentCardSigningKeyDescriptor = {
      kid: "agent-card-test-key",
      alg: "EdDSA",
      privateKeyPath: "/fixture/agent-card-test.pk8",
    };
    const signatures = await createAgentCardSignatures(
      fixture,
      [descriptor],
      async received => {
        expect(received).toEqual(descriptor);
        return pair.privateKey;
      },
      true
    );
    expect(signatures).toHaveLength(1);
    expect(protectedHeader(signatures[0]!)).toEqual({
      alg: "EdDSA",
      typ: "JOSE",
      kid: descriptor.kid,
      jku: AGENT_CARD_JWKS_URL,
    });

    const unsigned = { ...fixture };
    delete unsigned.signatures;
    const payload = encodeBase64url(
      new TextEncoder().encode(canonicalizeAgentCard(unsigned))
    );
    const signingInput = new TextEncoder().encode(
      `${signatures[0]!.protected}.${payload}`
    );
    expect(await crypto.subtle.verify(
      { name: "Ed25519" },
      pair.publicKey,
      decodeBase64url(signatures[0]!.signature),
      signingInput
    )).toBe(true);
  });

  it("signs and verifies non-ASCII UTF-8 Agent Card payloads using RFC 8785 bytes", async () => {
    const pair = await crypto.subtle.generateKey(
      { name: "Ed25519" },
      true,
      ["sign", "verify"]
    ) as CryptoKeyPair;
    const unicodeCard = {
      ...fixture,
      name: "AuthiChain — 验证中心 ✓",
      description: "日本語とCaféを含むテストカード",
    };
    const descriptor: AgentCardSigningKeyDescriptor = {
      kid: "agent-card-utf8-key",
      alg: "EdDSA",
      privateKeyPath: "/fixture/agent-card-utf8.pk8",
    };
    const [signature] = await createAgentCardSignatures(
      unicodeCard,
      [descriptor],
      async () => pair.privateKey,
      true
    );
    const payload = encodeBase64url(
      new TextEncoder().encode(canonicalizeAgentCard(unicodeCard))
    );
    const signingInput = new TextEncoder().encode(`${signature!.protected}.${payload}`);
    expect(await crypto.subtle.verify(
      { name: "Ed25519" },
      pair.publicKey,
      decodeBase64url(signature!.signature),
      signingInput
    )).toBe(true);
  });

  it("emits multiple signatures in descriptor order", async () => {
    const first = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
    const second = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
    const descriptors: AgentCardSigningKeyDescriptor[] = [
      { kid: "agent-card-a", alg: "EdDSA", privateKeyPath: "/fixture/a.pk8" },
      { kid: "agent-card-b", alg: "EdDSA", privateKeyPath: "/fixture/b.pk8" },
    ];
    const signatures = await createAgentCardSignatures(
      fixture,
      descriptors,
      async descriptor => descriptor.kid === "agent-card-a" ? first.privateKey : second.privateKey,
      true
    );
    expect(signatures.map(item => protectedHeader(item).kid)).toEqual([
      "agent-card-a",
      "agent-card-b",
    ]);
  });

  it("excludes an existing signatures property from the signed payload", async () => {
    const pair = await crypto.subtle.generateKey(
      { name: "Ed25519" }, true, ["sign", "verify"]
    ) as CryptoKeyPair;
    const cardWithPriorSignature = {
      ...fixture,
      signatures: [{ protected: "ignored", signature: "ignored" }],
    };
    const descriptor: AgentCardSigningKeyDescriptor = {
      kid: "agent-card-exclusion-test",
      alg: "EdDSA",
      privateKeyPath: "/fixture/exclusion.pk8",
    };
    const [signature] = await createAgentCardSignatures(
      cardWithPriorSignature,
      [descriptor],
      async () => pair.privateKey,
      true
    );
    const payload = encodeBase64url(
      new TextEncoder().encode(canonicalizeAgentCard(fixture))
    );
    const signingInput = new TextEncoder().encode(
      `${signature!.protected}.${payload}`
    );
    expect(await crypto.subtle.verify(
      { name: "Ed25519" },
      pair.publicKey,
      decodeBase64url(signature!.signature),
      signingInput
    )).toBe(true);
  });

  it("rejects duplicate kids and unsupported algorithms when enabled", async () => {
    const duplicate = [
      { kid: "same", alg: "EdDSA", privateKeyPath: "/a" },
      { kid: "same", alg: "EdDSA", privateKeyPath: "/b" },
    ] as AgentCardSigningKeyDescriptor[];
    await expect(createAgentCardSignatures(fixture, duplicate, async () => {
      throw new Error("must not resolve");
    }, true)).rejects.toThrow("duplicate Agent Card signing kid");

    await expect(createAgentCardSignatures(fixture, [
      { kid: "future-pq", alg: "ML-DSA-87", privateKeyPath: "/pq" },
    ] as unknown as AgentCardSigningKeyDescriptor[], async () => {
      throw new Error("must not resolve");
    }, true)).rejects.toThrow("unsupported Agent Card signing algorithm");
  });

  it("rejects empty or whitespace-padded kids and empty privateKeyPath", async () => {
    const neverResolve = async () => { throw new Error("must not resolve"); };

    await expect(createAgentCardSignatures(fixture, [
      { kid: "   ", alg: "EdDSA", privateKeyPath: "/a" },
    ], neverResolve, true)).rejects.toThrow("Agent Card signing kid is required");

    await expect(createAgentCardSignatures(fixture, [
      { kid: ` ${RECEIPT_PUBLIC_KID} `, alg: "EdDSA", privateKeyPath: "/receipt/key.pk8" },
    ], neverResolve, true)).rejects.toThrow("must not have leading or trailing whitespace");

    await expect(createAgentCardSignatures(fixture, [
      { kid: "same", alg: "EdDSA", privateKeyPath: "/a" },
      { kid: "same ", alg: "EdDSA", privateKeyPath: "/b" },
    ], neverResolve, true)).rejects.toThrow("must not have leading or trailing whitespace");

    await expect(createAgentCardSignatures(fixture, [
      { kid: "agent-card-empty-path", alg: "EdDSA", privateKeyPath: "   " },
    ], neverResolve, true)).rejects.toThrow("privateKeyPath is required");
  });

  it("rejects the receipt-only key for Agent Card signing", async () => {
    await expect(createAgentCardSignatures(fixture, [
      { kid: RECEIPT_PUBLIC_KID, alg: "EdDSA", privateKeyPath: "/receipt/key.pk8" },
    ], async () => { throw new Error("must not resolve receipt key"); }, true))
      .rejects.toThrow("receipt signing kid is not eligible");
  });

  it("rejects non-private keys and wrong-algorithm signing keys", async () => {
    const edPair = await crypto.subtle.generateKey(
      { name: "Ed25519" },
      true,
      ["sign", "verify"]
    ) as CryptoKeyPair;
    await expect(createAgentCardSignatures(fixture, [
      { kid: "agent-card-public-key", alg: "EdDSA", privateKeyPath: "/fixture/pub.spki" },
    ], async () => edPair.publicKey, true))
      .rejects.toThrow("resolved key cannot sign for kid: agent-card-public-key");

    const ecPair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"]
    ) as CryptoKeyPair;
    await expect(createAgentCardSignatures(fixture, [
      { kid: "agent-card-wrong-alg", alg: "EdDSA", privateKeyPath: "/fixture/p256.pk8" },
    ], async () => ecPair.privateKey, true))
      .rejects.toThrow("resolved key algorithm must be Ed25519 for kid: agent-card-wrong-alg (got ECDSA)");
  });

  it("rejects non-JSON values during JCS canonicalization", () => {
    expect(() => canonicalizeAgentCard({ ...fixture, invalid: Number.NaN }))
      .toThrow("non-finite numbers");
    expect(() => canonicalizeAgentCard({ ...fixture, invalid: undefined }))
      .toThrow("undefined object values");
    expect(() => canonicalizeAgentCard({ ...fixture, invalid: [1, undefined, 2] }))
      .toThrow("undefined array items");
  });
});



describe("A2A v1.0 §8.4 field-presence canonicalization", () => {
  it("omits non-optional defaults while retaining explicitly set optional false values", () => {
    const normalized = normalizeAgentCardForSigning({
      ...fixture,
      signatures: [{ protected: "ignored", signature: "ignored" }],
      documentationUrl: "",
      supportedInterfaces: [{
        url: "https://agent.example/a2a",
        protocolBinding: "JSONRPC",
        protocolVersion: "1.0",
        tenant: "",
      }],
      capabilities: {
        streaming: false,
        pushNotifications: false,
        extendedAgentCard: false,
        extensions: [{
          uri: "https://agent.example/ext",
          description: "Demo",
          required: false,
          params: {},
        }],
      },
      securityRequirements: [],
      skills: [{
        id: "one", name: "One", description: "One skill", tags: ["demo"],
        examples: [], inputModes: [], outputModes: [], securityRequirements: [],
      }],
    });

    expect(normalized.signatures).toBeUndefined();
    expect(normalized.documentationUrl).toBe("");
    expect(normalized.securityRequirements).toBeUndefined();
    expect((normalized.supportedInterfaces as Array<Record<string, unknown>>)[0]?.tenant).toBeUndefined();
    const capabilities = normalized.capabilities as Record<string, unknown>;
    expect(capabilities.streaming).toBe(false);
    expect(capabilities.pushNotifications).toBe(false);
    expect(capabilities.extendedAgentCard).toBe(false);
    const extension = (capabilities.extensions as Array<Record<string, unknown>>)[0]!;
    expect(extension.required).toBeUndefined();
    const skill = (normalized.skills as Array<Record<string, unknown>>)[0]!;
    expect(skill.examples).toBeUndefined();
    expect(skill.inputModes).toBeUndefined();
    expect(skill.outputModes).toBeUndefined();
    expect(skill.securityRequirements).toBeUndefined();
  });

  it("preserves required repeated fields when empty", () => {
    const normalized = normalizeAgentCardForSigning({
      ...fixture,
      supportedInterfaces: [],
      defaultInputModes: [],
      defaultOutputModes: [],
      skills: [],
    });
    expect(normalized.supportedInterfaces).toEqual([]);
    expect(normalized.defaultInputModes).toEqual([]);
    expect(normalized.defaultOutputModes).toEqual([]);
    expect(normalized.skills).toEqual([]);
  });

  it("preserves empty required AgentSkill tags and rejects an absent provider field", () => {
    const normalized = normalizeAgentCardForSigning({
      ...fixture,
      skills: [{
        id: "empty-tags",
        name: "Empty tags",
        description: "Tags are required even when the list is empty.",
        tags: [],
      }],
    });
    expect((normalized.skills as Array<Record<string, unknown>>)[0]?.tags).toEqual([]);
    expect(() => canonicalizeAgentCard({
      ...fixture,
      provider: { organization: "AuthiChain" },
    })).toThrow("AgentProvider required field is missing or invalid: url");
  });

  it("rejects omitted required AgentCard fields", () => {
    const incomplete = { ...fixture };
    delete incomplete.supportedInterfaces;
    expect(() => canonicalizeAgentCard(incomplete)).toThrow("supportedInterfaces");
  });
});
