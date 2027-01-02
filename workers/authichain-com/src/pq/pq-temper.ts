/**
 * EXPERIMENTAL post-quantum co-signatures for AuthiChain receipts.
 *
 * Wraps temper_pq.wasm, a raw C-ABI build of pq-temper/ (Temper, temper-rs
 * 0.7.0, Apache-2.0, Copyright 2026 Sing-Security,
 * https://github.com/Sing-Security/temper; see pq-temper/NOTICE).
 *
 * The Ed25519 JWS stays the authoritative receipt signature. A PQ entry is
 * additive, labelled experimental, and never changes the JWS, its payload, or
 * the verdict. Any PQ failure omits the field instead of failing the receipt.
 *
 * What is signed (both algorithms, pure FIPS 204 / FIPS 205, empty context):
 *   UTF-8( "authichain-pq-receipt/v1\n" + <compact JWS> )
 * Signing the whole compact JWS binds the PQ signature to the exact payload
 * AND to the Ed25519 signature it accompanies, so the pair cannot be mixed.
 *
 * Env (all optional; unset = no pq_signatures, nothing else changes):
 *   RECEIPT_PQ_SIGNING_KEY  (secret, never committed) 194 hex chars: the
 *                           97-byte secret from scripts/pq-receipts-keygen.mjs
 *   RECEIPT_PQ_KEYS_URL     (var) https URL of the published key document,
 *                           default https://authichain.com/.well-known/pq-keys.json
 *   RECEIPT_PQ_ALGS         (var) comma list; default "ML-DSA-65".
 *                           "ML-DSA-65,SLH-DSA-SHA2-128f" adds the 17 KB
 *                           hash-based signature (Temper's dual-seal pairing).
 */

export const PQ_RECEIPT_DOMAIN = "authichain-pq-receipt/v1\n";
export const PQ_STATUS = "experimental";
export const PQ_KEYS_PATH = "/.well-known/pq-keys.json";
export const PQ_DEFAULT_KEYS_URL = `https://authichain.com${PQ_KEYS_PATH}`;
export const PQ_KEYS_SCHEMA = "authichain-pq-keys/v1";

export const PQ_ALG_MLDSA65 = "ML-DSA-65" as const;
export const PQ_ALG_SLHDSA = "SLH-DSA-SHA2-128f" as const;
export type PqAlg = typeof PQ_ALG_MLDSA65 | typeof PQ_ALG_SLHDSA;

const ALG_CODE: Record<PqAlg, number> = {
  [PQ_ALG_MLDSA65]: 1,
  [PQ_ALG_SLHDSA]: 2,
};

export const PQ_SECRET_LEN = 97;
export const PQ_MLDSA_PK_LEN = 1952;
export const PQ_SLHDSA_PK_LEN = 32;
export const PQ_SIG_LEN: Record<PqAlg, number> = {
  [PQ_ALG_MLDSA65]: 3309,
  [PQ_ALG_SLHDSA]: 17088,
};

export const PQ_ATTRIBUTION =
  "Post-quantum signatures computed with Temper (temper-rs 0.7.0, Apache-2.0, Copyright 2026 Sing-Security, https://github.com/Sing-Security/temper). Use does not imply endorsement by Sing-Security.";

// ------------------------------------------------------------ wasm binding

type Exports = {
  memory: WebAssembly.Memory;
  pq_alloc(len: number): number;
  pq_free(ptr: number, cap: number): void;
  pq_result_ptr(): number;
  pq_result_clear(): void;
  pq_keygen(ep: number, el: number): number;
  pq_public_keys(sp: number, sl: number): number;
  pq_sign(
    alg: number,
    sp: number,
    sl: number,
    mp: number,
    ml: number,
    ep: number,
    el: number
  ): number;
  pq_verify(
    alg: number,
    pp: number,
    pl: number,
    mp: number,
    ml: number,
    gp: number,
    gl: number
  ): number;
  pq_blake3(p: number, l: number): number;
};

