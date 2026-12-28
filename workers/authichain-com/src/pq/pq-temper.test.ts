// EXPERIMENTAL Temper PQ co-signature: wasm round trip, tamper detection,
// key document, fail-quiet config, and the build pin of temper_pq.wasm.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  PQ_ALG_MLDSA65,
  PQ_ALG_SLHDSA,
  PQ_KEYS_PATH,
  PQ_SIG_LEN,
  b64url,
  fromB64url,
  hex,
  instantiatePqTemper,
  loadPqReceiptSigner,
  parsePqAlgs,
  pqKeysDocument,
  pqReceiptMessage,
  verifyPqSignatures,
  type PqTemper,
} from "./pq-temper";
import { pqCoSignerFor } from "./pq-runtime";
import { tryHandlePqKeys } from "./pq-keys-route";

const WASM_PATH = join(import.meta.dirname, "temper_pq.wasm");
const PIN = JSON.parse(
  readFileSync(join(import.meta.dirname, "temper_pq.wasm.json"), "utf8")
) as { sha256: string; bytes: number };
const loader = async () => new WebAssembly.Module(readFileSync(WASM_PATH));
// A syntactically valid compact JWS (content is irrelevant to the PQ layer).
const JWS = "eyJhbGciOiJFZERTQSJ9.eyJ2IjoicmVjZWlwdC8wLjEifQ.c2lnbmF0dXJl";

let t: PqTemper;
let secretHex: string;
let keys: ReturnType<PqTemper["keygen"]>;

beforeAll(async () => {
  t = await instantiatePqTemper(await loader());
  keys = t.keygen();
  secretHex = hex(keys.secret);
});

describe("temper_pq.wasm build pin", () => {
  it("matches the recorded sha256 and size (rebuild with scripts in pq-temper/)", () => {
    const bytes = readFileSync(WASM_PATH);
    expect(bytes.length).toBe(PIN.bytes);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(PIN.sha256);
  });

  it("imports nothing from the host", async () => {
    expect(WebAssembly.Module.imports(await loader())).toEqual([]);
  });
});

describe("keygen", () => {
  it("returns a 97-byte versioned secret and FIPS-sized public keys", () => {
    expect(keys.secret.length).toBe(97);
    expect(keys.secret[0]).toBe(1);
    expect(keys.mldsaPk.length).toBe(1952);
    expect(keys.slhdsaPk.length).toBe(32);
    expect(t.publicKeys(keys.secret)).toEqual({
      mldsaPk: keys.mldsaPk,
      slhdsaPk: keys.slhdsaPk,
    });
  });

  it("two keygens differ (host entropy reaches Temper's pool)", () => {
    expect(hex(t.keygen().secret)).not.toBe(secretHex);
  });
});

describe("sign / verify round trip and tamper detection", () => {
  for (const alg of [PQ_ALG_MLDSA65, PQ_ALG_SLHDSA] as const) {
    it(`${alg}: valid, then rejects a changed message, signature, or key`, () => {
      const msg = pqReceiptMessage(JWS);
      const pk = alg === PQ_ALG_MLDSA65 ? keys.mldsaPk : keys.slhdsaPk;
      const sig = t.sign(alg, keys.secret, msg);
      expect(sig.length).toBe(PQ_SIG_LEN[alg]);
      expect(t.verify(alg, pk, msg, sig)).toBe(true);

      const badMsg = pqReceiptMessage(JWS + "x");
      expect(t.verify(alg, pk, badMsg, sig)).toBe(false);

      const badSig = sig.slice();
      badSig[100] ^= 0x01;
      expect(t.verify(alg, pk, msg, badSig)).toBe(false);

      const other = t.keygen();
      const otherPk = alg === PQ_ALG_MLDSA65 ? other.mldsaPk : other.slhdsaPk;
      expect(t.verify(alg, otherPk, msg, sig)).toBe(false);
    });
  }

  it("signs the domain-separated JWS, not the bare JWS", () => {
    const sig = t.sign(PQ_ALG_MLDSA65, keys.secret, pqReceiptMessage(JWS));
    const bare = new TextEncoder().encode(JWS);
    expect(t.verify(PQ_ALG_MLDSA65, keys.mldsaPk, bare, sig)).toBe(false);
  });
});

