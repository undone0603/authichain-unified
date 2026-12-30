// @vitest-environment node
import { createHash, webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  UCP_AGENT_HEADER_VALUE,
  UCP_AGENT_PROFILE_URL,
  UCP_ES256_PUBLIC_KID,
  normalizeEs256SignatureToRaw64,
  signUcpMcpRequest,
  verifyUcpMcpRequest,
  type UcpPublicJwk,
} from "./ucp-profile-route";

function ecThumbprint(jwk: { crv: string; kty: string; x: string; y: string }) {
  return createHash("sha256")
    .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }))
    .digest("base64url");
}

async function generateEphemeralEs256() {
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
  const publicJwk: UcpPublicJwk = {
    kid,
    kty: "EC",
    crv: "P-256",
    x: pub.x!,
    y: pub.y!,
    use: "sig",
    alg: "ES256",
  };
  const env = {
    UCP_SIGNING_KEY_JWK: JSON.stringify({
      ...publicJwk,
      d: priv.d!,
    }),
  };
  return { kid, publicJwk, env };
}

function encodeDerInt(bytes: Uint8Array): Uint8Array {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  let trimmed = bytes.subarray(start);
  if ((trimmed[0]! & 0x80) !== 0) {
    const padded = new Uint8Array(trimmed.length + 1);
    padded.set(trimmed, 1);
    trimmed = padded;
  }
  const out = new Uint8Array(2 + trimmed.length);
  out[0] = 0x02;
  out[1] = trimmed.length;
  out.set(trimmed, 2);
  return out;
}

function raw64ToDer(raw: Uint8Array): Uint8Array {
  const r = encodeDerInt(raw.subarray(0, 32));
  const s = encodeDerInt(raw.subarray(32, 64));
  const out = new Uint8Array(2 + r.length + s.length);
  out[0] = 0x30;
  out[1] = r.length + s.length;
  out.set(r, 2);
  out.set(s, 2 + r.length);
  return out;
}

