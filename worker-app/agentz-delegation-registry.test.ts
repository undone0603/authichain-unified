import { describe, expect, it, vi } from "vitest";
import {
  canonicalJson,
  DelegationRegistryError,
  ingestOwnerSignedDelegationEvent,
  resolvePinnedOwnerSshKey,
  verifyOpenSshSignature,
  verifyAndClaimAgentzEffect,
  type OwnerSshKey,
  type RegistryDependencies,
} from "./agentz-delegation-registry";

const OWNER_FINGERPRINT =
  "SHA256:1lFH2QVYsQ0YbAVRHQJLz6DL1pdo6/RlGPaiGyCc8Lg";
const OWNER_PUBLIC_LINE =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIIt7FYeiXQUGD+PBdlAcx5rXCfc7Q1qp4bqvZ3O08xt6";
const OWNER_KEY_ID = "161710136";
const OWNER_PRINCIPAL = "github:undone0603";
const DELEGATE_DID =
  "did:key:z6MkinQCrMW7nC1FLNVRUgoMX7ZdKR2b8go5xhZajZzSvjn9";
const PROHIBITED = [
  "payments",
  "contracts",
  "treasury",
  "production_release",
  "credential_management",
  "key_enrollment",
  "service_restart",
  "gate_change",
  "other_hosts_or_artifacts",
  "subdelegation",
];

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

function sshString(value: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + value.length);
  new DataView(out.buffer).setUint32(0, value.length, false);
  out.set(value, 4);
  return out;
}

function asBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function asArrayBuffer(value: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy.buffer;
}

