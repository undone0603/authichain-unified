import { readFileSync } from "node:fs";
import { createHash, webcrypto } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  UCP_AGENT_PROFILE,
  UCP_PROFILE_PATH,
  importUcpSigningKey,
  tryHandleUcpProfile,
} from "./ucp-profile-route";

const EXISTING_ED25519_KIDS = [
  "jWTo5QsZfTVi2oQqsfq9E-aSB2XZ0vrXmfE3h0amEDM",
  "T3AL7c4wZVoXk1IXvpaaHGUmoZHZ3k1mTommJu9wToQ",
  "1nFo24ne7oUuuK50fGyd2avdwtTFu8VosLpZ7-2aoDI",
];

const ES256_KID = "QiAV9ZqRck5xB0bGPKeAl72P2e8wIVnArzJDVR9-eJ8";

function ecThumbprint(jwk: { crv: string; kty: string; x: string; y: string }) {
  return createHash("sha256")
    .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }))
    .digest("base64url");
}

function call(path = UCP_PROFILE_PATH, method = "GET") {
  return tryHandleUcpProfile(
    new Request(`https://authichain.com${path}`, { method })
  );
}

describe("UCP agent profile route (/.well-known/ucp)", () => {
  it("serves GET /.well-known/ucp and trailing-slash variant with root-level keys[]", async () => {
    for (const path of ["/.well-known/ucp", "/.well-known/ucp/"]) {
      const res = call(path);
      expect(res).not.toBeNull();
      expect(res!.status).toBe(200);
      expect(res!.headers.get("content-type")).toBe(
        "application/json; charset=utf-8"
      );
      expect(res!.headers.get("access-control-allow-origin")).toBe("*");
      expect(res!.headers.get("access-control-allow-methods")).toBe(
        "GET, HEAD"
      );
      expect(res!.headers.get("allow")).toBe("GET, HEAD");
      expect(res!.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res!.headers.get("cache-control")).toMatch(/max-age=300/);

      const body = (await res!.json()) as {
        ucp: {
          version: string;
          services: Record<string, unknown[]>;
          capabilities: Record<string, unknown[]>;
          payment_handlers: Record<string, unknown>;
        };
        keys: Array<{
          kid: string;
          kty: string;
          crv: string;
          x: string;
          y?: string;
          use: string;
          alg: string;
          d?: string;
        }>;
        signing_keys?: unknown;
      };

      expect(body.ucp.version).toBe("2026-08-25");
      expect(body.ucp.services["dev.ucp.shopping"]).toEqual([
        {
          version: "2026-08-25",
          spec: "https://ucp.dev/2026-08-25/specification/overview",
          transport: "mcp",
          schema:
            "https://ucp.dev/2026-08-25/services/shopping/mcp.openrpc.json",
        },
      ]);
      expect(body.ucp.capabilities).toEqual({
        "dev.ucp.shopping.catalog.search": [{ version: "2026-08-25" }],
        "dev.ucp.shopping.checkout": [{ version: "2026-08-25" }],
      });
      expect(body.ucp.payment_handlers).toEqual({});
      expect(body.signing_keys).toBeUndefined();

      expect(body.keys).toHaveLength(4);
      expect(body.keys.slice(0, 3).map(k => k.kid)).toEqual(
        EXISTING_ED25519_KIDS
      );

      const es256 = body.keys[3];
      expect(es256).toBeDefined();
      expect(es256!.kid).toBe(ES256_KID);
      expect(es256!.kty).toBe("EC");
      expect(es256!.crv).toBe("P-256");
      expect(es256!.use).toBe("sig");
      expect(es256!.alg).toBe("ES256");
      expect(es256!.d).toBeUndefined();
      expect(
        ecThumbprint({
          crv: es256!.crv,
          kty: es256!.kty,
          x: es256!.x,
          y: es256!.y!,
        })
      ).toBe(es256!.kid);

      const imported = await webcrypto.subtle.importKey(
        "jwk",
        {
          kty: es256!.kty,
          crv: es256!.crv,
          x: es256!.x,
          y: es256!.y,
        },
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"]
      );
      expect(imported.type).toBe("public");
      expect(JSON.stringify(body)).not.toMatch(/"d":/);
    }
  });

  it("contains no private JWK fields in draft-ucp-agent-profile.json", () => {
    const raw = readFileSync(
      join(import.meta.dirname, "draft-ucp-agent-profile.json"),
      "utf8"
    );
    expect(raw).not.toMatch(/"d"\s*:/);
    const parsed = JSON.parse(raw) as {
      keys: Array<Record<string, unknown>>;
      signing_keys?: unknown;
    };
    expect(parsed.signing_keys).toBeUndefined();
    for (const key of parsed.keys) {
      expect(key.d).toBeUndefined();
    }
  });

  it("strips synthetic private JWK fields (d, p, q) from the served profile response", async () => {
    vi.resetModules();
    const baseProfile = JSON.parse(
      readFileSync(
        join(import.meta.dirname, "draft-ucp-agent-profile.json"),
        "utf8"
      )
    ) as { keys: Array<Record<string, unknown>> };
    // Synthetic test-only placeholder values (never real key material)
    const mockedProfile = {
      ...baseProfile,
      keys: baseProfile.keys.map((key, idx) =>
        idx === 0
          ? {
              ...key,
              d: "synthetic-test-d-value",
              p: "synthetic-test-p-value",
              q: "synthetic-test-q-value",
            }
          : key
      ),
    };
    vi.doMock("./draft-ucp-agent-profile.json", () => ({
      default: mockedProfile,
    }));
    try {
      const { tryHandleUcpProfile: mockedHandle, UCP_PROFILE_PATH: mockedPath } =
        await import("./ucp-profile-route");
      const res = mockedHandle(new Request(`https://authichain.com${mockedPath}`));
      expect(res).not.toBeNull();
      const body = (await res!.json()) as {
        keys: Array<Record<string, unknown>>;
      };
      for (const key of body.keys) {
        expect(key.d).toBeUndefined();
        expect(key.p).toBeUndefined();
        expect(key.q).toBeUndefined();
        expect(key.kid).toBeDefined();
      }
      const raw = JSON.stringify(body);
      expect(raw).not.toContain("synthetic-test-d-value");
      expect(raw).not.toContain("synthetic-test-p-value");
      expect(raw).not.toContain("synthetic-test-q-value");
    } finally {
      vi.doUnmock("./draft-ucp-agent-profile.json");
      vi.resetModules();
    }
  });

  it("answers HEAD with empty body, rejects POST with 405, and ignores other paths", async () => {
    const head = call(UCP_PROFILE_PATH, "HEAD");
    expect(head).not.toBeNull();
    expect(head!.status).toBe(200);
    expect(await head!.text()).toBe("");
    expect(head!.headers.get("allow")).toBe("GET, HEAD");

    const post = call(UCP_PROFILE_PATH, "POST");
    expect(post).not.toBeNull();
    expect(post!.status).toBe(405);
    expect(post!.headers.get("allow")).toBe("GET, HEAD");

    expect(call("/.well-known/jwks.json")).toBeNull();
    expect(call("/.well-known/ucp/extra")).toBeNull();
  });

  it("omits revoked keys when revokedKeyIds is passed", async () => {
    const res = tryHandleUcpProfile(
      new Request(`https://authichain.com${UCP_PROFILE_PATH}`),
      [ES256_KID]
    );
    expect(res).not.toBeNull();
    const body = (await res!.json()) as { keys: Array<{ kid: string }> };
    expect(body.keys).toHaveLength(UCP_AGENT_PROFILE.keys.length - 1);
    expect(body.keys.map(k => k.kid)).not.toContain(ES256_KID);
  });
});