describe("receipt signer + key document + verify path", () => {
  it("default is ML-DSA-65 only; verifies against the published key document", () => {
    const signer = loadPqReceiptSigner(t, {
      RECEIPT_PQ_SIGNING_KEY: secretHex,
    })!;
    const entries = signer.sign(JWS);
    expect(entries.map(e => e.alg)).toEqual([PQ_ALG_MLDSA65]);
    expect(entries[0]).toMatchObject({
      status: "experimental",
      authoritative: false,
      covers: "jws",
      domain: "authichain-pq-receipt/v1",
      keys_url: "https://authichain.com/.well-known/pq-keys.json",
    });
    const doc = pqKeysDocument(t, signer.publicKeys);
    expect(doc.keys.map(k => k.alg)).toEqual([PQ_ALG_MLDSA65, PQ_ALG_SLHDSA]);
    expect(entries[0].kid).toBe(doc.keys[0].kid);
    expect(entries[0].key_set).toBe(doc.key_set_id);
    expect(verifyPqSignatures(t, JWS, entries, doc)).toEqual([
      { alg: PQ_ALG_MLDSA65, kid: doc.keys[0].kid, status: "valid" },
    ]);
    expect(
      verifyPqSignatures(t, JWS, entries, doc, [doc.key_set_id!])[0].status
    ).toBe("revoked_key");
    expect(
      verifyPqSignatures(
        t,
        JWS,
        [{ ...entries[0], key_set: "different-key-set" }],
        doc
      )[0].status
    ).toBe("unknown_key");
    expect(
      verifyPqSignatures(t, JWS, [{ ...entries[0], key_set: "" }], doc)[0].status
    ).toBe("malformed");
  });

  it("dual mode adds SLH-DSA-SHA2-128f (Temper's dual-seal pairing); both verify", () => {
    const signer = loadPqReceiptSigner(t, {
      RECEIPT_PQ_SIGNING_KEY: secretHex,
      RECEIPT_PQ_ALGS: "ML-DSA-65,SLH-DSA-SHA2-128f",
    })!;
    const entries = signer.sign(JWS);
    const doc = pqKeysDocument(t, signer.publicKeys);
    expect(verifyPqSignatures(t, JWS, entries, doc).map(r => r.status)).toEqual(
      ["valid", "valid"]
    );
    expect(
      verifyPqSignatures(t, JWS + "x", entries, doc).map(r => r.status)
    ).toEqual(["invalid", "invalid"]);
  });

  it("reports unknown keys, unsupported algorithms, and malformed signatures", () => {
    const signer = loadPqReceiptSigner(t, {
      RECEIPT_PQ_SIGNING_KEY: secretHex,
    })!;
    const [e] = signer.sign(JWS);
    const otherDoc = pqKeysDocument(t, t.publicKeys(t.keygen().secret));
    expect(verifyPqSignatures(t, JWS, [e], otherDoc)[0].status).toBe(
      "unknown_key"
    );
    const doc = pqKeysDocument(t, signer.publicKeys);
    expect(
      verifyPqSignatures(t, JWS, [{ ...e, alg: "Falcon-512" }], doc)[0].status
    ).toBe("unsupported_alg");
    const short = b64url(fromB64url(e.sig).slice(0, 100));
    expect(
      verifyPqSignatures(t, JWS, [{ ...e, sig: short }], doc)[0].status
    ).toBe("malformed");
    expect(verifyPqSignatures(t, JWS, "nope", doc)).toEqual([]);
  });

  it("fails quiet on bad config (no signer, so no pq_signatures)", () => {
    expect(loadPqReceiptSigner(t, {})).toBeNull();
    expect(loadPqReceiptSigner(t, { RECEIPT_PQ_SIGNING_KEY: "zz" })).toBeNull();
    expect(
      loadPqReceiptSigner(t, { RECEIPT_PQ_SIGNING_KEY: secretHex.slice(2) })
    ).toBeNull();
    const v2 = "02" + secretHex.slice(2);
    expect(loadPqReceiptSigner(t, { RECEIPT_PQ_SIGNING_KEY: v2 })).toBeNull();
    expect(
      loadPqReceiptSigner(t, {
        RECEIPT_PQ_SIGNING_KEY: secretHex,
        RECEIPT_PQ_ALGS: "RSA",
      })
    ).toBeNull();
    expect(
      loadPqReceiptSigner(t, {
        RECEIPT_PQ_SIGNING_KEY: secretHex,
        RECEIPT_PQ_KEYS_URL: "http://authichain.com/k.json",
      })
    ).toBeNull();
    expect(parsePqAlgs(undefined)).toEqual([PQ_ALG_MLDSA65]);
  });
});

describe("runtime co-signer", () => {
  it("is undefined when RECEIPT_PQ_SIGNING_KEY is unset", () => {
    expect(pqCoSignerFor({}, loader)).toBeUndefined();
    expect(pqCoSignerFor(undefined, loader)).toBeUndefined();
  });

  it("returns entries when configured and fails closed (throws) when module, config, or revocation fails", async () => {
    const co = pqCoSignerFor({ RECEIPT_PQ_SIGNING_KEY: secretHex }, loader)!;
    const entries = await co(JWS);
    expect(entries?.[0].alg).toBe(PQ_ALG_MLDSA65);
    const broken = pqCoSignerFor(
      { RECEIPT_PQ_SIGNING_KEY: secretHex },
      async () => {
        throw new Error("no wasm");
      }
    )!;
    await expect(broken(JWS)).rejects.toThrow("no wasm");
    const badConfig = pqCoSignerFor(
      { RECEIPT_PQ_SIGNING_KEY: "zz" },
      loader
    )!;
    await expect(badConfig(JWS)).rejects.toThrow("pq_signer_misconfigured_or_revoked");
    const revoked = pqCoSignerFor(
      { RECEIPT_PQ_SIGNING_KEY: secretHex },
      loader,
      [entries![0].kid]
    )!;
    await expect(revoked(JWS)).rejects.toThrow("pq_signer_misconfigured_or_revoked");
    expect(
      verifyPqSignatures(
        t,
        JWS,
        entries,
        pqKeysDocument(t, t.publicKeys(keys.secret)),
        [entries![0].kid]
      )[0].status
    ).toBe("revoked_key");
  });
});