function toBase64(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function publicBlob(raw: Uint8Array): Uint8Array {
  return concat(sshString(asBytes("ssh-ed25519")), sshString(raw));
}

function armor(value: Uint8Array): string {
  const encoded = toBase64(value);
  const lines = encoded.match(/.{1,70}/g) || [];
  return [
    "-----BEGIN SSH SIGNATURE-----",
    ...lines,
    "-----END SSH SIGNATURE-----",
  ].join("\n");
}

async function makeSigner(): Promise<{
  pair: CryptoKeyPair;
  ownerKey: OwnerSshKey;
}> {
  const pair = (await crypto.subtle.generateKey(
    { name: "Ed25519" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return {
    pair,
    ownerKey: {
      publicKeyBlob: publicBlob(raw),
      rawPublicKey: raw,
      // Test resolver injection pins the synthetic key to the production
      // identity label; the live resolver separately proves the real hash.
      fingerprint: OWNER_FINGERPRINT,
    },
  };
}

async function signSshSig(
  message: Uint8Array,
  namespace: string,
  pair: CryptoKeyPair,
  keyBlob: Uint8Array,
  hashName: "sha256" | "sha512" = "sha512",
  version = 1,
): Promise<string> {
  const magic = asBytes("SSHSIG");
  const ns = asBytes(namespace);
  const reserved = new Uint8Array();
  const hashAlg = asBytes(hashName);
  const messageHash = new Uint8Array(
    await crypto.subtle.digest(hashName === "sha256" ? "SHA-256" : "SHA-512", message),
  );
  const toSign = concat(
    magic,
    sshString(ns),
    sshString(reserved),
    sshString(hashAlg),
    sshString(messageHash),
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, asArrayBuffer(toSign)),
  );
  const signatureBlob = concat(
    sshString(asBytes("ssh-ed25519")),
    sshString(signature),
  );
  return armor(concat(
    magic,
    u32(version),
    sshString(keyBlob),
    sshString(ns),
    sshString(reserved),
    sshString(hashAlg),
    sshString(signatureBlob),
  ));
}

function issuePayload(now: number, delegationId = "delegation-12345678") {
  return {
    schema: "authichain.host-runtime-mandate/1",
    event_type: "owner_delegation.issued",
    owner_principal: OWNER_PRINCIPAL,
    owner_key_id: OWNER_KEY_ID,
    owner_key_fingerprint: OWNER_FINGERPRINT,
    delegation_id: delegationId,
    delegate_did: DELEGATE_DID,
    workflow_id: "synthetic_runtime_audit",
    handler: "synthetic_host_evidence",
    effect_id: "collect_host_runtime_evidence",
    request_sha256: "d".repeat(64),
    host_id: "synthetic-host-01",
    runtime_identity_sha256: "a".repeat(64),
    scope: "host-runtime-evidence-only",
    audience: "agentz://execution-boundary/v1",
    issued_at: new Date(now).toISOString(),
    expires_at: new Date(now + 60 * 60 * 1000).toISOString(),
    allowed_actions: ["collect_host_runtime_evidence"],
    prohibited_actions: PROHIBITED,
    spend_limit_usd: 0,
    redelegation_allowed: false,
    revocation_reference:
      "https://authichain.com/api/agentz/delegations/" +
      encodeURIComponent(delegationId) +
      "/status",
  };
}

function dependencies(
  ownerKey: OwnerSshKey,
  now: number,
  overrides: Partial<RegistryDependencies> = {},
): RegistryDependencies {
  return {
    resolveOwnerKey: async () => ownerKey,
    getIssuedDelegation: async () => null,
    insertEvent: async () => "urn:authichain:agentz-delegation-test:event-1",
    now: () => now,
    ...overrides,
  };
}

describe("AgentZ owner SSHSIG verification", () => {
  it("resolves the exact existing GitHub key without cache or authorization", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify([{ id: 161710136, key: OWNER_PUBLIC_LINE }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const key = await resolvePinnedOwnerSshKey(fetcher as unknown as typeof fetch);
    expect(key.fingerprint).toBe(OWNER_FINGERPRINT);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const init = fetcher.mock.calls[0][1] as RequestInit;
    expect(init.cache).toBe("no-store");
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect((init.headers as Record<string, string>)["Cache-Control"]).toContain("no-store");
  });

  it("verifies an OpenSSH signature only for the exact message and namespace", async () => {
    const { pair, ownerKey } = await makeSigner();
    const message = asBytes('{"test":1}');
    const signature = await signSshSig(
      message,
      "authichain-owner-delegation-v1",
      pair,
      ownerKey.publicKeyBlob,
    );
    expect(await verifyOpenSshSignature(
      message, signature, "authichain-owner-delegation-v1", ownerKey,
    )).toBe(true);
    expect(await verifyOpenSshSignature(
      message, signature, "authichain-owner-revocation-v1", ownerKey,
    )).toBe(false);
    expect(await verifyOpenSshSignature(
      asBytes('{"test":2}'), signature, "authichain-owner-delegation-v1", ownerKey,
    )).toBe(false);
  });

  it("accepts OpenSSH SHA-256 signatures", async () => {
    const { pair, ownerKey } = await makeSigner();
    const message = asBytes("sha256 support");
    const signature = await signSshSig(
      message,
      "authichain-owner-delegation-v1",
      pair,
      ownerKey.publicKeyBlob,
      "sha256",
    );
    expect(await verifyOpenSshSignature(
      message, signature, "authichain-owner-delegation-v1", ownerKey,
    )).toBe(true);
  });

  it("rejects unsupported OpenSSH SSHSIG versions", async () => {
    const { pair, ownerKey } = await makeSigner();
    const message = asBytes("unsupported version");
    const signature = await signSshSig(
      message,
      "authichain-owner-delegation-v1",
      pair,
      ownerKey.publicKeyBlob,
      "sha512",
      2,
    );
    expect(await verifyOpenSshSignature(
      message, signature, "authichain-owner-delegation-v1", ownerKey,
    )).toBe(false);
  });

  it("rejects an SSHSIG embedding a different public key", async () => {
    const signer = await makeSigner();
    const other = await makeSigner();
    const message = asBytes("same bytes");
    const signature = await signSshSig(
      message,
      "authichain-owner-delegation-v1",
      signer.pair,
      other.ownerKey.publicKeyBlob,
    );
    expect(await verifyOpenSshSignature(
      message, signature, "authichain-owner-delegation-v1", signer.ownerKey,
    )).toBe(false);
  });
});

describe("owner-signed delegation event ingestion", () => {
  it("stores an issued mandate only after valid signature and exact scope checks", async () => {
    const now = Date.now();
    const { pair, ownerKey } = await makeSigner();
    const payload = issuePayload(now);
    const signedPayload = canonicalJson(payload);
    const signature = await signSshSig(
      asBytes(signedPayload),
      "authichain-owner-delegation-v1",
      pair,
      ownerKey.publicKeyBlob,
    );
    const insertEvent = vi.fn(async (_row: Record<string, string | null>) => "urn:authichain:agentz-delegation-test:issued");
    const result = await ingestOwnerSignedDelegationEvent(
      { signed_payload: signedPayload, signature_ssh: signature },
      dependencies(ownerKey, now, { insertEvent }),
    );
    const digest = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", asArrayBuffer(asBytes(signedPayload)))),
    ).map((byte) => byte.toString(16).padStart(2, "0")).join("");
    expect(result.event_type).toBe("owner_delegation.issued");
    expect(result.event_sha256).toBe(digest);
    expect(insertEvent).toHaveBeenCalledTimes(1);
    const row = insertEvent.mock.calls[0][0];
    expect(row.mandate_sha256).toBe(digest);
    expect(row.signed_payload).toBe(signedPayload);
    expect(row.signature_namespace).toBe("authichain-owner-delegation-v1");
    expect(row.spend_limit_usd).toBeUndefined();
  });

  it("does not write when the signature is invalid", async () => {
    const now = Date.now();
    const { pair, ownerKey } = await makeSigner();
    const payload = issuePayload(now);
    const signedPayload = canonicalJson(payload);
    const other = await makeSigner();
    const signature = await signSshSig(
      asBytes(signedPayload),
      "authichain-owner-delegation-v1",
      other.pair,
      other.ownerKey.publicKeyBlob,
    );
    const insertEvent = vi.fn(async (_row: Record<string, string | null>) => "should-not-write");
    await expect(ingestOwnerSignedDelegationEvent(
      { signed_payload: signedPayload, signature_ssh: signature },
      dependencies(ownerKey, now, { insertEvent }),
    )).rejects.toMatchObject({ code: "OWNER_SIGNATURE_INVALID" });
    expect(insertEvent).not.toHaveBeenCalled();
  });

  it("rejects widened scope, spend, extra fields, and stale issue payloads", async () => {
    const now = Date.now();
    const { pair, ownerKey } = await makeSigner();
    const variants = [
      { ...issuePayload(now), scope: "host-runtime-and-production" },
      { ...issuePayload(now), spend_limit_usd: 1 },
      { ...issuePayload(now), extra_authority: true },
      { ...issuePayload(now - 600_000), issued_at: new Date(now - 600_000).toISOString() },
    ];
    for (const payload of variants) {
      const signedPayload = canonicalJson(payload);
      const signature = await signSshSig(
        asBytes(signedPayload),
        "authichain-owner-delegation-v1",
        pair,
        ownerKey.publicKeyBlob,
      );
      const insertEvent = vi.fn(async (_row: Record<string, string | null>) => "should-not-write");
      await expect(ingestOwnerSignedDelegationEvent(
        { signed_payload: signedPayload, signature_ssh: signature },
        dependencies(ownerKey, now, { insertEvent }),
      )).rejects.toBeInstanceOf(DelegationRegistryError);
      expect(insertEvent).not.toHaveBeenCalled();
    }
  });

  it("requires a revocation to match the original mandate digest and identity", async () => {
    const now = Date.now();
    const { pair, ownerKey } = await makeSigner();
    const issuedPayload = issuePayload(now);
    const mandateText = canonicalJson(issuedPayload);
    const mandateDigest = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", asArrayBuffer(asBytes(mandateText)))),
    ).map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const revocation = {
      schema: "authichain.host-runtime-revocation/1",
      event_type: "owner_delegation.revoked",
      owner_principal: OWNER_PRINCIPAL,
      owner_key_id: OWNER_KEY_ID,
      owner_key_fingerprint: OWNER_FINGERPRINT,
      delegation_id: issuedPayload.delegation_id,
      delegate_did: issuedPayload.delegate_did,
      workflow_id: issuedPayload.workflow_id,
      handler: issuedPayload.handler,
      effect_id: issuedPayload.effect_id,
      request_sha256: issuedPayload.request_sha256,
      host_id: issuedPayload.host_id,
      runtime_identity_sha256: issuedPayload.runtime_identity_sha256,
      scope: issuedPayload.scope,
      audience: issuedPayload.audience,
      mandate_sha256: mandateDigest,
      issued_at: issuedPayload.issued_at,
      expires_at: issuedPayload.expires_at,
      effective_at: new Date(now).toISOString(),
      reason_code: "OWNER_REVOKED",
      revocation_reference: issuedPayload.revocation_reference,
    };
    const signedPayload = canonicalJson(revocation);
    const signature = await signSshSig(
      asBytes(signedPayload),
      "authichain-owner-revocation-v1",
      pair,
      ownerKey.publicKeyBlob,
    );
    const getIssuedDelegation = vi.fn(async () => ({
      delegation_id: issuedPayload.delegation_id,
      owner_principal: OWNER_PRINCIPAL,
      owner_key_id: OWNER_KEY_ID,
      owner_key_fingerprint: OWNER_FINGERPRINT,
      delegate_did: issuedPayload.delegate_did,
      workflow_id: issuedPayload.workflow_id,
      handler: issuedPayload.handler,
      effect_id: issuedPayload.effect_id,
      request_sha256: issuedPayload.request_sha256,
      host_id: issuedPayload.host_id,
      runtime_identity_sha256: issuedPayload.runtime_identity_sha256,
      scope: issuedPayload.scope,
      audience: issuedPayload.audience,
      mandate_sha256: mandateDigest,
      issued_at: issuedPayload.issued_at,
      expires_at: issuedPayload.expires_at,
    }));
    const insertEvent = vi.fn(async (_row: Record<string, string | null>) => "urn:authichain:agentz-delegation-test:revoked");
    const result = await ingestOwnerSignedDelegationEvent(
      { signed_payload: signedPayload, signature_ssh: signature },
      dependencies(ownerKey, now, { getIssuedDelegation, insertEvent }),
    );
    expect(result.event_type).toBe("owner_delegation.revoked");
    expect(getIssuedDelegation).toHaveBeenCalledWith(issuedPayload.delegation_id);
    expect(insertEvent).toHaveBeenCalledTimes(1);
    expect(insertEvent.mock.calls[0][0].mandate_sha256).toBe(mandateDigest);
  });

  it("rejects revocation if the registry has no exact issued mandate", async () => {
    const now = Date.now();
    const { pair, ownerKey } = await makeSigner();
    const issuedPayload = issuePayload(now);
    const revocation = {
      schema: "authichain.host-runtime-revocation/1",
      event_type: "owner_delegation.revoked",
      owner_principal: OWNER_PRINCIPAL,
      owner_key_id: OWNER_KEY_ID,
      owner_key_fingerprint: OWNER_FINGERPRINT,
      delegation_id: issuedPayload.delegation_id,
      delegate_did: issuedPayload.delegate_did,
      workflow_id: issuedPayload.workflow_id,
      handler: issuedPayload.handler,
      effect_id: issuedPayload.effect_id,
      request_sha256: issuedPayload.request_sha256,
      host_id: issuedPayload.host_id,
      runtime_identity_sha256: issuedPayload.runtime_identity_sha256,
      scope: issuedPayload.scope,
      audience: issuedPayload.audience,
      mandate_sha256: "b".repeat(64),
      issued_at: issuedPayload.issued_at,
      expires_at: issuedPayload.expires_at,
      effective_at: new Date(now).toISOString(),
      reason_code: "OWNER_REVOKED",
      revocation_reference: issuedPayload.revocation_reference,
    };
    const signedPayload = canonicalJson(revocation);
    const signature = await signSshSig(
      asBytes(signedPayload),
      "authichain-owner-revocation-v1",
      pair,
      ownerKey.publicKeyBlob,
    );
    const insertEvent = vi.fn(async (_row: Record<string, string | null>) => "should-not-write");
    await expect(ingestOwnerSignedDelegationEvent(
      { signed_payload: signedPayload, signature_ssh: signature },
      dependencies(ownerKey, now, { insertEvent }),
    )).rejects.toMatchObject({ code: "ISSUED_DELEGATION_NOT_FOUND" });
    expect(insertEvent).not.toHaveBeenCalled();
  });
});


function base58Encode(value: Uint8Array): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const byte of value) number = number * 256n + BigInt(byte);
  let out = "";
  while (number > 0n) {
    const digit = Number(number % 58n);
    out = alphabet[digit] + out;
    number /= 58n;
  }
  let leading = 0;
  while (leading < value.length && value[leading] === 0) leading++;
  return "1".repeat(leading) + out;
}

