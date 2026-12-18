import { beforeAll, describe, expect, it } from "vitest";
import {
  calculateJwkThumbprint,
  compactVerify,
  exportJWK,
  exportPKCS8,
  generateKeyPair,
  importPKCS8,
  importJWK,
  SignJWT,
} from "jose";
import worker, { __test } from "../src/index";

const OWNER_DID = "did:web:authichain.com:owners:root";
const PRODUCT_DID = "did:web:product-issuer.authichain.com";
const PRODUCT_ID = "https://product-issuer.authichain.com";
const APPRAISER_DID = "did:web:independent-reviewer.example";
const API_TOKEN = "local-test-token-value-at-least-32-characters";

class MemoryStatement {
  private values: unknown[] = [];
  constructor(private db: MemoryDatabase, private sql: string) {}
  bind(...values: unknown[]) {
    const next = new MemoryStatement(this.db, this.sql);
    next.values = values;
    return next;
  }
  async first<T = Record<string, unknown>>(): Promise<T | null> {
    if (this.sql.includes("FROM product_issuer_records") && this.sql.includes("idempotency_key")) {
      return (this.db.records.find((r) => r.issuer_id === this.values[0] && r.idempotency_key === this.values[1]) as T) || null;
    }
    if (this.sql.includes("FROM product_issuer_records") && this.sql.includes("attestation_id")) {
      return (this.db.records.find((r) => r.attestation_id === this.values[0]) as T) || null;
    }
    return null;
  }
  async all<T = Record<string, unknown>>() {
    if (this.sql.includes("FROM product_issuer_events")) {
      return { results: this.db.events.filter((e) => e.attestation_id === this.values[0]).sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at))) as T[] };
    }
    return { results: [] as T[] };
  }
  async run() {
    if (this.sql.startsWith("INSERT INTO product_issuer_records")) {
      const [attestation_id, issuer_id, issuer_kid, idempotency_key, request_hash, record_hash, payload_json, jws, appraisal_jws, issued_at] = this.values;
      if (this.db.records.some((r) => r.attestation_id === attestation_id || (r.issuer_id === issuer_id && r.idempotency_key === idempotency_key))) {
        throw new Error("unique constraint");
      }
      this.db.records.push({ attestation_id, issuer_id, issuer_kid, idempotency_key, request_hash, record_hash, payload_json, jws, appraisal_jws, issued_at });
      return { success: true };
    }
    if (this.sql.startsWith("INSERT INTO product_issuer_events")) {
      const [event_id, issuer_id, attestation_id, idempotency_key, occurred_at] = this.values;
      this.db.events.push({ event_id, issuer_id, attestation_id, event_type: "attestation.issued", idempotency_key, occurred_at });
      return { success: true };
    }
    return { success: true };
  }
}

class MemoryDatabase {
  records: Array<Record<string, unknown>> = [];
  events: Array<Record<string, unknown>> = [];
  prepare(sql: string) { return new MemoryStatement(this, sql); }
  async batch(statements: MemoryStatement[]) {
    for (const statement of statements) await statement.run();
    return [];
  }
}

let env: Record<string, unknown>;
let db: MemoryDatabase;
let issuerPublicJwk: Record<string, unknown>;
let appraiserPublicJwk: Record<string, unknown>;
let appraiserPrivateKey: CryptoKey;
let requestBody: Record<string, unknown>;
let appraiserJws: string;

async function buildAppraisal(subject: Record<string, unknown>, evidence: Array<Record<string, unknown>>) {
  const evidenceHash = await __test.sha256(__test.canonicalize(evidence));
  const subjectHash = await __test.sha256(__test.canonicalize(subject));
  return new SignJWT({
    subject_sha256: subjectHash,
    evidence_sha256: evidenceHash,
    decision: "verified",
  })
    .setProtectedHeader({
      alg: "EdDSA",
      kid: String(appraiserPublicJwk.kid),
      typ: "AC-INDEPENDENT-APPRAISAL+JWT",
    })
    .setIssuer(APPRAISER_DID)
    .setSubject(String(subject.object_id))
    .setAudience(PRODUCT_ID)
    .setIssuedAt()
    .setExpirationTime("10m")
    .setJti("appraisal-test-" + crypto.randomUUID())
    .sign(appraiserPrivateKey);
}

