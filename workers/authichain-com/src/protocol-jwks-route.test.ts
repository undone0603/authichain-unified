import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveRevokedKeyIds } from "./discovery-routes";
import {
  PRODUCTION_ISSUER_KID,
  RETIRED_ISSUER_KID,
  RETIRED_OCT31_ISSUER_KID,
} from "./mcp-routes";
import {
  PROTOCOL_ISSUER,
  PROTOCOL_JWKS_KEYS,
  RECEIPT_PUBLIC_KID,
  RECEIPT_PUBLIC_X,
  tryHandleProtocolJwks,
} from "./protocol-jwks-route";

function call(path: string, method = "GET", host = "authichain.com") {
  return tryHandleProtocolJwks(
    new Request(`https://${host}${path}`, { method })
  );
}

function thumbprint(jwk: { crv: string; kty: string; x: string }) {
  return createHash("sha256")
    .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x }))
    .digest("base64url");
}

describe("protocol JWKS on the landing worker", () => {
  it("publishes current jWTo5QsZ, retired T3AL7c4w and the CD-23 receipt key, omits lue84wJN", async () => {
    const res = call("/protocol/jwks.json");
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    expect(res!.headers.get("cache-control")).toMatch(/no-store/);
    const body = (await res!.json()) as {
      keys: Array<{
        kid: string;
        kty: string;
        crv: string;
        x: string;
        d?: string;
      }>;
    };
    const kids = body.keys.map(k => k.kid);
    expect(kids).toEqual([
      PRODUCTION_ISSUER_KID,
      RETIRED_OCT31_ISSUER_KID,
      RECEIPT_PUBLIC_KID,
    ]);
    expect(kids).not.toContain(RETIRED_ISSUER_KID);
    for (const key of body.keys) {
      expect(key.kty).toBe("OKP");
      expect(key.crv).toBe("Ed25519");
      expect(key.d).toBeUndefined();
      expect(thumbprint(key)).toBe(key.kid);
    }
  });

  it("serves /.well-known/jwks.json with the same keys", async () => {
    const wellKnown = call("/.well-known/jwks.json");
    const protocol = call("/protocol/jwks.json");
    expect(await wellKnown!.json()).toEqual(await protocol!.json());
    expect(wellKnown!.headers.get("cache-control")).toBe(
      "public, max-age=300, stale-while-revalidate=300"
    );
    expect(wellKnown!.headers.get("strict-transport-security")).toBe(
      "max-age=31536000; includeSubDomains"
    );
    expect(wellKnown!.headers.get("x-content-type-options")).toBe("nosniff");
    expect(wellKnown!.headers.get("x-frame-options")).toBe("DENY");
    expect(wellKnown!.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'"
    );
    expect(protocol!.headers.get("content-security-policy")).toBeNull();
    expect(protocol!.headers.get("cache-control")).toBe("private, no-store");

    const govchain = call(
      "/.well-known/jwks.json",
      "GET",
      "authichain.govchain.us"
    );
    expect(govchain!.headers.get("strict-transport-security")).toBeNull();
    expect(govchain!.headers.get("cache-control")).toBe(
      "public, max-age=300, stale-while-revalidate=86400"
    );
  });

  it("/.well-known/jwks.json lists the new receipt key with the exact kid and x, keeping the 2 existing keys", async () => {
    const res = call("/.well-known/jwks.json");
    const body = (await res!.json()) as {
      keys: Array<{
        kid: string;
        x: string;
        alg: string;
        use: string;
        d?: string;
      }>;
    };
    expect(body.keys).toHaveLength(3);
    expect(body.keys[0]?.kid).toBe(PRODUCTION_ISSUER_KID);
    expect(body.keys[1]?.kid).toBe(RETIRED_OCT31_ISSUER_KID);
    const receipt = body.keys.find(k => k.kid === RECEIPT_PUBLIC_KID);
    expect(receipt).toMatchObject({
      kty: "OKP",
      crv: "Ed25519",
      x: RECEIPT_PUBLIC_X,
      kid: "1nFo24ne7oUuuK50fGyd2avdwtTFu8VosLpZ7-2aoDI",
      alg: "EdDSA",
      use: "sig",
    });
    expect(receipt!.x).toBe("sPAYuvnPZ94k7XZfvXG4IOG8NvH8DC9Gxz37CG8X7vg");
    expect(receipt!.d).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/"d":/);
  });

  it("wrangler.toml RECEIPT_SIGNING_KID is the RFC 7638 thumbprint of the published key and the JWKS URL points here", () => {
    const toml = readFileSync(
      join(import.meta.dirname, "..", "wrangler.toml"),
      "utf8"
    );
    const kid = /^RECEIPT_SIGNING_KID = "([^"]+)"$/m.exec(toml)?.[1];
    const url = /^RECEIPT_JWKS_URL = "([^"]+)"$/m.exec(toml)?.[1];
    expect(kid).toBe(RECEIPT_PUBLIC_KID);
    expect(kid).toBe(
      thumbprint({ kty: "OKP", crv: "Ed25519", x: RECEIPT_PUBLIC_X })
    );
    expect(url).toBe("https://authichain.com/.well-known/jwks.json");
    expect(toml).toMatch(/^FEATURE_ENABLED = "false"$/m);
    expect(toml).toMatch(/^READINESS_SIGNING_ENABLED = "false"$/m);
    expect(toml).not.toMatch(/RECEIPT_SIGNING_KEY\s*=/);
  });

  it("issuer.json is the current kid with signing true", async () => {
    const res = call("/protocol/issuer.json");
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as typeof PROTOCOL_ISSUER;
    expect(body.kid).toBe(PRODUCTION_ISSUER_KID);
    expect(body.signing).toBe(true);
    expect(body.ready).toBe(true);
    expect(body.jwks).toBe("https://authichain.com/protocol/jwks.json");
    expect(JSON.stringify(body)).not.toMatch(/BEGIN PRIVATE KEY/);
    expect(PROTOCOL_JWKS_KEYS[0]?.kid).toBe(PRODUCTION_ISSUER_KID);
  });

  it("answers HEAD and refuses POST", async () => {
    const head = call("/protocol/jwks.json", "HEAD");
    expect(head!.status).toBe(200);
    expect(await head!.text()).toBe("");
    const post = call("/protocol/issuer.json", "POST");
    expect(post!.status).toBe(405);
  });

  it("ignores other protocol paths so APP_WORKER still owns launch-proof", () => {
    expect(call("/protocol/launch-proof")).toBeNull();
    expect(call("/protocol")).toBeNull();
    expect(call("/protocol/examples/polygon-anchor-1")).toBeNull();
  });
});
describe("REVOKED_KEY_IDS wiring and Ed25519 JWKS omission", () => {
  it("merges comma-separated env.REVOKED_KEY_IDS and omits revoked Ed25519 keys", async () => {
    const revoked = resolveRevokedKeyIds({
      REVOKED_KEY_IDS: ` ${PRODUCTION_ISSUER_KID}, extra-kid , `,
    });
    expect(revoked).toContain(PRODUCTION_ISSUER_KID);
    expect(revoked).toContain("extra-kid");
    const res = tryHandleProtocolJwks(
      new Request("https://authichain.com/.well-known/jwks.json"),
      undefined,
      revoked
    );
    const body = (await res!.json()) as { keys: Array<{ kid: string }> };
    expect(body.keys.map(k => k.kid)).not.toContain(PRODUCTION_ISSUER_KID);
    expect(body.keys).toHaveLength(PROTOCOL_JWKS_KEYS.length - 1);
  });

  it("wires resolveRevokedKeyIds into all five authichain-com handlers in src/index.ts", () => {
    const entry = readFileSync(join(import.meta.dirname, "index.ts"), "utf8");
    expect(entry).toContain("const revokedKeyIds = resolveRevokedKeyIds(env);");
    expect(entry).toContain(
      "tryHandleTrainingRoutes(request, env, revokedKeyIds)"
    );
    expect(entry).toContain(
      "tryHandleAgentDiscovery(request, env, revokedKeyIds)"
    );
    expect(entry).toContain("pqCoSignerFor(env, undefined, revokedKeyIds)");
    expect(entry).toContain("revokedKeyIds,");
    expect(entry).toContain(
      "tryHandleProtocolJwks(request, env, revokedKeyIds)"
    );
    expect(entry).toContain(
      "tryHandlePqKeys(request, env, undefined, revokedKeyIds)"
    );
  });
});
describe("ML-DSA-87 fail-closed JWKS", () => {
  const VALID_ENV = {
    RECEIPT_MLDSA87_SIGNING_KEY: "00".repeat(32),
    RECEIPT_MLDSA87_KID: "mldsa87-test-kid",
  };
  it("appends active ML-DSA-87 JWK with no d field for valid key", async () => {
    const res = tryHandleProtocolJwks(
      new Request("https://authichain.com/.well-known/jwks.json"),
      VALID_ENV
    );
    const body = (await res!.json()) as {
      keys: Array<{
        kty: string;
        alg: string;
        kid: string;
        use: string;
        status?: string;
        pub?: string;
        d?: string;
      }>;
    };
    expect(body.keys).toHaveLength(4);
    expect(body.keys[3]).toMatchObject({
      kty: "AKP",
      alg: "ML-DSA-87",
      kid: "mldsa87-test-kid",
      use: "sig",
      status: "active",
    });
    expect(body.keys[3]?.pub).toBeTruthy();
    expect(body.keys[3]?.d).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/"d":/);
  });
  it("fails closed to 3 keys when revoked or invalid", async () => {
    const revoked = tryHandleProtocolJwks(
      new Request("https://authichain.com/.well-known/jwks.json"),
      VALID_ENV,
      ["mldsa87-test-kid"]
    );
    expect(((await revoked!.json()) as { keys: unknown[] }).keys).toHaveLength(
      3
    );
    const invalid = tryHandleProtocolJwks(
      new Request("https://authichain.com/.well-known/jwks.json"),
      {
        RECEIPT_MLDSA87_SIGNING_KEY: "bad",
        RECEIPT_MLDSA87_KID: "mldsa87-test-kid",
      }
    );
    expect(((await invalid!.json()) as { keys: unknown[] }).keys).toHaveLength(
      3
    );
  });
});