export type PqTemper = {
  keygen(): { secret: Uint8Array; mldsaPk: Uint8Array; slhdsaPk: Uint8Array };
  publicKeys(secret: Uint8Array): { mldsaPk: Uint8Array; slhdsaPk: Uint8Array };
  sign(alg: PqAlg, secret: Uint8Array, msg: Uint8Array): Uint8Array;
  verify(alg: PqAlg, pk: Uint8Array, msg: Uint8Array, sig: Uint8Array): boolean;
  blake3(data: Uint8Array): Uint8Array;
};

/**
 * Instantiate from a compiled WebAssembly.Module. Cloudflare Workers forbid
 * compiling wasm from bytes at runtime, so the Worker passes the module that
 * wrangler precompiles from `import mod from "./temper_pq.wasm"`; Node tests
 * compile the same file from disk.
 */
export async function instantiatePqTemper(
  mod: WebAssembly.Module
): Promise<PqTemper> {
  const inst = await WebAssembly.instantiate(mod, {});
  return bindPqTemper(inst.exports as unknown as Exports);
}

function bindPqTemper(x: Exports): PqTemper {
  const put = (bytes: Uint8Array): [number, number] => {
    const cap = Math.max(bytes.length, 1);
    const ptr = x.pq_alloc(cap);
    new Uint8Array(x.memory.buffer, ptr, bytes.length).set(bytes);
    return [ptr, cap];
  };
  const take = (rc: number): Uint8Array => {
    if (rc < 0) throw new Error(`pq_temper_error_${-rc}`);
    const out = new Uint8Array(rc);
    out.set(new Uint8Array(x.memory.buffer, x.pq_result_ptr(), rc));
    x.pq_result_clear();
    return out;
  };
  const random = (n: number): Uint8Array => {
    const b = new Uint8Array(n);
    crypto.getRandomValues(b);
    return b;
  };
  function withInputs<T>(inputs: Uint8Array[], fn: (args: number[]) => T): T {
    const held = inputs.map(put);
    try {
      return fn(held.flatMap(([p], i) => [p, inputs[i].length]));
    } finally {
      for (const [p, cap] of held) x.pq_free(p, cap);
    }
  }
  return {
    keygen() {
      const ent = random(64);
      const all = withInputs([ent], ([ep, el]) => take(x.pq_keygen(ep, el)));
      ent.fill(0);
      return {
        secret: all.slice(0, PQ_SECRET_LEN),
        mldsaPk: all.slice(PQ_SECRET_LEN, PQ_SECRET_LEN + PQ_MLDSA_PK_LEN),
        slhdsaPk: all.slice(PQ_SECRET_LEN + PQ_MLDSA_PK_LEN),
      };
    },
    publicKeys(secret) {
      const all = withInputs([secret], ([sp, sl]) =>
        take(x.pq_public_keys(sp, sl))
      );
      return {
        mldsaPk: all.slice(0, PQ_MLDSA_PK_LEN),
        slhdsaPk: all.slice(PQ_MLDSA_PK_LEN),
      };
    },
    sign(alg, secret, msg) {
      const code = ALG_CODE[alg];
      if (!code) throw new Error("pq_alg_unknown");
      return withInputs([secret, msg, random(32)], ([sp, sl, mp, ml, ep, el]) =>
        take(x.pq_sign(code, sp, sl, mp, ml, ep, el))
      );
    },
    verify(alg, pk, msg, sig) {
      const code = ALG_CODE[alg];
      if (!code) return false;
      return withInputs(
        [pk, msg, sig],
        ([pp, pl, mp, ml, gp, gl]) =>
          x.pq_verify(code, pp, pl, mp, ml, gp, gl) === 1
      );
    },
    blake3(data) {
      return withInputs([data], ([p, l]) => take(x.pq_blake3(p, l)));
    },
  };
}

// ---------------------------------------------------------------- encoding