describe("importUcpSigningKey runtime loader", () => {
  async function generateEphemeralPair() {
    const kp = await webcrypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"]
    );
    const priv = await webcrypto.subtle.exportKey("jwk", kp.privateKey);
    const pub = await webcrypto.subtle.exportKey("jwk", kp.publicKey);
    const kid = ecThumbprint({
      crv: pub.crv!,
      kty: pub.kty!,
      x: pub.x!,
      y: pub.y!,
    });
    return {
      kid,
      privateJwk: {
        kid,
        kty: "EC",
        crv: "P-256",
        x: priv.x!,
        y: priv.y!,
        d: priv.d!,
        use: "sig",
        alg: "ES256",
      },
      publicKey: kp.publicKey,
    };
  }

  it("imports a valid P-256 JWK from UCP_SIGNING_KEY_JWK and signs verifiable data", async () => {
    const { kid, privateJwk, publicKey } = await generateEphemeralPair();
    const loaded = await importUcpSigningKey(
      { UCP_SIGNING_KEY_JWK: JSON.stringify(privateJwk) },
      kid
    );
    expect(loaded.kid).toBe(kid);
    expect(loaded.key.type).toBe("private");

    const data = new TextEncoder().encode("ucp-signing-smoke");
    const sig = await webcrypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      loaded.key,
      data
    );
    const ok = await webcrypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      sig,
      data
    );
    expect(ok).toBe(true);
  });

  it("rejects missing, malformed, non-P-256, public-only, wrong-alg, and mismatched-kid values", async () => {
    await expect(importUcpSigningKey({})).rejects.toThrow(/required/);
    await expect(
      importUcpSigningKey({ UCP_SIGNING_KEY_JWK: "not-json" })
    ).rejects.toThrow(/valid JSON/);
    await expect(
      importUcpSigningKey({
        UCP_SIGNING_KEY_JWK: JSON.stringify({
          kid: "k",
          kty: "OKP",
          crv: "Ed25519",
          x: "a",
          d: "b",
        }),
      })
    ).rejects.toThrow(/EC P-256/);

    const { kid, privateJwk } = await generateEphemeralPair();
    const { d: _omitted, ...publicOnly } = privateJwk;
    await expect(
      importUcpSigningKey({ UCP_SIGNING_KEY_JWK: JSON.stringify(publicOnly) })
    ).rejects.toThrow(/kid, x, y, and d/);

    await expect(
      importUcpSigningKey({
        UCP_SIGNING_KEY_JWK: JSON.stringify({ ...privateJwk, alg: "ES384" }),
      })
    ).rejects.toThrow(/alg must be ES256/);

    await expect(
      importUcpSigningKey(
        { UCP_SIGNING_KEY_JWK: JSON.stringify(privateJwk) },
        "different-kid"
      )
    ).rejects.toThrow(/does not match expected kid/);

    expect(kid).not.toBe("different-kid");
  });
});