beforeAll(async () => {
  const owner = await generateKeyPair("EdDSA");
  const ownerJwk = await exportJWK(owner.publicKey);
  const ownerKid = await calculateJwkThumbprint(ownerJwk);
  const ownerPrivate = owner.privateKey;

  const issuer = await generateKeyPair("EdDSA", { extractable: true });
  issuerPublicJwk = await exportJWK(issuer.publicKey);
  const issuerPem = await exportPKCS8(issuer.privateKey);
  const issuerKid = await calculateJwkThumbprint(issuerPublicJwk);

  const appraiser = await generateKeyPair("EdDSA");
  appraiserPublicJwk = await exportJWK(appraiser.publicKey);
  appraiserPrivateKey = appraiser.privateKey;
  appraiserPublicJwk.kid = await calculateJwkThumbprint(appraiserPublicJwk);

  const ownerGrant = await new SignJWT({
    scope: ["product:issue"],
    allow_redelegation: false,
    product_attestation_signing: true,
    payment_authorization: false,
    contract_authority: false,
    deployment_authority: false,
  })
    .setProtectedHeader({ alg: "EdDSA", kid: ownerKid, typ: "AUTHICHAIN-OWNER-GRANT+JWT" })
    .setIssuer(OWNER_DID)
    .setSubject(PRODUCT_DID)
    .setAudience(PRODUCT_ID)
    .setIssuedAt()
    .setExpirationTime("1h")
    .setJti("owner-grant-test-" + crypto.randomUUID())
    .sign(ownerPrivate);

  db = new MemoryDatabase();
  env = {
    DB: db,
    PRODUCT_ISSUER_ID: PRODUCT_ID,
    PRODUCT_ISSUER_NAME: "AuthiChain Remote Product Issuer",
    PRODUCT_ISSUER_DID: PRODUCT_DID,
    PRODUCT_ISSUER_ENABLED: "true",
    PRODUCT_ISSUER_API_TOKEN: API_TOKEN,
    PRODUCT_ISSUER_PRIVATE_KEY_B64: btoa(issuerPem),
    PRODUCT_ISSUER_PUBLIC_JWK: JSON.stringify(issuerPublicJwk),
    PRODUCT_ISSUER_KEY_ID: issuerKid,
    PRODUCT_ISSUER_OWNER_ROOT_DID: OWNER_DID,
    PRODUCT_ISSUER_OWNER_ROOT_PUBLIC_JWK: JSON.stringify(ownerJwk),
    PRODUCT_ISSUER_AUTHORITY_JWS: ownerGrant,
    PRODUCT_ISSUER_APPRAISER_JWKS: JSON.stringify({
      keys: [{ ...appraiserPublicJwk, issuer: APPRAISER_DID }],
    }),
  };

  const subject = {
    object_id: "urn:product:sample:serial-001",
    gtin: "09506000134352",
    serial: "serial-001",
  };
  const artifact = JSON.stringify({ result: "non-production sample", count: 2 });
  const evidence = [{
    id: "batch-fixture",
    type: "application/json",
    content_base64: btoa(artifact),
  }];
  const normalizedEvidence = await __test.decodeEvidence(evidence);
  if (!normalizedEvidence) throw new Error("fixture evidence did not normalize");
  // Independent check that the service's byte digest matches the exact source
  // artifact bytes before the appraiser signs the normalized evidence graph.
  const sourceBytes = new TextEncoder().encode(artifact);
  const sourceDigest = await crypto.subtle.digest("SHA-256", sourceBytes);
  const sourceDigestHex = Array.from(new Uint8Array(sourceDigest))
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");
  expect(normalizedEvidence[0].digest).toBe("sha256:" + sourceDigestHex);
  expect(normalizedEvidence[0].bytes).toBe(sourceBytes.length);
  appraiserJws = await buildAppraisal(subject, normalizedEvidence);
  requestBody = {
    attestation_id: "urn:authichain:product-test:001",
    idempotency_key: "pilot-test-00000001",
    subject,
    evidence,
    appraisal_jws: appraiserJws,
  };
});

function request(body: Record<string, unknown>, token = API_TOKEN) {
  return new Request(PRODUCT_ID + "/v1/issue", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + token,
    },
    body: JSON.stringify(body),
  });
}