export function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(s: string): Uint8Array | null {
  const t = s.trim();
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(t)) return null;
  const out = new Uint8Array(t.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(t.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function pqReceiptMessage(jws: string): Uint8Array {
  return new TextEncoder().encode(PQ_RECEIPT_DOMAIN + jws);
}

// ------------------------------------------------------------ key document

export type PqPublicKey = {
  kid: string;
  alg: PqAlg;
  pk: string;
  key_set: string;
};

export type PqKeysDocument = {
  schema: typeof PQ_KEYS_SCHEMA;
  status: typeof PQ_STATUS;
  authoritative: false;
  authoritative_signature: string;
  signed_message: string;
  key_set_id: string | null;
  keys: PqPublicKey[];
  attribution: string;
};

/** Temper key ids: BLAKE3(pk) per key, BLAKE3(mldsa_pk || slhdsa_pk) per set. */
export function pqKeyIds(
  t: PqTemper,
  mldsaPk: Uint8Array,
  slhdsaPk: Uint8Array
): { mldsa: string; slhdsa: string; set: string } {
  const both = new Uint8Array(mldsaPk.length + slhdsaPk.length);
  both.set(mldsaPk);
  both.set(slhdsaPk, mldsaPk.length);
  return {
    mldsa: hex(t.blake3(mldsaPk)),
    slhdsa: hex(t.blake3(slhdsaPk)),
    set: hex(t.blake3(both)),
  };
}

export function pqKeysDocument(
  t: PqTemper | null,
  pub: { mldsaPk: Uint8Array; slhdsaPk: Uint8Array } | null
): PqKeysDocument {
  const base: Omit<PqKeysDocument, "key_set_id" | "keys"> = {
    schema: PQ_KEYS_SCHEMA,
    status: PQ_STATUS,
    authoritative: false,
    authoritative_signature:
      "Ed25519 JWS (EdDSA) listed at https://authichain.com/.well-known/jwks.json",
    signed_message:
      'UTF-8("authichain-pq-receipt/v1\\n" + compact JWS); pure ML-DSA (FIPS 204) and SLH-DSA (FIPS 205), empty context',
    attribution: PQ_ATTRIBUTION,
  };
  if (!t || !pub) return { ...base, key_set_id: null, keys: [] };
  const ids = pqKeyIds(t, pub.mldsaPk, pub.slhdsaPk);
  return {
    ...base,
    key_set_id: ids.set,
    keys: [
      {
        kid: ids.mldsa,
        alg: PQ_ALG_MLDSA65,
        pk: b64url(pub.mldsaPk),
        key_set: ids.set,
      },
      {
        kid: ids.slhdsa,
        alg: PQ_ALG_SLHDSA,
        pk: b64url(pub.slhdsaPk),
        key_set: ids.set,
      },
    ],
  };
}

// ----------------------------------------------------------------- signer

export type PqSignatureEntry = {
  alg: PqAlg;
  kid: string;
  key_set: string;
  keys_url: string;
  covers: "jws";
  domain: "authichain-pq-receipt/v1";
  status: typeof PQ_STATUS;
  authoritative: false;
  sig: string;
};

export type PqEnv = {
  RECEIPT_PQ_SIGNING_KEY?: string;
  RECEIPT_PQ_KEYS_URL?: string;
  RECEIPT_PQ_ALGS?: string;
};

export type PqReceiptSigner = {
  algs: PqAlg[];
  keysUrl: string;
  publicKeys: { mldsaPk: Uint8Array; slhdsaPk: Uint8Array };
  sign(jws: string): PqSignatureEntry[];
};

export function parsePqAlgs(raw?: string): PqAlg[] | null {
  const v = (raw || "").trim();
  if (!v) return [PQ_ALG_MLDSA65];
  const out: PqAlg[] = [];
  for (const part of v.split(",")) {
    const a = part.trim();
    if (a !== PQ_ALG_MLDSA65 && a !== PQ_ALG_SLHDSA) return null;
    if (!out.includes(a)) out.push(a);
  }
  return out.length ? out : null;
}

/** Load PQ signer; returns null on missing, invalid, or revoked config. */
export function loadPqReceiptSigner(
  t: PqTemper,
  env: PqEnv | undefined,
  opts?: { revokedKeyIds?: readonly string[] }
): PqReceiptSigner | null {
  const raw = (env?.RECEIPT_PQ_SIGNING_KEY || "").trim();
  if (!raw) return null;
  const secret = fromHex(raw);
  if (!secret || secret.length !== PQ_SECRET_LEN) return null;
  const algs = parsePqAlgs(env?.RECEIPT_PQ_ALGS);
  if (!algs) return null;
  const keysUrl =
    (env?.RECEIPT_PQ_KEYS_URL || "").trim() || PQ_DEFAULT_KEYS_URL;
  try {
    if (new URL(keysUrl).protocol !== "https:") return null;
  } catch {
    return null;
  }
  let publicKeys: { mldsaPk: Uint8Array; slhdsaPk: Uint8Array };
  try {
    publicKeys = t.publicKeys(secret);
  } catch {
    return null;
  }
  const ids = pqKeyIds(t, publicKeys.mldsaPk, publicKeys.slhdsaPk);
  const revoked = opts?.revokedKeyIds ?? [];
  if (revoked.length > 0) {
    if (revoked.includes(ids.set)) return null;
    for (const alg of algs) {
      const kid = alg === PQ_ALG_MLDSA65 ? ids.mldsa : ids.slhdsa;
      if (revoked.includes(kid)) return null;
    }
  }
  return {
    algs,
    keysUrl,
    publicKeys,
    sign(jws) {
      const msg = pqReceiptMessage(jws);
      return algs.map(alg => {
        const sig = t.sign(alg, secret, msg);
        const pk =
          alg === PQ_ALG_MLDSA65 ? publicKeys.mldsaPk : publicKeys.slhdsaPk;
        // Fault check before publishing: never emit a signature that fails.
        if (!t.verify(alg, pk, msg, sig))
          throw new Error("pq_self_verify_failed");
        return {
          alg,
          kid: alg === PQ_ALG_MLDSA65 ? ids.mldsa : ids.slhdsa,
          key_set: ids.set,
          keys_url: keysUrl,
          covers: "jws" as const,
          domain: "authichain-pq-receipt/v1" as const,
          status: PQ_STATUS,
          authoritative: false as const,
          sig: b64url(sig),
        };
      });
    },
  };
}

// ------------------------------------------------------------------ verify

export type PqVerifyResult = {
  alg: string;
  kid: string;
  status:
    | "valid"
    | "invalid"
    | "unknown_key"
    | "revoked_key"
    | "unsupported_alg"
    | "malformed";
};

/**
 * Verify each pq_signatures entry against a key document. Reports per entry;
 * callers must still verify the Ed25519 JWS, which stays authoritative.
 */
export function verifyPqSignatures(
  t: PqTemper,
  jws: string,
  entries: unknown,
  keys: PqKeysDocument,
  revokedKeyIds: readonly string[] = []
): PqVerifyResult[] {
  if (!Array.isArray(entries)) return [];
  const msg = pqReceiptMessage(jws);
  return entries.map((e): PqVerifyResult => {
    const entry = (e || {}) as Partial<PqSignatureEntry>;
    const alg = String(entry.alg ?? "");
    const kid = String(entry.kid ?? "");
    const keySet = typeof entry.key_set === "string" ? entry.key_set : "";
    if (alg !== PQ_ALG_MLDSA65 && alg !== PQ_ALG_SLHDSA) {
      return { alg, kid, status: "unsupported_alg" };
    }
    if (!keySet) return { alg, kid, status: "malformed" };
    if (revokedKeyIds.includes(kid) || revokedKeyIds.includes(keySet)) {
      return { alg, kid, status: "revoked_key" };
    }
    if (!keys.key_set_id || keySet !== keys.key_set_id) {
      return { alg, kid, status: "unknown_key" };
    }
    const key = keys.keys.find(
      k => k.kid === kid && k.alg === alg && k.key_set === keySet
    );
    if (!key) return { alg, kid, status: "unknown_key" };
    let sig: Uint8Array;
    let pk: Uint8Array;
    try {
      sig = fromB64url(String(entry.sig ?? ""));
      pk = fromB64url(key.pk);
    } catch {
      return { alg, kid, status: "malformed" };
    }
    if (sig.length !== PQ_SIG_LEN[alg])
      return { alg, kid, status: "malformed" };
    return {
      alg,
      kid,
      status: t.verify(alg, pk, msg, sig) ? "valid" : "invalid",
    };
  });
}
