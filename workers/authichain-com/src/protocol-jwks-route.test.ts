import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PRODUCTION_ISSUER_KID,
  RETIRED_ISSUER_KID,
  RETIRED_OCT31_ISSUER_KID,
} from "./mcp-routes";
import {
  PROTOCOL_ISSUER,
  PROTOCOL_JWKS_KEYS,
  WELL_KNOWN_JWKS_KEYS,
  A2A_CARD_PUBLIC_KID,
  A2A_CARD_PUBLIC_X,
  RECEIPT_PUBLIC_KID,
  RECEIPT_PUBLIC_X,
  tryHandleProtocolJwks,
} from "./protocol-jwks-route";

function call(path: string, method = "GET") {
  return tryHandleProtocolJwks(
    new Request(`https://authichain.com${path}`, { method })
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
      A2A_CARD_PUBLIC_KID,
    ]);
    expect(kids).not.toContain(RETIRED_ISSUER_KID);
    for (const key of body.keys) {
      expect(key.kty).toBe("OKP");
      expect(key.crv).toBe("Ed25519");
      expect(key.d).toBeUndefined();
      expect(thumbprint(key)).toBe(key.kid);
    }
  });

  it("publishes the dedicated Agent Card key only at /.well-known/jwks.json", async () => {
    const wellKnown = call("/.well-known/jwks.json");
    const protocol = call("/protocol/jwks.json");
    const wellKnownBody = await wellKnown!.json() as { keys: Array<{ kid: string; d?: string }> };
    const protocolBody = await protocol!.json() as { keys: Array<{ kid: string; d?: string }> };

    expect(wellKnownBody.keys.map(key => key.kid)).toEqual([
      ...PROTOCOL_JWKS_KEYS.map(key => key.kid),
      A2A_CARD_PUBLIC_KID,
    ]);
    expect(protocolBody.keys.map(key => key.kid)).toEqual(
      PROTOCOL_JWKS_KEYS.map(key => key.kid)
    );
    expect(wellKnownBody.keys).toEqual(WELL_KNOWN_JWKS_KEYS);
    expect(wellKnownBody.keys.some(key => key.kid === A2A_CARD_PUBLIC_KID)).toBe(true);
    expect(protocolBody.keys.some(key => key.kid === A2A_CARD_PUBLIC_KID)).toBe(false);
    expect(wellKnownBody.keys.every(key => key.d === undefined)).toBe(true);
    expect(wellKnown!.headers.get("cache-control")).toMatch(/max-age=300/);
  });

  it("/.well-known/jwks.json lists the receipt and separate Agent Card keys without private material", async () => {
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
    expect(body.keys).toHaveLength(4);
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

    const cardKey = body.keys.find(k => k.kid === A2A_CARD_PUBLIC_KID);
    expect(cardKey).toMatchObject({
      kty: "OKP",
      crv: "Ed25519",
      x: A2A_CARD_PUBLIC_X,
      kid: "Kye8EB2ZDSjHwvWc847QKVvHpr9PHbKxjev585kNc0w",
      alg: "EdDSA",
      use: "sig",
    });
    expect(cardKey!.kid).not.toBe(RECEIPT_PUBLIC_KID);
    expect(cardKey!.kid).toBe(
      thumbprint({ kty: "OKP", crv: "Ed25519", x: A2A_CARD_PUBLIC_X })
    );
    expect(cardKey!.d).toBeUndefined();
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