describe("remote independent product issuer", () => {
  it("loads a non-extractable issuer key and verifies it against the separate public JWK", async () => {
    const pem = atob(String(env.PRODUCT_ISSUER_PRIVATE_KEY_B64));
    expect(pem.startsWith("-----BEGIN PRIVATE KEY-----")).toBe(true);
    const imported = await importPKCS8(pem, "EdDSA");
    expect(imported.extractable).toBe(false);
    const publicKey = await importJWK(JSON.parse(String(env.PRODUCT_ISSUER_PUBLIC_JWK)), "EdDSA");
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const signature = await crypto.subtle.sign({ name: "Ed25519" }, imported, challenge);
    expect(await crypto.subtle.verify({ name: "Ed25519" }, publicKey as CryptoKey, signature, challenge)).toBe(true);
  });

  it("accepts the valid isolated owner grant and distinct key set", async () => {
    const result = await __test.readiness(env as never);
    expect(result.reasons).toEqual([]);
    expect(result.ready).toBe(true);
  });

  it("fails closed when the owner grant is absent", async () => {
    const noGrant = { ...env, PRODUCT_ISSUER_AUTHORITY_JWS: undefined };
    const response = await worker.fetch(new Request(PRODUCT_ID + "/health"), noGrant as never);
    expect(response.status).toBe(503);
    const body = await response.json() as Record<string, unknown>;
    expect(body.status).toBe("HOLD");
    expect((body.reasons as string[])).toContain("owner_delegation_missing");
  });

  it("requires an authenticated remote caller", async () => {
    const response = await worker.fetch(request(requestBody, "wrong-token"), env as never);
    expect(response.status).toBe(401);
  });

  it("issues a signed warning-free claim only when subject and uploaded bytes match the independent appraisal", async () => {
    const response = await worker.fetch(request(requestBody), env as never);
    const body = await response.clone().json() as Record<string, unknown>;
    expect(response.status, String(body.error || "no error returned")).toBe(201);
    expect(body.decision).toBe("verified");
    expect(body.status).toBe("issued");
    expect(body.replayed).toBe(false);
    expect(db.records).toHaveLength(1);
    expect(db.events).toHaveLength(1);

    const verified = await compactVerify(String(body.jws), await importJWK(issuerPublicJwk, "EdDSA"));
    const issued = JSON.parse(new TextDecoder().decode(verified.payload)) as Record<string, unknown>;
    expect(issued.issuer).toMatchObject({ id: PRODUCT_ID, did: PRODUCT_DID });
    expect(issued.evidence).toHaveLength(1);
    expect(issued.evidence_sha256).toBe(body.evidence_sha256);
    expect(issued.appraisal).toMatchObject({ issuer: APPRAISER_DID, decision: "verified" });
  });

  it("rejects evidence-byte substitution after appraisal", async () => {
    const altered = {
      ...requestBody,
      attestation_id: "urn:authichain:product-test:002",
      idempotency_key: "pilot-test-00000002",
      evidence: [{
        id: "batch-fixture",
        type: "application/json",
        content_base64: btoa("{\"result\":\"altered\"}"),
      }],
    };
    const response = await worker.fetch(request(altered), env as never);
    expect(response.status).toBe(403);
    const body = await response.json() as Record<string, unknown>;
    expect(body.error).toBe("appraisal_evidence_digest_mismatch");
    expect(db.records).toHaveLength(1);
  });

  it("returns the same signed record for an identical idempotent retry", async () => {
    const first = await worker.fetch(request(requestBody), env as never);
    const firstBody = await first.json() as Record<string, unknown>;
    const second = await worker.fetch(request(requestBody), env as never);
    const secondBody = await second.json() as Record<string, unknown>;
    expect(second.status).toBe(200);
    expect(secondBody.replayed).toBe(true);
    expect(secondBody.jws).toBe(firstBody.jws);
    expect(db.records).toHaveLength(1);
  });

  it("rejects oversized evidence artifacts and does not trust a caller-provided digest", async () => {
    const tooLarge = {
      ...requestBody,
      attestation_id: "urn:authichain:product-test:003",
      idempotency_key: "pilot-test-00000003",
      evidence: [{
        id: "large",
        type: "application/octet-stream",
        content_base64: btoa("x".repeat(600 * 1024)),
        digest: "sha256:" + "0".repeat(64),
      }],
    };
    const response = await worker.fetch(request(tooLarge), env as never);
    expect(response.status).toBe(400);
    expect(db.records).toHaveLength(1);
  });

  it("publishes only the product issuer public key", async () => {
    const response = await worker.fetch(new Request(PRODUCT_ID + "/.well-known/jwks.json"), env as never);
    expect(response.status).toBe(200);
    const body = await response.json() as { keys: Array<Record<string, unknown>> };
    expect(body.keys).toHaveLength(1);
    expect(body.keys[0].kty).toBe("OKP");
    expect(body.keys[0].crv).toBe("Ed25519");
    expect(body.keys[0]).not.toHaveProperty("d");
  });
});
