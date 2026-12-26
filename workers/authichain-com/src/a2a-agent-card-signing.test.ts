import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AGENT_CARD_PRODUCTION_SIGNING_ENABLED,
  canonicalizeAgentCard,
  createAgentCardSignatures,
  type AgentCardSigningKeyDescriptor,
} from "./a2a-agent-card-signing";\nimport { RECEIPT_PUBLIC_KID } from "./protocol-jwks-route";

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
    });

    const unsigned = { ...fixture };
    delete unsigned.signatures;
    const payload = btoa(canonicalizeAgentCard(unsigned))
      .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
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
    const payload = btoa(canonicalizeAgentCard(fixture))
      .replace(/=/g, "").replace(/\\+/g, "-").replace(/\\//g, "_");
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

  it("rejects the receipt-only key for Agent Card signing", async () => {\n    await expect(createAgentCardSignatures(fixture, [\n      { kid: RECEIPT_PUBLIC_KID, alg: "EdDSA", privateKeyPath: "/receipt/key.pk8" },\n    ], async () => { throw new Error("must not resolve receipt key"); }, true))\n      .rejects.toThrow("receipt signing kid is not eligible");\n  });\n\n  it("rejects non-JSON values during JCS canonicalization", () => {
    expect(() => canonicalizeAgentCard({ invalid: Number.NaN }))
      .toThrow("non-finite numbers");
    expect(() => canonicalizeAgentCard({ invalid: undefined }))
      .toThrow("undefined object values");
  });
});