function base64Url(value: Uint8Array): string {
  return toBase64(value).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

describe("AgentZ final effect claim", () => {
  async function fixture(witness: "active" | "revoked" | "unknown" = "active") {
    const now = Date.now();
    const { pair: ownerPair, ownerKey } = await makeSigner();
    const mandate = issuePayload(now);
    const mandateText = canonicalJson(mandate);
    const mandateDigest = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", asArrayBuffer(asBytes(mandateText)))),
    ).map((byte) => byte.toString(16).padStart(2, "0")).join("");

    const delegatePair = (await crypto.subtle.generateKey(
      { name: "Ed25519" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const delegateRaw = new Uint8Array(await crypto.subtle.exportKey("raw", delegatePair.publicKey));
    const delegateDid = "did:key:z" + base58Encode(concat(new Uint8Array([0xed, 0x01]), delegateRaw));

    const payload = {
      schema: "authichain.agentz.effect-claim/1",
      delegation_id: mandate.delegation_id,
      mandate_sha256: mandateDigest,
      delegate_did: delegateDid,
      workflow_id: mandate.workflow_id,
      handler: mandate.handler,
      effect_id: mandate.effect_id,
      request_sha256: mandate.request_sha256,
      host_id: mandate.host_id,
      runtime_identity_sha256: mandate.runtime_identity_sha256,
      issued_at: new Date(now).toISOString(),
      nonce: base64Url(crypto.getRandomValues(new Uint8Array(32))),
    };
    const signedPayload = canonicalJson(payload);
    const signature = base64Url(new Uint8Array(
      await crypto.subtle.sign(
        { name: "Ed25519" },
        delegatePair.privateKey,
        asArrayBuffer(asBytes(signedPayload)),
      ),
    ));
    const currentStatus = {
      delegation_id: mandate.delegation_id,
      owner_principal: OWNER_PRINCIPAL,
      owner_key_id: OWNER_KEY_ID,
      owner_key_fingerprint: OWNER_FINGERPRINT,
      delegate_did: delegateDid,
      workflow_id: mandate.workflow_id,
      handler: mandate.handler,
      effect_id: mandate.effect_id,
      request_sha256: mandate.request_sha256,
      host_id: mandate.host_id,
      runtime_identity_sha256: mandate.runtime_identity_sha256,
      scope: mandate.scope,
      audience: mandate.audience,
      mandate_sha256: mandateDigest,
      issued_at: mandate.issued_at,
      expires_at: mandate.expires_at,
      status: "active",
    };
    const claimEffect = vi.fn(async () => "claimed");
    const result = {
      signedPayload,
      signature,
      ownerPair,
      ownerKey,
      mandate,
      payload,
      currentStatus,
      claimEffect,
      dependencies: {
        resolveOwnerKey: async () => ownerKey,
        getCurrentStatus: async () => currentStatus,
        checkIndependentRevocation: async () => witness,
        claimEffect,
        now: () => now,
      },
    };
    return result;
  }

  it("accepts one valid AgentZ signature only when the independent witness reports active", async () => {
    const f = await fixture("active");
    const result = await verifyAndClaimAgentzEffect(
      { signed_payload: f.signedPayload, signature: f.signature },
      f.dependencies,
    );
    expect(result).toMatchObject({
      status: "claimed",
      delegation_id: f.payload.delegation_id,
      mandate_sha256: f.payload.mandate_sha256,
    });
    expect(f.claimEffect).toHaveBeenCalledTimes(1);
  });

  it("denies when independent revocation is unavailable or unknown", async () => {
    for (const witness of ["unknown", "revoked"] as const) {
      const f = await fixture(witness);
      await expect(verifyAndClaimAgentzEffect(
        { signed_payload: f.signedPayload, signature: f.signature },
        f.dependencies,
      )).rejects.toBeInstanceOf(DelegationRegistryError);
      expect(f.claimEffect).not.toHaveBeenCalled();
    }
  });

  it("denies a forged delegate signature before requesting an effect claim", async () => {
    const f = await fixture("active");
    const other = await makeSigner();
    const forged = base64Url(new Uint8Array(
      await crypto.subtle.sign(
        { name: "Ed25519" },
        other.pair.privateKey,
        asArrayBuffer(asBytes(f.signedPayload)),
      ),
    ));
    await expect(verifyAndClaimAgentzEffect(
      { signed_payload: f.signedPayload, signature: forged },
      f.dependencies,
    )).rejects.toMatchObject({ code: "EFFECT_CLAIM_SIGNATURE_INVALID" });
    expect(f.claimEffect).not.toHaveBeenCalled();
  });

  it("denies when the host/runtime or request digest differs from the issued mandate", async () => {
    const f = await fixture("active");
    const changedStatus = {
      ...f.currentStatus,
      runtime_identity_sha256: "f".repeat(64),
    };
    const dependencies = {
      ...f.dependencies,
      getCurrentStatus: async () => changedStatus,
    };
    await expect(verifyAndClaimAgentzEffect(
      { signed_payload: f.signedPayload, signature: f.signature },
      dependencies,
    )).rejects.toMatchObject({ code: "EFFECT_CLAIM_MANDATE_MISMATCH" });
    expect(f.claimEffect).not.toHaveBeenCalled();
  });

  it("denies replay and expiry returned by the serialized atomic claim", async () => {
    for (const rpcResult of ["replay", "expired"] as const) {
      const f = await fixture("active");
      const dependencies = {
        ...f.dependencies,
        claimEffect: vi.fn(async () => rpcResult),
      };
      const expected = rpcResult === "replay" ? "EFFECT_REPLAY" : "GRANT_EXPIRED";
      await expect(verifyAndClaimAgentzEffect(
        { signed_payload: f.signedPayload, signature: f.signature },
        dependencies,
      )).rejects.toMatchObject({ code: expected });
    }
  });
});