describe(`GET ${PQ_KEYS_PATH}`, () => {
  const req = (method = "GET", path = PQ_KEYS_PATH) =>
    new Request(`https://authichain.com${path}`, { method });

  it("ignores other paths", async () => {
    expect(
      await tryHandlePqKeys(req("GET", "/.well-known/jwks.json"), {}, loader)
    ).toBeNull();
  });

  it("unconfigured: 200 with an empty key list, labelled experimental and non-authoritative", async () => {
    const res = (await tryHandlePqKeys(req(), {}, loader))!;
    expect(res.status).toBe(200);
    const doc = (await res.json()) as any;
    expect(doc).toMatchObject({
      schema: "authichain-pq-keys/v1",
      status: "experimental",
      authoritative: false,
      key_set_id: null,
      keys: [],
    });
    expect(doc.attribution).toContain("Sing-Security");
  });

  it("configured: publishes public keys only, matching the signer", async () => {
    const res = (await tryHandlePqKeys(
      req(),
      { RECEIPT_PQ_SIGNING_KEY: secretHex },
      loader
    ))!;
    const text = await res.text();
    expect(text).not.toContain(secretHex);
    expect(text).not.toContain(secretHex.slice(2, 66));
    const doc = JSON.parse(text);
    expect(fromB64url(doc.keys[0].pk)).toEqual(keys.mldsaPk);
    expect(fromB64url(doc.keys[1].pk)).toEqual(keys.slhdsaPk);
    const entries = loadPqReceiptSigner(t, {
      RECEIPT_PQ_SIGNING_KEY: secretHex,
    })!.sign(JWS);
    expect(verifyPqSignatures(t, JWS, entries, doc)[0].status).toBe("valid");
  });

  it("omits revoked keys from /.well-known/pq-keys.json", async () => {
    const fullDoc = pqKeysDocument(t, t.publicKeys(keys.secret));
    const revokedKid = fullDoc.keys[0].kid;
    const res = (await tryHandlePqKeys(
      req(),
      { RECEIPT_PQ_SIGNING_KEY: secretHex },
      loader,
      [revokedKid]
    ))!;
    const doc = (await res.json()) as any;
    expect(doc.keys.map((k: any) => k.kid)).not.toContain(revokedKid);
  });

  it("HEAD has no body; POST is 405", async () => {
    const head = (await tryHandlePqKeys(req("HEAD"), {}, loader))!;
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect((await tryHandlePqKeys(req("POST"), {}, loader))!.status).toBe(405);
  });
});

describe("scripts/pq-receipts-keygen.mjs", () => {
  const script = join(
    import.meta.dirname,
    "..",
    "..",
    "scripts",
    "pq-receipts-keygen.mjs"
  );

  it("refuses to write the secret inside the git checkout", async () => {
    const { spawnSync } = await import("node:child_process");
    const inside = join(import.meta.dirname, "should-not-exist.secret");
    const r = spawnSync(process.execPath, [script, "--secret-out", inside], {
      encoding: "utf8",
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("refusing");
    const { existsSync } = await import("node:fs");
    expect(existsSync(inside)).toBe(false);
  });

  it("writes a 0600 secret outside the repo and prints only public data to stderr", async () => {
    const { spawnSync } = await import("node:child_process");
    const { mkdtempSync, statSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "pq-keygen-"));
    try {
      const out = join(dir, "pq.secret");
      const r = spawnSync(process.execPath, [script, "--secret-out", out], {
        encoding: "utf8",
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("");
      const secret = readFileSync(out, "utf8").trim();
      expect(secret).toMatch(/^01[0-9a-f]{192}$/);
      expect(statSync(out).mode & 0o777).toBe(0o600);
      expect(r.stderr).not.toContain(secret.slice(2, 66));
      const summary = JSON.parse(r.stderr);
      const doc = pqKeysDocument(t, t.publicKeys(fromHexStrict(secret)));
      expect(summary.key_set_id).toBe(doc.key_set_id);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function fromHexStrict(s: string): Uint8Array {
  return Uint8Array.from(Buffer.from(s, "hex"));
}