describe("signUcpMcpRequest / verifyUcpMcpRequest (RFC 9421 + RFC 9530 ES256)", () => {
  const targetUrl = "https://merchant.example.org/mcp/ucp/checkout";
  const payload = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

  it("signs and verifies without idempotencyKey with exact 6 covered components and 64-byte r||s signature", async () => {
    const { kid, publicJwk, env } = await generateEphemeralEs256();
    const signed = await signUcpMcpRequest({
      url: targetUrl,
      body: payload,
      env,
      expectedKid: kid,
      created: 1767050000,
    });

    expect(signed.method).toBe("POST");
    expect(signed.kid).toBe(kid);
    expect(signed.headers["UCP-Agent"]).toBe(UCP_AGENT_HEADER_VALUE);
    expect(signed.headers["UCP-Agent"]).toBe(
      `profile="${UCP_AGENT_PROFILE_URL}"`
    );
    expect(signed.headers["Content-Type"]).toBe("application/json");
    expect(signed.headers["Idempotency-Key"]).toBeUndefined();

    const expectedDigest = createHash("sha256")
      .update(signed.body)
      .digest("base64");
    expect(signed.headers["Content-Digest"]).toBe(`sha-256=:${expectedDigest}:`);

    expect(signed.coveredComponents).toEqual([
      "@method",
      "@authority",
      "@path",
      "ucp-agent",
      "content-digest",
      "content-type",
    ]);
    expect(signed.signatureBytes).toHaveLength(64);
    expect(signed.headers["Signature"]).toBe(
      `sig1=:${Buffer.from(signed.signatureBytes).toString("base64")}:`
    );
    expect(signed.headers["Signature-Input"]).toBe(
      `sig1=("@method" "@authority" "@path" "ucp-agent" "content-digest" "content-type");created=1767050000;keyid="${kid}";alg="ecdsa-p256-sha256"`
    );
    expect(signed.signatureBase.endsWith("\n")).toBe(false);

    const verified = await verifyUcpMcpRequest({
      url: targetUrl,
      method: "POST",
      body: signed.body,
      headers: signed.headers,
      publicJwk,
    });
    expect(verified).toEqual({
      valid: true,
      kid,
      coveredComponents: signed.coveredComponents,
    });
  });

  it("includes idempotency-key header and covered component when idempotencyKey is provided", async () => {
    const { kid, publicJwk, env } = await generateEphemeralEs256();
    const signed = await signUcpMcpRequest({
      url: targetUrl,
      body: JSON.stringify(payload),
      env,
      expectedKid: kid,
      idempotencyKey: "idem-ucp-001",
      created: 1767050001,
    });

    expect(signed.headers["Idempotency-Key"]).toBe("idem-ucp-001");
    expect(signed.coveredComponents).toEqual([
      "@method",
      "@authority",
      "@path",
      "ucp-agent",
      "content-digest",
      "content-type",
      "idempotency-key",
    ]);

    const verified = await verifyUcpMcpRequest({
      url: targetUrl,
      method: "POST",
      body: signed.body,
      headers: new Headers(signed.headers),
      publicJwk,
    });
    expect(verified.valid).toBe(true);
    expect(verified.coveredComponents).toContain("idempotency-key");
  });

  it("rejects body, digest, component, header, signature, length, and key tampering", async () => {
    const { kid, publicJwk, env } = await generateEphemeralEs256();
    const other = await generateEphemeralEs256();
    const signed = await signUcpMcpRequest({
      url: targetUrl,
      body: payload,
      env,
      expectedKid: kid,
      idempotencyKey: "idem-tamper-1",
      created: 1767050002,
    });

    // 1. Modified body bytes (Content-Digest mismatch)
    const tamperedBody = JSON.stringify({ ...payload, id: 2 });
    expect(
      await verifyUcpMcpRequest({
        url: targetUrl,
        body: tamperedBody,
        headers: signed.headers,
        publicJwk,
      })
    ).toMatchObject({ valid: false, reason: "content_digest_mismatch" });

    // 2. Modified body with recomputed Content-Digest (signature mismatch)
    const recomputedDigest = `sha-256=:${createHash("sha256").update(tamperedBody).digest("base64")}:`;
    expect(
      await verifyUcpMcpRequest({
        url: targetUrl,
        body: tamperedBody,
        headers: { ...signed.headers, "Content-Digest": recomputedDigest },
        publicJwk,
      })
    ).toMatchObject({ valid: false, reason: "signature_verification_failed" });

    // 3. Modified @method
    expect(
      await verifyUcpMcpRequest({
        url: targetUrl,
        method: "PUT",
        body: signed.body,
        headers: signed.headers,
        publicJwk,
      })
    ).toMatchObject({ valid: false, reason: "signature_verification_failed" });

    // 4. Modified @authority
    expect(
      await verifyUcpMcpRequest({
        url: "https://evil.example.org/mcp/ucp/checkout",
        body: signed.body,
        headers: signed.headers,
        publicJwk,
      })
    ).toMatchObject({ valid: false, reason: "signature_verification_failed" });

    // 5. Modified @path
    expect(
      await verifyUcpMcpRequest({
        url: "https://merchant.example.org/mcp/ucp/other",
        body: signed.body,
        headers: signed.headers,
        publicJwk,
      })
    ).toMatchObject({ valid: false, reason: "signature_verification_failed" });

    // 6. Modified UCP-Agent, Content-Type, and Idempotency-Key
    for (const [headerName, badValue] of [
      ["UCP-Agent", 'profile="https://evil.example.org/.well-known/ucp"'],
      ["Content-Type", "text/plain"],
      ["Idempotency-Key", "idem-tamper-2"],
    ] as const) {
      expect(
        await verifyUcpMcpRequest({
          url: targetUrl,
          body: signed.body,
          headers: { ...signed.headers, [headerName]: badValue },
          publicJwk,
        })
      ).toMatchObject({ valid: false, reason: "signature_verification_failed" });
    }

    // 7. Flipped signature bit
    const flipped = new Uint8Array(signed.signatureBytes);
    flipped[0] = flipped[0]! ^ 0x01;
    expect(
      await verifyUcpMcpRequest({
        url: targetUrl,
        body: signed.body,
        headers: {
          ...signed.headers,
          Signature: `sig1=:${Buffer.from(flipped).toString("base64")}:`,
        },
        publicJwk,
      })
    ).toMatchObject({ valid: false, reason: "signature_verification_failed" });

    // 8. Non-64-byte signature (DER and truncated)
    const derSig = raw64ToDer(signed.signatureBytes);
    expect(
      await verifyUcpMcpRequest({
        url: targetUrl,
        body: signed.body,
        headers: {
          ...signed.headers,
          Signature: `sig1=:${Buffer.from(derSig).toString("base64")}:`,
        },
        publicJwk,
      })
    ).toMatchObject({ valid: false, reason: "invalid_signature_length" });

    expect(
      await verifyUcpMcpRequest({
        url: targetUrl,
        body: signed.body,
        headers: {
          ...signed.headers,
          Signature: `sig1=:${Buffer.from(signed.signatureBytes.subarray(0, 63)).toString("base64")}:`,
        },
        publicJwk,
      })
    ).toMatchObject({ valid: false, reason: "invalid_signature_length" });

    // 9. Wrong public key
    expect(
      await verifyUcpMcpRequest({
        url: targetUrl,
        body: signed.body,
        headers: signed.headers,
        publicJwk: other.publicJwk,
      })
    ).toMatchObject({ valid: false, reason: "kid_mismatch" });
  });

  it("pins expectedKid to the published UCP ES256 kid by default", async () => {
    const { kid, env } = await generateEphemeralEs256();
    expect(kid).not.toBe(UCP_ES256_PUBLIC_KID);

    await expect(
      signUcpMcpRequest({
        url: targetUrl,
        body: payload,
        env,
      })
    ).rejects.toThrow(/does not match expected kid/);

    const ok = await signUcpMcpRequest({
      url: targetUrl,
      body: payload,
      env,
      expectedKid: kid,
    });
    expect(ok.kid).toBe(kid);
  });

  it("converts ASN.1 DER ES256 signatures into fixed-width 64-byte r||s", async () => {
    const { kid, env } = await generateEphemeralEs256();
    const signed = await signUcpMcpRequest({
      url: targetUrl,
      body: payload,
      env,
      expectedKid: kid,
    });
    const der = raw64ToDer(signed.signatureBytes);
    expect(der.length).not.toBe(64);
    expect(normalizeEs256SignatureToRaw64(der)).toEqual(signed.signatureBytes);
    expect(normalizeEs256SignatureToRaw64(signed.signatureBytes)).toEqual(
      signed.signatureBytes
    );
    expect(() =>
      normalizeEs256SignatureToRaw64(new Uint8Array([1, 2, 3]))
    ).toThrow(/64-byte raw/);
  });

  it("rejects non-HTTPS URLs and CR/LF header values", async () => {
    const { kid, env } = await generateEphemeralEs256();
    await expect(
      signUcpMcpRequest({
        url: "http://merchant.example.org/mcp",
        body: payload,
        env,
        expectedKid: kid,
      })
    ).rejects.toThrow(/https:/);

    await expect(
      signUcpMcpRequest({
        url: targetUrl,
        body: payload,
        env,
        expectedKid: kid,
        idempotencyKey: "bad\r\nkey",
      })
    ).rejects.toThrow(/CR or LF/);
  });

  it("round-trips quoted nonce containing commas and spaces", async () => {
    const { kid, publicJwk, env } = await generateEphemeralEs256();
    const signed = await signUcpMcpRequest({
      url: targetUrl,
      body: payload,
      env,
      expectedKid: kid,
      nonce: "abc, def",
      created: 1767050003,
    });

    expect(signed.headers["Signature-Input"]).toContain(';nonce="abc, def"');
    const verified = await verifyUcpMcpRequest({
      url: targetUrl,
      method: "POST",
      body: signed.body,
      headers: signed.headers,
      publicJwk,
    });
    expect(verified.valid).toBe(true);
  });

  it("covers @query when URL includes query string and rejects missing @query", async () => {
    const { kid, publicJwk, env } = await generateEphemeralEs256();
    const urlWithQuery = `${targetUrl}?foo=bar`;
    const signed = await signUcpMcpRequest({
      url: urlWithQuery,
      body: payload,
      env,
      expectedKid: kid,
      created: 1767050004,
    });

    expect(signed.coveredComponents).toContain("@query");
    const verified = await verifyUcpMcpRequest({
      url: urlWithQuery,
      method: "POST",
      body: signed.body,
      headers: signed.headers,
      publicJwk,
    });
    expect(verified.valid).toBe(true);
    expect(verified.coveredComponents).toContain("@query");

    const signedWithoutQuery = await signUcpMcpRequest({
      url: targetUrl,
      body: payload,
      env,
      expectedKid: kid,
      created: 1767050005,
    });
    expect(
      await verifyUcpMcpRequest({
        url: urlWithQuery,
        method: "POST",
        body: signedWithoutQuery.body,
        headers: signedWithoutQuery.headers,
        publicJwk,
      })
    ).toMatchObject({ valid: false, reason: "missing_query_component" });
  });

  it("enforces expires when present and preserves acceptance when omitted", async () => {
    const { kid, publicJwk, env } = await generateEphemeralEs256();
    const signed = await signUcpMcpRequest({
      url: targetUrl,
      body: payload,
      env,
      expectedKid: kid,
      created: 1767050000,
      expires: 1767050300,
    });

    expect(
      await verifyUcpMcpRequest({
        url: targetUrl,
        method: "POST",
        body: signed.body,
        headers: signed.headers,
        publicJwk,
        now: 1767050299,
      })
    ).toMatchObject({ valid: true });

    expect(
      await verifyUcpMcpRequest({
        url: targetUrl,
        method: "POST",
        body: signed.body,
        headers: signed.headers,
        publicJwk,
        now: 1767050300,
      })
    ).toMatchObject({ valid: false, reason: "signature_expired" });

    const withoutExpires = await signUcpMcpRequest({
      url: targetUrl,
      body: payload,
      env,
      expectedKid: kid,
      created: 1767050000,
    });
    expect(
      await verifyUcpMcpRequest({
        url: targetUrl,
        method: "POST",
        body: withoutExpires.body,
        headers: withoutExpires.headers,
        publicJwk,
        now: 1800000000,
      })
    ).toMatchObject({ valid: true });
  });

  it("rejects partial component coverage and uncovered Idempotency-Key headers", async () => {
    const { kid, publicJwk, env } = await generateEphemeralEs256();
    const kp = await webcrypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"]
    );
    const priv = await webcrypto.subtle.exportKey("jwk", kp.privateKey);
    const pub = await webcrypto.subtle.exportKey("jwk", kp.publicKey);
    const partialKid = ecThumbprint({
      crv: pub.crv!,
      kty: pub.kty!,
      x: pub.x!,
      y: pub.y!,
    });
    const partialPub: UcpPublicJwk = {
      kid: partialKid,
      kty: "EC",
      crv: "P-256",
      x: pub.x!,
      y: pub.y!,
      use: "sig",
      alg: "ES256",
    };
    const bodyText = JSON.stringify(payload);
    const digest = `sha-256=:${createHash("sha256").update(bodyText).digest("base64")}:`;
    const params = `("@path");created=1767050000;keyid="${partialKid}";alg="ecdsa-p256-sha256"`;
    const sigBase = `"@path": /mcp/ucp/checkout\n"@signature-params": ${params}`;
    const privKey = await webcrypto.subtle.importKey(
      "jwk",
      { kty: "EC", crv: "P-256", x: priv.x!, y: priv.y!, d: priv.d! },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"]
    );
    const rawSig = new Uint8Array(
      await webcrypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        privKey,
        new TextEncoder().encode(sigBase)
      )
    );
    expect(
      await verifyUcpMcpRequest({
        url: targetUrl,
        method: "POST",
        body: bodyText,
        headers: {
          "Content-Type": "application/json",
          "Content-Digest": digest,
          "UCP-Agent": UCP_AGENT_HEADER_VALUE,
          "Signature-Input": `sig1=${params}`,
          Signature: `sig1=:${Buffer.from(rawSig).toString("base64")}:`,
        },
        publicJwk: partialPub,
      })
    ).toMatchObject({ valid: false, reason: "missing_required_component" });

    // Valid baseline signature, then Idempotency-Key injected without coverage
    const signedWithoutIdem = await signUcpMcpRequest({
      url: targetUrl,
      body: payload,
      env,
      expectedKid: kid,
      created: 1767050006,
    });
    expect(
      await verifyUcpMcpRequest({
        url: targetUrl,
        method: "POST",
        body: signedWithoutIdem.body,
        headers: {
          ...signedWithoutIdem.headers,
          "Idempotency-Key": "injected-key",
        },
        publicJwk,
      })
    ).toMatchObject({ valid: false, reason: "missing_idempotency_key_component" });
  });
});
