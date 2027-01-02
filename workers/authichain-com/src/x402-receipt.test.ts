import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { describe, expect, it, vi } from "vitest";
import {
  addressFromPublicKey,
  bytesToHex,
  personalMessageHash,
  recoverPersonalSignAddress,
} from "./eip191";
import {
  AUTHORIZATION_USED_TOPIC,
  RECEIPT_AMOUNT_ATOMIC,
  RECEIPT_DEFAULT_RPC_URL,
  RECEIPT_DEFAULT_LOGS_RPC_URL,
  RECEIPT_DEFAULT_LOOKBACK_BLOCKS,
  RECEIPT_LOGS_CHUNK_BLOCKS,
  RECEIPT_MAX_LOOKBACK_BLOCKS,
  RECEIPT_PATH,
  RECEIPT_TYP,
  RECEIPT_VERDICTS,
  TRANSFER_TOPIC,
  ChainReadError,
  logChainReadError,
  loadReceiptSigner,
  receiptInputExample,
  receiptInputSchema,
  receiptLookbackBlocks,
  receiptOutputExample,
  receiptOpenApiPaths,
  receiptOutputSchema,
  RECEIPT_CDP_TIMEOUT_MS,
  receiptRequestMessage,
  receiptRpcFallbackUrls,
  receiptRpcUrl,
  receiptLogsRpcUrl,
  RECEIPT_DESCRIPTION,
  RECEIPT_SERVICE_NAME,
  receiptCdpSettleBody,
  rfc7638Thumbprint,
  tryHandleX402Receipt,
  type ReceiptEnv,
} from "./x402-receipt";
import { RECEIPT_PUBLIC_KID, RECEIPT_PUBLIC_X } from "./protocol-jwks-route";
import { tryHandleX402 } from "./x402-routes";
import {
  BASE_USDC_ASSET,
  compactPaymentRequiredForHeader,
} from "../../../src/lib/x402";
import { retentionExtension } from "./x402-retain";
import { stableStringify } from "../../../src/lib/x402-tiers";

// The banned label is built at runtime so this file itself has 0 occurrences.
const BANNED = new RegExp(["w", "a", "s", "h"].join(""), "i");

const TREASURY = "0xC0D26735fd9e868eacc60400ef3171Fa4161177f";
const BUYER = "0x1234567890abcdef1234567890abcdef12345678";
const PAYER = "0x00000000000000000000000000000000000000aa";
const OTHER = "0x00000000000000000000000000000000000000bb";
const RELAYER = "0x97acce2700000000000000000000000000000001";
const TX = `0x${"ab".repeat(32)}`;
const NOW = new Date("2026-12-11T10:00:00.000Z");
const JWKS = "https://authichain.com/.well-known/jwks.json";

function kvStub() {
  const m = new Map<string, string>();
  return {
    m,
    get: async (k: string) => m.get(k) ?? null,
    put: async (k: string, v: string) => void m.set(k, v),
    delete: async (k: string) => void m.delete(k),
  };
}

function b64(bytes: ArrayBuffer): string {
  return Buffer.from(new Uint8Array(bytes)).toString("base64");
}

async function ed25519Env() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const pub = (await crypto.subtle.exportKey(
    "jwk",
    pair.publicKey
  )) as JsonWebKey;
  const kid = await rfc7638Thumbprint(pub.x!);
  return {
    key: b64(pkcs8 as ArrayBuffer),
    kid,
    publicKey: pair.publicKey,
    jwk: pub,
  };
}

function owner() {
  const sk = secp256k1.utils.randomSecretKey();
  const address = addressFromPublicKey(secp256k1.getPublicKey(sk, false));
  return { sk, address };
}

function personalSign(sk: Uint8Array, message: string): string {
  const hash = personalMessageHash(message);
  const raw = secp256k1.sign(hash, sk, { prehash: false, format: "recovered" });
  const sig = secp256k1.Signature.fromBytes(raw, "recovered");
  const r = sig.r.toString(16).padStart(64, "0");
  const s = sig.s.toString(16).padStart(64, "0");
  const v = (27 + (sig.recovery ?? 0)).toString(16);
  return `0x${r}${s}${v}`;
}

function signedBody(
  sk: Uint8Array,
  payTo: string,
  overrides: Record<string, string> = {}
) {
  const issuedAt = overrides.issuedAt ?? NOW.toISOString();
  const tx = overrides.tx ?? TX;
  const signature = personalSign(
    sk,
    receiptRequestMessage({ payTo, tx: overrides.signedTx ?? tx, issuedAt })
  );
  return { payTo, tx, issuedAt, signature };
}

let nonceSeq = 0;
function paymentHeader(p: Record<string, unknown> = {}) {
  nonceSeq += 1;
  return Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepted: { scheme: "exact", network: "eip155:8453", amount: "10000" },
      payload: {
        signature: "0xsig",
        authorization: {
          from: BUYER,
          value: "10000",
          nonce: `0x${nonceSeq.toString(16).padStart(64, "0")}`,
          validBefore: String(Math.floor(NOW.getTime() / 1000) + 300),
        },
      },
      ...p,
    })
  ).toString("base64");
}

const pad = (a: string) => `0x${a.toLowerCase().slice(2).padStart(64, "0")}`;

type ChainOpts = {
  receipt?: "none" | "ok" | "reverted";
  to?: string;
  authorization?: boolean;
  selector?: string;
  fundingLogs?: number;
  failMethod?: string;
  chainId?: string;
};

function chainFetch(payTo: string, o: ChainOpts = {}) {
  const calls: Array<{ method: string; params: unknown[] }> = [];
  const impl = vi.fn(
    async (_url: string | URL | Request, init?: RequestInit) => {
      const req = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
        params: unknown[];
      };
      calls.push({ method: req.method, params: req.params });
      if (o.failMethod === req.method)
        return new Response("down", { status: 502 });
      let result: unknown = null;
      switch (req.method) {
        case "eth_blockNumber":
          result = "0x3f0d0f0"; // 66,113,776
          break;
        case "eth_chainId":
          result = o.chainId ?? "0x2105"; // 8453 (Base)
          break;
        case "eth_getTransactionReceipt": {
          if (o.receipt === "none") {
            result = null;
            break;
          }
          const logs = [
            {
              address: BASE_USDC_ASSET,
              topics: [TRANSFER_TOPIC, pad(PAYER), pad(o.to ?? payTo)],
              data: `0x${(10000).toString(16).padStart(64, "0")}`,
            },
          ];
          if (o.authorization !== false) {
            logs.push({
              address: BASE_USDC_ASSET,
              topics: [
                AUTHORIZATION_USED_TOPIC,
                pad(PAYER),
                `0x${"cd".repeat(32)}`,
              ],
              data: "0x",
            });
          }
          result = {
            status: o.receipt === "reverted" ? "0x0" : "0x1",
            blockNumber: "0x3f0c000", // 66,109,440
            from: RELAYER,
            to: BASE_USDC_ASSET,
            logs,
          };
          break;
        }
        case "eth_getTransactionByHash":
          result = {
            from: RELAYER,
            input: `${o.selector ?? "0xe3ee160e"}${"00".repeat(32)}`,
          };
          break;
        case "eth_getBlockByNumber":
          result = { timestamp: "0x693a8c00" };
          break;
        case "eth_getLogs": {
          const n = o.fundingLogs ?? 0;
          // Put every funding log in the first chunk only.
          const first =
            calls.filter(c => c.method === "eth_getLogs").length === 1;
          result = first
            ? Array.from({ length: n }, () => ({
                address: BASE_USDC_ASSET,
                topics: [],
                data: "0x1",
              }))
            : [];
          break;
        }
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: req.id, result }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    }
  );
  return { impl: impl as unknown as typeof fetch, calls, spy: impl };
}

function okSettle() {
  return vi.fn(async () => ({
    settled: true,
    trustless: true,
    txHash: `0x${"ef".repeat(32)}`,
  }));
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request(`https://authichain.com${RECEIPT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function configuredEnv(extra: Partial<ReceiptEnv> = {}): Promise<{
  env: ReceiptEnv;
  signing: Awaited<ReturnType<typeof ed25519Env>>;
}> {
  const signing = await ed25519Env();
  return {
    signing,
    env: {
      RECEIPT_SIGNING_KEY: signing.key,
      RECEIPT_SIGNING_KID: signing.kid,
      RECEIPT_JWKS_URL: JWKS,
      X402_PAY_TO: TREASURY,
      ...extra,
    },
  };
}

function b64urlDecode(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(
    Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64")
  );
}

async function verifyJws(jws: string, publicKey: CryptoKey) {
  const [h, p, s] = jws.split(".");
  const ok = await crypto.subtle.verify(
    { name: "Ed25519" },
    publicKey,
    b64urlDecode(s),
    new TextEncoder().encode(`${h}.${p}`)
  );
  return {
    ok,
    header: JSON.parse(Buffer.from(b64urlDecode(h)).toString("utf8")),
    payload: JSON.parse(Buffer.from(b64urlDecode(p)).toString("utf8")),
  };
}

/** Minimal JSON Schema (2020-12 subset) checker for the schemas we publish. */
function validate(schema: any, value: any, path = "$"): string[] {
  const errs: string[] = [];
  const types: string[] | undefined =
    schema.type === undefined
      ? undefined
      : Array.isArray(schema.type)
        ? schema.type
        : [schema.type];
  const typeOf = (v: any) =>
    v === null
      ? "null"
      : Array.isArray(v)
        ? "array"
        : Number.isInteger(v)
          ? "integer"
          : typeof v;
  if (types) {
    const t = typeOf(value);
    const ok = types.some(
      x => x === t || (x === "number" && (t === "integer" || t === "number"))
    );
    if (!ok) return [`${path}: type ${t} not in ${types.join("|")}`];
  }
  if (value === null) return errs;
  if ("const" in schema && value !== schema.const) errs.push(`${path}: const`);
  if (schema.enum && !schema.enum.includes(value))
    errs.push(`${path}: enum ${value}`);
  if (
    schema.pattern &&
    typeof value === "string" &&
    !new RegExp(schema.pattern).test(value)
  ) {
    errs.push(`${path}: pattern`);
  }
  if (
    typeof value === "number" &&
    schema.minimum !== undefined &&
    value < schema.minimum
  ) {
    errs.push(`${path}: minimum`);
  }
  if (typeOf(value) === "object") {
    for (const k of schema.required ?? [])
      if (!(k in value)) errs.push(`${path}.${k}: required`);
    for (const [k, sub] of Object.entries(schema.properties ?? {})) {
      if (k in value) errs.push(...validate(sub, value[k], `${path}.${k}`));
    }
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(value)) {
        if (!(k in (schema.properties ?? {})))
          errs.push(`${path}.${k}: additional`);
      }
    }
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((v, i) =>
      errs.push(...validate(schema.items, v, `${path}[${i}]`))
    );
  }
  return errs;
}

async function paidCall(
  o: ChainOpts = {},
  bodyFn?: (sk: Uint8Array, addr: string) => unknown
) {
  const { env, signing } = await configuredEnv();
  const me = owner();
  const chain = chainFetch(me.address, o);
  const settle = okSettle();
  const store = kvStub();
  const body = bodyFn
    ? bodyFn(me.sk, me.address)
    : signedBody(me.sk, me.address);
  const res = (await tryHandleX402Receipt(
    post(body, { "X-PAYMENT": paymentHeader() }),
    env,
    {
      fetchImpl: chain.impl,
      now: NOW,
      settle,
      replayStore: store,
    }
  ))!;
  return { res, chain, settle, store, signing, me };
}

describe("eip191 personal_sign recovery", () => {
  it("matches the public viem/Hardhat account #0 'hello world' vector", () => {
    expect(
      recoverPersonalSignAddress(
        "hello world",
        "0xa461f509887bd19e312c0c58467ce8ff8e300d3c1a90b608a760c5b80318eaf15fe57c96f9175d6cd4daad4663763baa7e78836e067d0163e9a2ccf2ff753f5b1b"
      )
    ).toBe("0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266");
  });

  it("round-trips a fresh key and refuses malformed or high-s signatures", () => {
    const me = owner();
    const sig = personalSign(me.sk, "hi");
    expect(recoverPersonalSignAddress("hi", sig)).toBe(me.address);
    expect(recoverPersonalSignAddress("hi!", sig)).not.toBe(me.address);
    expect(recoverPersonalSignAddress("hi", "0x1234")).toBeNull();
    expect(recoverPersonalSignAddress("hi", `0x${"00".repeat(65)}`)).toBeNull();
    // Flip s to n - s: same point, high-s form. EIP-2 refuses it.
    const n = secp256k1.Point.CURVE().n;
    const s = BigInt(`0x${sig.slice(66, 130)}`);
    const high = `${sig.slice(0, 66)}${(n - s).toString(16).padStart(64, "0")}${sig.slice(130)}`;
    expect(recoverPersonalSignAddress("hi", high)).toBeNull();
    expect(bytesToHex(new Uint8Array([1, 255]))).toBe("0x01ff");
  });
});

describe("routing", () => {
  it("only claims /api/x402/receipt and the existing x402 router does not", async () => {
    expect(
      await tryHandleX402Receipt(new Request("https://authichain.com/api/x402"))
    ).toBeNull();
    expect(
      await tryHandleX402(new Request(`https://authichain.com${RECEIPT_PATH}`))
    ).toBeNull();
    const { env } = await configuredEnv();
    const res = await tryHandleX402Receipt(
      new Request(`https://authichain.com${RECEIPT_PATH}/`),
      env
    );
    expect(res!.status).toBe(402);
    const del = await tryHandleX402Receipt(
      new Request(`https://authichain.com${RECEIPT_PATH}`, {
        method: "DELETE",
      }),
      env
    );
    expect(del!.status).toBe(405);
  });
});

describe("fail closed when the signing key config is unset", () => {
  const cases: Array<[string, (e: ReceiptEnv) => ReceiptEnv, string]> = [
    [
      "key unset",
      e => ({ ...e, RECEIPT_SIGNING_KEY: undefined }),
      "signing_key_unset",
    ],
    [
      "kid unset",
      e => ({ ...e, RECEIPT_SIGNING_KID: "" }),
      "signing_kid_unset",
    ],
    [
      "jwks unset",
      e => ({ ...e, RECEIPT_JWKS_URL: undefined }),
      "jwks_url_unset",
    ],
    [
      "jwks not https",
      e => ({ ...e, RECEIPT_JWKS_URL: "http://authichain.com/j" }),
      "jwks_url_not_https",
    ],
    [
      "kid mismatch",
      e => ({
        ...e,
        RECEIPT_SIGNING_KID: RECEIPT_PUBLIC_KID,
      }),
      "signing_kid_mismatch",
    ],
    [
      "key garbage",
      e => ({ ...e, RECEIPT_SIGNING_KEY: "not-a-key" }),
      "signing_key_invalid",
    ],
  ];
  for (const [name, mutate, reason] of cases) {
    it(`${name}: 503 on quote and on a paid POST, no chain read, no settle`, async () => {
      const { env } = await configuredEnv();
      const bad = mutate(env);
      const me = owner();
      const chain = chainFetch(me.address);
      const settle = okSettle();
      const quote = await tryHandleX402Receipt(
        new Request(`https://authichain.com${RECEIPT_PATH}`),
        bad
      );
      expect(quote!.status).toBe(503);
      expect(quote!.headers.get("PAYMENT-REQUIRED")).toBeNull();
      const paid = await tryHandleX402Receipt(
        post(signedBody(me.sk, me.address), { "X-PAYMENT": paymentHeader() }),
        bad,
        { fetchImpl: chain.impl, now: NOW, settle, replayStore: kvStub() }
      );
      expect(paid!.status).toBe(503);
      const body = (await paid!.json()) as {
        error: string;
        reason: string;
        settled: boolean;
      };
      expect(body).toMatchObject({
        error: "receipt_signing_not_configured",
        reason,
        settled: false,
      });
      expect(chain.spy).not.toHaveBeenCalled();
      expect(settle).not.toHaveBeenCalled();
    });
  }

  it("the published receipt kid is the RFC 7638 thumbprint of the published public x", async () => {
    expect(await rfc7638Thumbprint(RECEIPT_PUBLIC_X)).toBe(RECEIPT_PUBLIC_KID);
  });

  it("accepts a private OKP JWK as well as PKCS#8", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
    ])) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey(
      "jwk",
      pair.privateKey
    )) as JsonWebKey;
    const kid = await rfc7638Thumbprint(jwk.x!);
    const r = await loadReceiptSigner({
      RECEIPT_SIGNING_KEY: JSON.stringify(jwk),
      RECEIPT_SIGNING_KID: kid,
      RECEIPT_JWKS_URL: JWKS,
    });
    expect(r.ok).toBe(true);
  });

  it("accepts PEM and base64(PEM) PKCS#8 key material", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const der = b64(
      (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer
    );
    const pub = (await crypto.subtle.exportKey(
      "jwk",
      pair.publicKey
    )) as JsonWebKey;
    const kid = await rfc7638Thumbprint(pub.x!);
    const label = ["PRIVATE", "KEY"].join(" ");
    const pem = `-----BEGIN ${label}-----\n${der}\n-----END ${label}-----\n`;
    for (const material of [pem, Buffer.from(pem).toString("base64")]) {
      const r = await loadReceiptSigner({
        RECEIPT_SIGNING_KEY: material,
        RECEIPT_SIGNING_KID: kid,
        RECEIPT_JWKS_URL: JWKS,
      });
      expect(r.ok).toBe(true);
    }
  });

  it("payments_not_configured when X402_PAY_TO is unset", async () => {
    const { env } = await configuredEnv({ X402_PAY_TO: "" });
    const res = await tryHandleX402Receipt(
      new Request(`https://authichain.com${RECEIPT_PATH}`),
      env
    );
    expect(res!.status).toBe(503);
    expect(((await res!.json()) as { error: string }).error).toBe(
      "payments_not_configured"
    );
  });
});

describe("402 quote", () => {
  it("quotes 10000 atomic USDC on Base to the existing treasury payTo (GET, empty POST, HEAD)", async () => {
    const { env } = await configuredEnv();
    for (const r of [
      new Request(`https://authichain.com${RECEIPT_PATH}`),
      post(undefined),
      post({}),
    ]) {
      const res = (await tryHandleX402Receipt(r, env))!;
      expect(res.status).toBe(402);
      const body = (await res.json()) as any;
      expect(body.x402Version).toBe(2);
      expect(body.accepts).toHaveLength(1);
      expect(body.accepts[0]).toMatchObject({
        scheme: "exact",
        network: "eip155:8453",
        amount: "10000",
        asset: BASE_USDC_ASSET,
        payTo: TREASURY,
        extra: {
          name: "USD Coin",
          version: "2",
          facilitator: "https://api.cdp.coinbase.com/platform/v2/x402",
        },
      });
      expect(body.resource.url).toBe(`https://authichain.com${RECEIPT_PATH}`);
      const header = JSON.parse(
        Buffer.from(res.headers.get("PAYMENT-REQUIRED")!, "base64").toString(
          "utf8"
        )
      );
      // Compact header: same terms, no outputSchema / bazaar extension.
      expect(header).toEqual(compactPaymentRequiredForHeader(body));
      expect(header.accepts).toEqual(body.accepts);
      expect(header.accepts[0].outputSchema).toBeUndefined();
      const { bazaar: headerBazaar, ...headerOthers } = header.extensions;
      expect(headerOthers).toEqual(retentionExtension());
      expect(headerBazaar.info.input).toBeTruthy();
      expect(header.accepts[0].extra.facilitator).toBe(
        "https://api.cdp.coinbase.com/platform/v2/x402"
      );
      expect(RECEIPT_AMOUNT_ATOMIC).toBe("10000");
    }
    const head = (await tryHandleX402Receipt(
      new Request(`https://authichain.com${RECEIPT_PATH}`, { method: "HEAD" }),
      env
    ))!;
    expect(head.status).toBe(402);
    expect(head.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
  });

  it("carries full input and output schemas, and the examples validate against them", async () => {
    const { env } = await configuredEnv();
    const res = (await tryHandleX402Receipt(post({}), env))!;
    const body = (await res.json()) as any;
    const accept = body.accepts[0];
    expect(accept.outputSchema).toBeUndefined();
    const info = body.extensions.bazaar.info;
    expect(info.input).toMatchObject({
      type: "http",
      method: "POST",
      bodyType: "json",
    });
    const schema = body.extensions.bazaar.schema;
    expect(schema.properties.input.properties.body).toEqual(
      receiptInputSchema()
    );
    expect(schema.properties.output.properties.example).toEqual(
      receiptOutputSchema()
    );
    expect(validate(schema, info)).toEqual([]);
    expect(validate(receiptInputSchema(), info.input.body)).toEqual([]);
    expect(validate(receiptOutputSchema(), info.output.example)).toEqual([]);
    expect(validate(receiptInputSchema(), receiptInputExample())).toEqual([]);
    expect(validate(receiptOutputSchema(), receiptOutputExample())).toEqual([]);
    expect(receiptInputSchema().required).toEqual([
      "payTo",
      "tx",
      "issuedAt",
      "signature",
    ]);
  });

  it("unpaid malformed body is 400 before any quote; no chain read", async () => {
    const { env } = await configuredEnv();
    const chain = chainFetch(OTHER);
    const res = (await tryHandleX402Receipt(
      post({ payTo: "nope", tx: "0x1" }),
      env,
      { fetchImpl: chain.impl }
    ))!;
    expect(res.status).toBe(400);
    expect(chain.spy).not.toHaveBeenCalled();
    const bad = await tryHandleX402Receipt(
      new Request(`https://authichain.com${RECEIPT_PATH}`, {
        method: "POST",
        body: "{not json",
      }),
      env
    );
    expect(bad!.status).toBe(400);
  });

  it("unpaid well-formed body still gets only the quote (no free chain read)", async () => {
    const { env } = await configuredEnv();
    const me = owner();
    const chain = chainFetch(me.address);
    const res = (await tryHandleX402Receipt(
      post(signedBody(me.sk, me.address)),
      env,
      { fetchImpl: chain.impl }
    ))!;
    expect(res.status).toBe(402);
    expect(chain.spy).not.toHaveBeenCalled();
  });

  it("refuses oversize bodies", async () => {
    const { env } = await configuredEnv();
    const res = await tryHandleX402Receipt(
      post({ pad: "x".repeat(9000) }),
      env
    );
    expect(res!.status).toBe(413);
  });
});

describe("payTo ownership (address signature)", () => {
  it("accepts a signature from the requester's own payTo", async () => {
    const { res, settle } = await paidCall();
    expect(res.status).toBe(200);
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it("rejects a third-party query: payTo signed by a different wallet -> 403, no read, no settle", async () => {
    const { res, chain, settle } = await paidCall({}, (_sk, addr) => {
      const stranger = owner();
      return signedBody(stranger.sk, addr);
    });
    expect(res.status).toBe(403);
    expect((await res.json()) as any).toMatchObject({
      error: "payto_ownership_not_proven",
      settled: false,
    });
    expect(chain.spy).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  it("rejects a signature over a different tx (signature not bound to this request)", async () => {
    const { res, settle } = await paidCall({}, (sk, addr) =>
      signedBody(sk, addr, { signedTx: `0x${"11".repeat(32)}` })
    );
    expect(res.status).toBe(403);
    expect(settle).not.toHaveBeenCalled();
  });

  it("rejects a bad (well-formed but invalid) signature", async () => {
    const { res, settle } = await paidCall({}, (_sk, addr) => ({
      payTo: addr,
      tx: TX,
      issuedAt: NOW.toISOString(),
      signature: `0x${"11".repeat(64)}1b`,
    }));
    expect(res.status).toBe(403);
    expect(settle).not.toHaveBeenCalled();
  });

  it("rejects a stale signature (issuedAt older than 600 s)", async () => {
    const { res, settle } = await paidCall({}, (sk, addr) =>
      signedBody(sk, addr, { issuedAt: "2026-12-11T09:40:00.000Z" })
    );
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error).toBe(
      "ownership_signature_expired"
    );
    expect(settle).not.toHaveBeenCalled();
  });

  it("paid but malformed body is 400 before settlement", async () => {
    const { res, settle } = await paidCall({}, () => ({ payTo: OTHER }));
    expect(res.status).toBe(400);
    expect(settle).not.toHaveBeenCalled();
  });
});

describe("verdicts", () => {
  it("settled: EIP-3009 transfer to own payTo, no payTo funding in lookback; JWS verifies", async () => {
    const { res, signing, me, chain } = await paidCall();
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(validate(receiptOutputSchema(), body)).toEqual([]);
    const p = body.receipt.payload;
    expect(p.verdict).toBe("settled");
    expect(p.observed_pattern).toBeNull();
    expect(p.pay_to).toBe(me.address);
    expect(p.payer).toBe(PAYER);
    expect(p.amount_atomic).toBe("10000");
    expect(p.block).toBe(0x3f0c000);
    expect(p.confirmations_at_issue).toBe(0x3f0d0f0 - 0x3f0c000);
    expect(p.settlement).toMatchObject({
      authorization_used: true,
      selector: "0xe3ee160e",
    });
    expect(
      p.checks.find((c: any) => c.id === "payto_funded_payer_lookback")
    ).toMatchObject({
      result: "pass",
      transfers_found: 0,
      lookback_blocks: RECEIPT_DEFAULT_LOOKBACK_BLOCKS,
    });
    expect(p.source.rpc).toBe("mainnet.base.org");
    expect(body.receipt).toMatchObject({
      typ: RECEIPT_TYP,
      alg: "EdDSA",
      kid: signing.kid,
      jwks_url: JWKS,
    });
    const v = await verifyJws(body.receipt.jws, signing.publicKey);
    expect(v.ok).toBe(true);
    expect(v.header).toEqual({
      alg: "EdDSA",
      kid: signing.kid,
      typ: RECEIPT_TYP,
    });
    expect(v.payload).toEqual(p);
    const { receipt_id, ...rest } = p;
    expect(receipt_id).toBe(
      createHash("sha256").update(stableStringify(rest)).digest("hex")
    );
    expect(body.settlement).toMatchObject({
      payer: BUYER,
      amountAtomic: "10000",
      trustless: true,
    });
    expect(res.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    // Public RPC only, default lookback = 20 chunks of 50,000 blocks.
    expect(chain.calls.filter(c => c.method === "eth_getLogs")).toHaveLength(
      Math.ceil(
        (RECEIPT_DEFAULT_LOOKBACK_BLOCKS + 1) / RECEIPT_LOGS_CHUNK_BLOCKS
      )
    );
    expect(String((chain.spy.mock.calls[0] as unknown[])[0])).toBe(
      "https://mainnet.base.org/"
    );
  });

  it("not found: no receipt on Base", async () => {
    const { res } = await paidCall({ receipt: "none" });
    expect(res.status).toBe(200);
    const p = ((await res.json()) as any).receipt.payload;
    expect(p.verdict).toBe("not found");
    expect(p.payer).toBeNull();
    expect(p.block).toBeNull();
  });

  it("mismatch: the tx pays a different address; no third-party details are returned", async () => {
    const { res } = await paidCall({ to: OTHER });
    const p = ((await res.json()) as any).receipt.payload;
    expect(p.verdict).toBe("mismatch");
    expect(p.payer).toBeNull();
    expect(p.amount_atomic).toBeNull();
    expect(p.settlement).toBeNull();
    expect(JSON.stringify(p)).not.toContain(OTHER.slice(2));
  });

  it("mismatch: reverted tx", async () => {
    const { res } = await paidCall({ receipt: "reverted" });
    expect(((await res.json()) as any).receipt.payload.verdict).toBe(
      "mismatch"
    );
  });

  it("observed onchain pattern: payTo sent USDC to the payer within the lookback", async () => {
    const { res } = await paidCall({ fundingLogs: 2 });
    const p = ((await res.json()) as any).receipt.payload;
    expect(p.verdict).toBe("observed onchain pattern");
    expect(p.observed_pattern).toEqual([
      "payto_sent_usdc_to_payer_within_lookback",
    ]);
    expect(
      p.checks.find((c: any) => c.id === "payto_funded_payer_lookback")
    ).toMatchObject({
      result: "fail",
      transfers_found: 2,
    });
  });

  it("observed onchain pattern: plain transfer, not an EIP-3009 authorization", async () => {
    const { res } = await paidCall({
      authorization: false,
      selector: "0xa9059cbb",
    });
    const p = ((await res.json()) as any).receipt.payload;
    expect(p.verdict).toBe("observed onchain pattern");
    expect(p.observed_pattern).toEqual([
      "payment_not_an_eip3009_authorization",
    ]);
  });

  it("verdict labels are exactly the four approved labels", () => {
    expect([...RECEIPT_VERDICTS]).toEqual([
      "settled",
      "not found",
      "mismatch",
      "observed onchain pattern",
    ]);
  });
});

describe("money path safety", () => {
  it("chain read failure: 503 before settlement, replay marker released", async () => {
    const { res, settle, store } = await paidCall({
      failMethod: "eth_getLogs",
    });
    expect(res.status).toBe(503);
    expect((await res.json()) as any).toMatchObject({
      error: "chain_read_unavailable",
      settled: false,
    });
    expect(settle).not.toHaveBeenCalled();
    expect(store.m.size).toBe(0);
  });

  it("settlement failure: 402, no receipt, replay marker released", async () => {
    const { env } = await configuredEnv();
    const me = owner();
    const store = kvStub();
    const res = (await tryHandleX402Receipt(
      post(signedBody(me.sk, me.address), { "X-PAYMENT": paymentHeader() }),
      env,
      {
        fetchImpl: chainFetch(me.address).impl,
        now: NOW,
        replayStore: store,
        settle: async () => ({
          settled: false,
          trustless: true,
          reason: "insufficient_funds",
        }),
      }
    ))!;
    expect(res.status).toBe(402);
    const body = (await res.json()) as any;
    expect(body.receipt).toBeUndefined();
    expect(body.settled).toBe(false);
    expect(store.m.size).toBe(0);
  });

  it("dev-mode (non-trustless) settlement is not treated as paid outside test/dev", async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const { env } = await configuredEnv();
      const me = owner();
      const res = (await tryHandleX402Receipt(
        post(signedBody(me.sk, me.address), { "X-PAYMENT": paymentHeader() }),
        env,
        {
          fetchImpl: chainFetch(me.address).impl,
          now: NOW,
          replayStore: kvStub(),
          settle: async () => ({
            settled: true,
            trustless: false,
            reason: "dev_mode_no_facilitator",
          }),
        }
      ))!;
      expect(res.status).toBe(402);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it("underpaid proof (5000 atomic) is refused before any read or settle", async () => {
    const { env } = await configuredEnv();
    const me = owner();
    const chain = chainFetch(me.address);
    const settle = okSettle();
    const header = Buffer.from(
      JSON.stringify({
        payer: BUYER,
        amount: "5000",
        network: "eip155:8453",
        validBefore: String(Math.floor(NOW.getTime() / 1000) + 300),
      })
    ).toString("base64");
    const res = (await tryHandleX402Receipt(
      post(signedBody(me.sk, me.address), { "X-PAYMENT": header }),
      env,
      {
        fetchImpl: chain.impl,
        now: NOW,
        settle,
        replayStore: kvStub(),
      }
    ))!;
    expect(res.status).toBe(402);
    expect(chain.spy).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  it("a payment proof can buy one receipt only (replay -> 409)", async () => {
    const { env } = await configuredEnv();
    const me = owner();
    const store = kvStub();
    const header = paymentHeader();
    const opts = {
      fetchImpl: chainFetch(me.address).impl,
      now: NOW,
      settle: okSettle(),
      replayStore: store,
    };
    const first = (await tryHandleX402Receipt(
      post(signedBody(me.sk, me.address), { "X-PAYMENT": header }),
      env,
      opts
    ))!;
    expect(first.status).toBe(200);
    const second = (await tryHandleX402Receipt(
      post(signedBody(me.sk, me.address), { "X-PAYMENT": header }),
      env,
      opts
    ))!;
    expect(second.status).toBe(409);
  });

  it("no replay store bound: 503 before settlement", async () => {
    const { env } = await configuredEnv();
    const me = owner();
    const settle = okSettle();
    const res = (await tryHandleX402Receipt(
      post(signedBody(me.sk, me.address), { "X-PAYMENT": paymentHeader() }),
      env,
      {
        fetchImpl: chainFetch(me.address).impl,
        now: NOW,
        settle,
        replayStore: null,
      }
    ))!;
    expect(res.status).toBe(503);
    expect(settle).not.toHaveBeenCalled();
  });

  it("lookback is clamped so one request stays under 50 subrequests", () => {
    expect(receiptLookbackBlocks(undefined)).toBe(1_000_000);
    expect(receiptLookbackBlocks("99999999")).toBe(RECEIPT_MAX_LOOKBACK_BLOCKS);
    expect(receiptLookbackBlocks("-1")).toBe(1_000_000);
    expect(receiptLookbackBlocks("0")).toBe(0);
    expect(
      Math.ceil((RECEIPT_MAX_LOOKBACK_BLOCKS + 1) / RECEIPT_LOGS_CHUNK_BLOCKS) +
        6
    ).toBeLessThan(50);
    expect(receiptRpcUrl(undefined)).toBe("https://mainnet.base.org/");
    expect(receiptRpcUrl("http://insecure.example")).toBeNull();
  });
});

describe("CD-35 receipt RPC default", () => {
  it("defaults the receipt RPC to https://mainnet.base.org, not publicnode", () => {
    expect(RECEIPT_DEFAULT_RPC_URL).toBe("https://mainnet.base.org");
    expect(receiptRpcUrl(undefined)).toBe("https://mainnet.base.org/");
    expect(receiptRpcUrl("")).toBe("https://mainnet.base.org/");
    expect(RECEIPT_DEFAULT_RPC_URL).not.toContain("publicnode");
  });

  it("wrangler.toml pins RECEIPT_RPC_URL to https://mainnet.base.org and keeps signing flags false", () => {
    // join(import.meta.dirname, ...) works under both worker vitest and root jsdom vitest.
    const toml = readFileSync(
      join(import.meta.dirname, "..", "wrangler.toml"),
      "utf8"
    );
    expect(toml).toMatch(/^RECEIPT_RPC_URL = "https:\/\/mainnet\.base\.org"$/m);
    expect(toml).toMatch(
      /^RECEIPT_LOGS_RPC_URL = "https:\/\/base-rpc\.publicnode\.com"$/m
    );
    expect(toml).toMatch(/^FEATURE_ENABLED = "false"$/m);
    expect(toml).toMatch(/^READINESS_SIGNING_ENABLED = "false"$/m);
  });
});

const PRIMARY_RPC = "https://mainnet.base.org/";
const LOGS_RPC = "https://base-rpc.publicnode.com/";

function rpcCallsByUrl(chain: ReturnType<typeof chainFetch>) {
  return (chain.spy.mock.calls as unknown[][]).map((c, i) => ({
    url: String(c[0]),
    method: chain.calls[i].method,
  }));
}

describe("CD-35 split RPC: eth_getLogs lookback on RECEIPT_LOGS_RPC_URL", () => {
  it("unknown tx hits only the primary RECEIPT_RPC_URL, never the logs RPC", async () => {
    const { res, chain } = await paidCall({ receipt: "none" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).receipt.payload.verdict).toBe(
      "not found"
    );
    const seen = rpcCallsByUrl(chain);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(c => c.url === PRIMARY_RPC)).toBe(true);
    expect(seen.some(c => c.url === LOGS_RPC)).toBe(false);
    expect(seen.some(c => c.method === "eth_getLogs")).toBe(false);
  });

  it("found tx sends eth_getLogs to RECEIPT_LOGS_RPC_URL and every other read to RECEIPT_RPC_URL", async () => {
    const { res, chain } = await paidCall();
    expect(res.status).toBe(200);
    const seen = rpcCallsByUrl(chain);
    const logs = seen.filter(c => c.method === "eth_getLogs");
    expect(logs).toHaveLength(
      Math.ceil(
        (RECEIPT_DEFAULT_LOOKBACK_BLOCKS + 1) / RECEIPT_LOGS_CHUNK_BLOCKS
      )
    );
    expect(logs.every(c => c.url === LOGS_RPC)).toBe(true);
    const others = seen.filter(c => c.method !== "eth_getLogs");
    expect(others.length).toBeGreaterThan(0);
    expect(others.every(c => c.url === PRIMARY_RPC)).toBe(true);
    for (const m of [
      "eth_getTransactionReceipt",
      "eth_getTransactionByHash",
      "eth_getBlockByNumber",
      "eth_blockNumber",
      "eth_chainId",
    ]) {
      expect(others.some(c => c.method === m)).toBe(true);
    }
    expect(((await res.json()) as any).receipt.payload.source.rpc).toBe(
      "mainnet.base.org"
    );
  });

  it("logs-RPC HTTP 429 still fails closed: 503 chain_read_unavailable, replay marker released", async () => {
    const { env } = await configuredEnv();
    const me = owner();
    const chain = chainFetch(me.address);
    const limited = vi.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        const req = JSON.parse(String(init?.body)) as { method: string };
        if (String(url) === LOGS_RPC && req.method === "eth_getLogs")
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              error: { code: -32011, message: "request limit reached" },
            }),
            { status: 429 }
          );
        return (chain.impl as unknown as typeof fetch)(url, init);
      }
    );
    const settle = okSettle();
    const store = kvStub();
    const res = (await tryHandleX402Receipt(
      post(signedBody(me.sk, me.address), { "X-PAYMENT": paymentHeader() }),
      env,
      {
        fetchImpl: limited as unknown as typeof fetch,
        now: NOW,
        settle,
        replayStore: store,
      }
    ))!;
    expect(res.status).toBe(503);
    expect((await res.json()) as any).toMatchObject({
      error: "chain_read_unavailable",
      settled: false,
    });
    expect(
      limited.mock.calls.some(
        c =>
          String(c[0]) === LOGS_RPC &&
          (JSON.parse(String((c[1] as RequestInit).body)) as { method: string })
            .method === "eth_getLogs"
      )
    ).toBe(true);
    expect(settle).not.toHaveBeenCalled();
    expect(store.m.size).toBe(0);
  });

  it("non-https RECEIPT_LOGS_RPC_URL is rejected like RECEIPT_RPC_URL: 503, no chain read", async () => {
    expect(RECEIPT_DEFAULT_LOGS_RPC_URL).toBe(
      "https://base-rpc.publicnode.com"
    );
    expect(receiptLogsRpcUrl(undefined)).toBe(LOGS_RPC);
    expect(receiptLogsRpcUrl("")).toBe(LOGS_RPC);
    expect(receiptLogsRpcUrl("https://logs.example/rpc")).toBe(
      "https://logs.example/rpc"
    );
    expect(receiptLogsRpcUrl("http://insecure.example")).toBeNull();
    expect(receiptLogsRpcUrl("not a url")).toBeNull();

    const { env } = await configuredEnv({
      RECEIPT_LOGS_RPC_URL: "http://insecure.example",
    });
    const me = owner();
    const chain = chainFetch(me.address);
    const settle = okSettle();
    const res = (await tryHandleX402Receipt(
      post(signedBody(me.sk, me.address), { "X-PAYMENT": paymentHeader() }),
      env,
      { fetchImpl: chain.impl, now: NOW, settle, replayStore: kvStub() }
    ))!;
    expect(res.status).toBe(503);
    expect((await res.json()) as any).toMatchObject({
      error: "chain_read_unavailable",
      settled: false,
    });
    expect(chain.spy).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  it("wrangler.toml pins RECEIPT_RPC_URL to mainnet.base.org and RECEIPT_LOGS_RPC_URL to publicnode", () => {
    const toml = readFileSync(
      join(import.meta.dirname, "..", "wrangler.toml"),
      "utf8"
    );
    expect(toml).toMatch(/^RECEIPT_RPC_URL = "https:\/\/mainnet\.base\.org"$/m);
    expect(toml).toMatch(
      /^RECEIPT_LOGS_RPC_URL = "https:\/\/base-rpc\.publicnode\.com"$/m
    );
  });
});

// ---------------------------------------------------------------------------
// CD-35 follow-up: ordered RECEIPT_RPC_FALLBACK_URLS + sanitized chain-read log
// ---------------------------------------------------------------------------

const FB1 = "https://base.gateway.tenderly.co/";
const FB2 = "https://base.api.pocket.network/";
const FALLBACKS =
  "https://base.gateway.tenderly.co,https://base.api.pocket.network";

type RouteBehavior =
  "ok" | "network" | number | { rpcError: { code: number; message: string } };

/** One fake fetch that routes by URL; "ok" delegates to chainFetch. */
function routedFetch(
  payTo: string,
  routes: Record<string, RouteBehavior>,
  chainOpts: ChainOpts = {},
  failOnlyMethod?: string
) {
  const chain = chainFetch(payTo, chainOpts);
  const seen: Array<{ url: string; method: string }> = [];
  const impl = vi.fn(
    async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const method = (JSON.parse(String(init?.body)) as { method: string })
        .method;
      seen.push({ url: u, method });
      const b = routes[u] ?? "ok";
      const applies = failOnlyMethod === undefined || failOnlyMethod === method;
      if (b === "ok" || !applies)
        return (chain.impl as unknown as typeof fetch)(url, init);
      if (b === "network") throw new TypeError("fetch failed");
      if (typeof b === "number")
        return new Response("blocked", {
          status: b,
          headers: { "x-secret-header": "should-never-be-logged" },
        });
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, error: b.rpcError }),
        {
          status: 200,
        }
      );
    }
  );
  const urls = (u: string) => seen.filter(c => c.url === u);
  return { impl: impl as unknown as typeof fetch, spy: impl, seen, urls };
}

async function fallbackCall(
  routes: Record<string, RouteBehavior>,
  o: {
    chain?: ChainOpts;
    env?: Partial<ReceiptEnv>;
    failOnlyMethod?: string;
  } = {}
) {
  const { env } = await configuredEnv({
    RECEIPT_RPC_FALLBACK_URLS: FALLBACKS,
    ...(o.env ?? {}),
  });
  const me = owner();
  const net = routedFetch(me.address, routes, o.chain ?? {}, o.failOnlyMethod);
  const settle = okSettle();
  const store = kvStub();
  const res = (await tryHandleX402Receipt(
    post(signedBody(me.sk, me.address), { "X-PAYMENT": paymentHeader() }),
    env,
    { fetchImpl: net.impl, now: NOW, settle, replayStore: store }
  ))!;
  return { res, net, settle, store };
}

function firstBatch(calls: Array<{ method: string }>) {
  return ["eth_getTransactionReceipt", "eth_blockNumber", "eth_chainId"].every(
    m => calls.some(c => c.method === m)
  );
}

function warnSpy() {
  return vi.spyOn(console, "warn").mockImplementation(() => undefined);
}

describe("CD-35 follow-up: ordered RECEIPT_RPC_FALLBACK_URLS", () => {
  it("1. unknown tx, primary HTTP 403: fallback 1 answers 'not found'; fallback 2 never called", async () => {
    const warn = warnSpy();
    try {
      const { res, net } = await fallbackCall(
        { [PRIMARY_RPC]: 403 },
        {
          chain: { receipt: "none" },
          failOnlyMethod: "eth_getTransactionReceipt",
        }
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.receipt.payload.verdict).toBe("not found");
      expect(body.receipt.payload.source.rpc).toBe("base.gateway.tenderly.co");
      expect(firstBatch(net.urls(PRIMARY_RPC))).toBe(true);
      expect(firstBatch(net.urls(FB1))).toBe(true);
      expect(net.urls(FB2)).toHaveLength(0);
      const stages = warn.mock.calls.map(
        c => (JSON.parse(String(c[0])) as { stage: string }).stage
      );
      expect(stages).toEqual(["primary_failed"]);
    } finally {
      warn.mockRestore();
    }
  });

  it("2. primary network error, fallback 1 HTTP 429: fallback 2 serves the read", async () => {
    const warn = warnSpy();
    try {
      const { res, net } = await fallbackCall(
        { [PRIMARY_RPC]: "network", [FB1]: 429 },
        { chain: { receipt: "none" } }
      );
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).receipt.payload.source.rpc).toBe(
        "base.api.pocket.network"
      );
      expect(firstBatch(net.urls(FB2))).toBe(true);
      const stages = warn.mock.calls.map(
        c => (JSON.parse(String(c[0])) as { stage: string }).stage
      );
      expect(stages).toEqual(["primary_failed", "fallback_failed"]);
    } finally {
      warn.mockRestore();
    }
  });

  it("3. found settled tx, primary fails: every non-logs read on fallback 1, eth_getLogs only on the logs RPC", async () => {
    const warn = warnSpy();
    try {
      const { res, net } = await fallbackCall({ [PRIMARY_RPC]: 503 });
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).receipt.payload.source.rpc).toBe(
        "base.gateway.tenderly.co"
      );
      const onFb1 = net.urls(FB1).map(c => c.method);
      for (const m of [
        "eth_getTransactionReceipt",
        "eth_getTransactionByHash",
        "eth_getBlockByNumber",
        "eth_blockNumber",
        "eth_chainId",
      ])
        expect(onFb1).toContain(m);
      expect(onFb1).not.toContain("eth_getLogs");
      const logs = net.seen.filter(c => c.method === "eth_getLogs");
      expect(logs.length).toBeGreaterThan(0);
      expect(logs.every(c => c.url === LOGS_RPC)).toBe(true);
      // Primary only saw the first batch (second batch never ran there).
      expect(net.urls(PRIMARY_RPC).map(c => c.method)).not.toContain(
        "eth_getTransactionByHash"
      );
      expect(net.urls(FB2)).toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
  });

  it("4. primary 'not found' (null receipt) is a valid answer: fallback never called, no warning", async () => {
    const warn = warnSpy();
    try {
      const { res, net } = await fallbackCall(
        {},
        { chain: { receipt: "none" } }
      );
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).receipt.payload.verdict).toBe(
        "not found"
      );
      expect(net.urls(FB1)).toHaveLength(0);
      expect(net.urls(FB2)).toHaveLength(0);
      expect(net.seen.every(c => c.url === PRIMARY_RPC)).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("5. all RPCs fail: 503 chain_read_unavailable, not settled, replay marker released, all_failed warning", async () => {
    const warn = warnSpy();
    try {
      const { res, net, settle, store } = await fallbackCall({
        [PRIMARY_RPC]: 403,
        [FB1]: "network",
        [FB2]: 502,
      });
      expect(res.status).toBe(503);
      expect((await res.json()) as any).toEqual({
        error: "chain_read_unavailable",
        settled: false,
      });
      expect(settle).not.toHaveBeenCalled();
      expect(store.m.size).toBe(0);
      expect(net.urls(PRIMARY_RPC).length).toBeGreaterThan(0);
      expect(net.urls(FB1).length).toBeGreaterThan(0);
      expect(net.urls(FB2).length).toBeGreaterThan(0);
      const logged = warn.mock.calls.map(
        c => JSON.parse(String(c[0])) as Record<string, unknown>
      );
      expect(logged.map(l => l.stage)).toEqual([
        "primary_failed",
        "fallback_failed",
        "all_failed",
      ]);
      const last = logged[2];
      expect(last).toMatchObject({
        event: "x402_receipt_chain_read_error",
        rpcHost: "base.api.pocket.network",
        httpStatus: 502,
        errorName: "ChainReadError",
        reason: "http_error",
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("5b. all fail and no fallback configured: unchanged single-RPC 503 with one all_failed warning", async () => {
    const warn = warnSpy();
    try {
      const { res, net, store } = await fallbackCall(
        { [PRIMARY_RPC]: 502 },
        { env: { RECEIPT_RPC_FALLBACK_URLS: undefined } }
      );
      expect(res.status).toBe(503);
      expect(store.m.size).toBe(0);
      expect(net.seen.every(c => c.url === PRIMARY_RPC)).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(
        (JSON.parse(String(warn.mock.calls[0][0])) as { stage: string }).stage
      ).toBe("all_failed");
    } finally {
      warn.mockRestore();
    }
  });

  it("5c. a wrong-chain primary (not_base) falls back; not_base is logged with host only", async () => {
    const warn = warnSpy();
    try {
      const me = owner();
      const { env } = await configuredEnv({
        RECEIPT_RPC_FALLBACK_URLS: FALLBACKS,
      });
      const wrong = chainFetch(me.address, { receipt: "none", chainId: "0x1" });
      const good = chainFetch(me.address, { receipt: "none" });
      const impl = vi.fn(
        async (url: string | URL | Request, init?: RequestInit) =>
          String(url) === PRIMARY_RPC
            ? (wrong.impl as unknown as typeof fetch)(url, init)
            : (good.impl as unknown as typeof fetch)(url, init)
      );
      const res = (await tryHandleX402Receipt(
        post(signedBody(me.sk, me.address), { "X-PAYMENT": paymentHeader() }),
        env,
        {
          fetchImpl: impl as unknown as typeof fetch,
          now: NOW,
          settle: okSettle(),
          replayStore: kvStub(),
        }
      ))!;
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).receipt.payload.source.rpc).toBe(
        "base.gateway.tenderly.co"
      );
      expect(JSON.parse(String(warn.mock.calls[0][0]))).toMatchObject({
        stage: "primary_failed",
        rpcHost: "mainnet.base.org",
        method: "eth_chainId",
        reason: "not_base",
        httpStatus: null,
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("6. log sanitation: exact key set, no hex hashes/addresses, headers, payment header or full URL", async () => {
    const warn = warnSpy();
    try {
      const hash64 = "0x" + "ab".repeat(32);
      const addr40 = "0x" + "cd".repeat(20);
      const header = paymentHeader();
      const me = owner();
      const { env } = await configuredEnv({
        RECEIPT_RPC_FALLBACK_URLS: FALLBACKS,
      });
      const chain = chainFetch(me.address, { receipt: "none" });
      const impl = vi.fn(
        async (url: string | URL | Request, init?: RequestInit) => {
          if (String(url) === PRIMARY_RPC)
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                error: {
                  code: -32000,
                  message: "tx " + hash64 + " from " + addr40,
                },
              }),
              { status: 200, headers: { "x-secret-header": "s3cret" } }
            );
          return (chain.impl as unknown as typeof fetch)(url, init);
        }
      );
      const res = (await tryHandleX402Receipt(
        post(signedBody(me.sk, me.address), { "X-PAYMENT": header }),
        env,
        {
          fetchImpl: impl as unknown as typeof fetch,
          now: NOW,
          settle: okSettle(),
          replayStore: kvStub(),
        }
      ))!;
      expect(res.status).toBe(200);
      expect(warn).toHaveBeenCalled();
      const allowed = [
        "errorName",
        "event",
        "httpStatus",
        "message",
        "method",
        "reason",
        "rpcErrorCode",
        "rpcHost",
        "stage",
      ];
      for (const call of warn.mock.calls) {
        expect(call).toHaveLength(1);
        const line = String(call[0]);
        const parsedLine = JSON.parse(line) as Record<string, unknown>;
        expect(Object.keys(parsedLine).sort()).toEqual(allowed);
        expect(parsedLine).toMatchObject({
          event: "x402_receipt_chain_read_error",
          rpcHost: "mainnet.base.org",
          reason: "rpc_error",
          rpcErrorCode: -32000,
          httpStatus: 200,
        });
        expect(line).not.toMatch(/0x[0-9a-fA-F]{40,}/);
        expect(line).not.toContain(hash64);
        expect(line).not.toContain(addr40);
        expect(line).not.toContain(header);
        expect(line).not.toContain(TX);
        expect(line).not.toContain(me.address);
        expect(line).not.toContain(me.address.toLowerCase());
        expect(line).not.toMatch(/x-secret-header|s3cret|https?:\/\//i);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it("6b. logChainReadError masks long hex and URLs, truncates to 120 chars, nulls fields for a non-ChainReadError", () => {
    const warn = warnSpy();
    try {
      logChainReadError(
        new Error(
          "boom 0x" +
            "ef".repeat(32) +
            " https://rpc.example/v1/KEY123 " +
            "x".repeat(300)
        ),
        "all_failed"
      );
      const line = String(warn.mock.calls[0][0]);
      const j = JSON.parse(line) as Record<string, unknown>;
      expect((j.message as string).length).toBeLessThanOrEqual(120);
      expect(j.message).toContain("boom 0x…");
      expect(line).not.toMatch(/0x[0-9a-fA-F]{40,}/);
      expect(line).not.toContain("KEY123");
      expect(j).toMatchObject({
        event: "x402_receipt_chain_read_error",
        stage: "all_failed",
        errorName: "Error",
        rpcHost: null,
        method: null,
        httpStatus: null,
        rpcErrorCode: null,
        reason: null,
      });
      const ce = new ChainReadError("eth_chainId: not_base", {
        method: "eth_chainId",
        rpcHost: "mainnet.base.org",
        reason: "not_base",
      });
      expect(ce.name).toBe("ChainReadError");
      expect(ce.info.reason).toBe("not_base");
    } finally {
      warn.mockRestore();
    }
  });

  it("7. an invalid fallback entry is rejected with 503 before any chain read or replay claim", async () => {
    for (const bad of [
      "http://insecure.example",
      "https://ok.example,not a url",
    ]) {
      const { env } = await configuredEnv({ RECEIPT_RPC_FALLBACK_URLS: bad });
      const me = owner();
      const chain = chainFetch(me.address);
      const settle = okSettle();
      const store = kvStub();
      const put = vi.spyOn(store, "put");
      const res = (await tryHandleX402Receipt(
        post(signedBody(me.sk, me.address), { "X-PAYMENT": paymentHeader() }),
        env,
        { fetchImpl: chain.impl, now: NOW, settle, replayStore: store }
      ))!;
      expect(res.status).toBe(503);
      expect((await res.json()) as any).toEqual({
        error: "chain_read_unavailable",
        settled: false,
      });
      expect(chain.spy).not.toHaveBeenCalled();
      expect(put).not.toHaveBeenCalled();
      expect(store.m.size).toBe(0);
      expect(settle).not.toHaveBeenCalled();
    }
  });

  it("8. receiptRpcFallbackUrls: unset/blank -> [], dedupes, drops the primary, caps at 2, rejects non-https", () => {
    expect(receiptRpcFallbackUrls(undefined)).toEqual([]);
    expect(receiptRpcFallbackUrls("")).toEqual([]);
    expect(receiptRpcFallbackUrls("  ,  ")).toEqual([]);
    expect(receiptRpcFallbackUrls(FALLBACKS)).toEqual([FB1, FB2]);
    expect(
      receiptRpcFallbackUrls(
        "https://mainnet.base.org, https://a.example, https://a.example/ ,https://b.example,https://c.example",
        "https://mainnet.base.org/"
      )
    ).toEqual(["https://a.example/", "https://b.example/"]);
    expect(receiptRpcFallbackUrls("http://x.example")).toBeNull();
    expect(receiptRpcFallbackUrls("https://a.example,nope")).toBeNull();
  });

  it("8b. unset RECEIPT_RPC_FALLBACK_URLS: a primary failure behaves exactly like before (503, one RPC only)", async () => {
    const warn = warnSpy();
    try {
      const { res, net, settle } = await fallbackCall(
        { [PRIMARY_RPC]: 403 },
        { env: { RECEIPT_RPC_FALLBACK_URLS: "" } }
      );
      expect(res.status).toBe(503);
      expect(settle).not.toHaveBeenCalled();
      expect(net.seen.every(c => c.url === PRIMARY_RPC)).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it("9. wrangler.toml pins the two fallbacks and keeps the primary and logs RPC pins", () => {
    const toml = readFileSync(
      join(import.meta.dirname, "..", "wrangler.toml"),
      "utf8"
    );
    expect(toml).toMatch(
      /^RECEIPT_RPC_FALLBACK_URLS = "https:\/\/base\.gateway\.tenderly\.co,https:\/\/base\.api\.pocket\.network"$/m
    );
    expect(toml).toMatch(/^RECEIPT_RPC_URL = "https:\/\/mainnet\.base\.org"$/m);
    expect(toml).toMatch(
      /^RECEIPT_LOGS_RPC_URL = "https:\/\/base-rpc\.publicnode\.com"$/m
    );
    expect(toml).toMatch(/^FEATURE_ENABLED = "false"$/m);
    expect(toml).toMatch(/^READINESS_SIGNING_ENABLED = "false"$/m);
  });
});

describe("OpenAPI", () => {
  it("GET /openapi.json documents POST /api/x402/receipt with x-payment-info and full schemas", async () => {
    const res = (await tryHandleX402(
      new Request("https://authichain.com/openapi.json"),
      {
        X402_PAID_VERIFY_PATH: "seal_lookup",
      }
    ))!;
    expect(res.status).toBe(200);
    const spec = (await res.json()) as any;
    expect(spec.openapi).toBe("3.1.0");
    // Existing paths are untouched.
    expect(spec.paths["/api/x402"]).toBeTruthy();
    expect(spec.paths["/api/v1/agent-verify"]).toBeTruthy();
    const item = spec.paths[RECEIPT_PATH];
    expect(item.post["x-payment-info"]).toMatchObject({
      protocols: [{ x402: {} }],
      price: { mode: "fixed", currency: "USD", amount: "0.01" },
      amountAtomic: "10000",
      network: "eip155:8453",
    });
    expect(item.post.operationId).toBe("x402Receipt");
    expect(item.post.requestBody.content["application/json"].schema).toEqual(
      receiptInputSchema()
    );
    const ok = item.post.responses["200"].content["application/json"].schema;
    expect(ok).toEqual(receiptOutputSchema());
    expect(
      ok.properties.receipt.properties.payload.properties.verdict.enum
    ).toEqual([...RECEIPT_VERDICTS]);
    for (const code of ["400", "402", "403", "409", "503"]) {
      expect(item.post.responses[code]).toBeTruthy();
    }
    expect(item.get.responses["402"]).toBeTruthy();
    // Operation ids are unique across the document.
    const ids: string[] = [];
    for (const p of Object.values(spec.paths) as any[]) {
      for (const op of Object.values(p) as any[])
        if (op.operationId) ids.push(op.operationId);
    }
    expect(new Set(ids).size).toBe(ids.length);
    // Every $ref resolves inside this document (errors point at the shared
    // RFC 9457 Problem schema in components).
    const refs = JSON.stringify(item).match(/"\$ref":"[^"]+"/g) ?? [];
    for (const r of refs) {
      const pointer = r.slice(8, -1).replace(/^#\//, "").split("/");
      let node: any = spec;
      for (const seg of pointer) node = node?.[seg];
      expect(node, r).toBeTruthy();
    }
  });
});

describe("approved wording", () => {
  it("has 0 occurrences of the banned label in source, quote, OpenAPI and every verdict response", async () => {
    for (const f of [
      "./x402-receipt.ts",
      "./eip191.ts",
      "./x402-receipt.test.ts",
    ]) {
      const src = readFileSync(new URL(f, import.meta.url), "utf8");
      expect(BANNED.test(src)).toBe(false);
    }
    const { env } = await configuredEnv();
    const quote = await (await tryHandleX402Receipt(post({}), env))!.text();
    expect(BANNED.test(quote)).toBe(false);
    const spec = await (await tryHandleX402(
      new Request("https://authichain.com/openapi.json")
    ))!.text();
    expect(
      BANNED.test(JSON.stringify(JSON.parse(spec).paths[RECEIPT_PATH]))
    ).toBe(false);
    for (const o of [
      {},
      { receipt: "none" as const },
      { to: OTHER },
      { fundingLogs: 1 },
      { authorization: false },
    ]) {
      const { res } = await paidCall(o);
      expect(BANNED.test(await res.text())).toBe(false);
    }
    expect(receiptOutputExample()).toBeTruthy();
  });
});

describe("gate fixes (Research #2849)", () => {
  it("RPC on a non-Base chain: 503 before settlement, no receipt, marker released", async () => {
    const { res, settle, store } = await paidCall({ chainId: "0x1" });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("chain_read_unavailable");
    expect(settle).not.toHaveBeenCalled();
    expect(store.m.size).toBe(0);
  });
  it("streamed body over 8 KB without Content-Length is 413 before any read or settle", async () => {
    const { env } = await configuredEnv();
    const settle = okSettle();
    const chunk = new TextEncoder().encode("x".repeat(4096));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent++ < 64) c.enqueue(chunk);
        else c.close();
      },
    });
    const req = new Request(`https://authichain.com${RECEIPT_PATH}`, {
      method: "POST",
      headers: { "X-PAYMENT": paymentHeader() },
      body: stream,
      // @ts-expect-error undici needs duplex for streamed bodies
      duplex: "half",
    });
    const res = (await tryHandleX402Receipt(req, env, {
      now: NOW,
      settle,
      replayStore: kvStub(),
    }))!;
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(64);
    expect(settle).not.toHaveBeenCalled();
  });
});

import {
  createPrivateKey,
  createPublicKey,
  verify as nodeVerify,
} from "node:crypto";

// ---------------------------------------------------- Lane C: CDP Bazaar

const CDP_SETTLE_URL = "https://api.cdp.coinbase.com/platform/v2/x402/settle";
const RESOURCE = "https://authichain.com/api/x402/receipt";
const RESEARCH_DESCRIPTION =
  "Ed25519-signed JWS receipt for one Base USDC payment to your own x402 payTo ($0.01 / 10000 atomic per call, no subscription). Requires EIP-191 personal_sign proof of payTo control; reads public Base chain data before charging. Returns a JWS verifiable at https://authichain.com/.well-known/jwks.json with up to 7 checks, 4 verdicts (settled, not found, mismatch, observed onchain pattern), and does_not_prove limits: states chain facts only, not buyer independence, service delivery, or identity.";
const RESEARCH_TAGS = ["receipt", "x402", "verification", "base", "usdc"];
const SETTLE_TX = "0x" + "ef".repeat(32);

async function cdpEd25519() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(
    (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer
  );
  const seed = pkcs8.subarray(pkcs8.byteLength - 32);
  return {
    secret: Buffer.from(seed).toString("base64"),
    publicKey: pair.publicKey,
  };
}

async function cdpEc(format: "pkcs8" | "sec1") {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey(
    "jwk",
    pair.privateKey
  )) as JsonWebKey;
  const key = createPrivateKey({ key: jwk as any, format: "jwk" });
  const pem =
    format === "pkcs8"
      ? (key.export({ type: "pkcs8", format: "pem" }) as string)
      : (key.export({ type: "sec1", format: "pem" }) as string);
  return {
    secret: pem,
    publicKey: pair.publicKey,
    nodePublic: createPublicKey(key),
  };
}

type CdpCall = { url: string; init: RequestInit };

function cdpFetchStub(
  reply: () => Response = () =>
    new Response(
      JSON.stringify({
        success: true,
        transaction: SETTLE_TX,
        network: "eip155:8453",
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    )
) {
  const calls: CdpCall[] = [];
  const impl = vi.fn(
    async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return reply();
    }
  );
  return { impl: impl as unknown as typeof fetch, calls, spy: impl };
}

async function cdpPaidCall(o: {
  creds?: Record<string, string>;
  payment?: Record<string, unknown>;
  reply?: () => Response;
  chain?: ChainOpts;
}) {
  const { env } = await configuredEnv(o.creds ?? {});
  const me = owner();
  const chain = chainFetch(me.address, o.chain ?? {});
  const cdp = cdpFetchStub(o.reply);
  const store = kvStub();
  const res = (await tryHandleX402Receipt(
    post(signedBody(me.sk, me.address), {
      "PAYMENT-SIGNATURE": paymentHeader(o.payment ?? {}),
    }),
    env,
    {
      fetchImpl: chain.impl,
      cdpFetch: cdp.impl,
      now: NOW,
      replayStore: store,
    }
  ))!;
  return { res, chain, cdp, env, store };
}

function decodeJwt(auth: string) {
  const token = auth.replace(/^Bearer /, "");
  const [h, p, s] = token.split(".");
  return {
    signingInput: Buffer.from(h + "." + p),
    header: JSON.parse(Buffer.from(b64urlDecode(h)).toString("utf8")),
    claims: JSON.parse(Buffer.from(b64urlDecode(p)).toString("utf8")),
    sig: Buffer.from(b64urlDecode(s)),
  };
}

describe("Lane C: Receipt 402 discovery metadata (Research-passed 7688ffab)", () => {
  it("uses the Research-passed description, serviceName and tags, and keeps schema.properties", async () => {
    const { env } = await configuredEnv();
    const res = (await tryHandleX402Receipt(post({}), env))!;
    expect(res.status).toBe(402);
    const body = (await res.json()) as any;
    expect(RECEIPT_DESCRIPTION).toBe(RESEARCH_DESCRIPTION);
    // F1054-1: CDP caps resource.description at 500 chars.
    expect(RECEIPT_DESCRIPTION.length).toBe(496);
    expect(RECEIPT_DESCRIPTION.length).toBeLessThanOrEqual(500);
    expect(String(body.resource.description).length).toBeLessThanOrEqual(500);
    // F1054-3: CDP Bazaar keeps at most 5 tags.
    expect(body.resource.tags).toHaveLength(5);
    expect(body.resource.tags.length).toBeLessThanOrEqual(5);
    expect(body.resource.tags).not.toContain("payment-safety");
    expect(body.resource).toMatchObject({
      url: RESOURCE,
      description: RESEARCH_DESCRIPTION,
      mimeType: "application/json",
      serviceName: "AuthiChain x402 Receipt",
      tags: RESEARCH_TAGS,
    });
    expect(RECEIPT_SERVICE_NAME).toBe("AuthiChain x402 Receipt");
    const bazaar = body.extensions.bazaar;
    expect(bazaar.schema.properties.input.properties.body).toEqual(
      receiptInputSchema()
    );
    expect(bazaar.schema.properties.output.properties.example).toEqual(
      receiptOutputSchema()
    );
    expect(validate(bazaar.schema, bazaar.info)).toEqual([]);
    const header = res.headers.get("PAYMENT-REQUIRED")!;
    expect(header.length).toBeLessThan(8 * 1024);
    expect(JSON.parse(Buffer.from(header, "base64").toString("utf8"))).toEqual(
      compactPaymentRequiredForHeader(body)
    );
  });
});

describe("Lane C: Receipt settles through the Coinbase CDP facilitator", () => {
  it("posts a v2 settle to CDP with a JWT bound to POST /platform/v2/x402/settle (Ed25519 key)", async () => {
    const k = await cdpEd25519();
    const { res, cdp } = await cdpPaidCall({
      creds: {
        CDP_API_KEY_ID: "test-cdp-key-id",
        CDP_API_KEY_SECRET: k.secret,
      },
    });
    expect(res.status).toBe(200);
    expect(cdp.calls).toHaveLength(1);
    expect(cdp.calls[0].url).toBe(CDP_SETTLE_URL);
    expect(cdp.calls[0].init.method).toBe("POST");
    const headers = cdp.calls[0].init.headers as Record<string, string>;
    const jwt = decodeJwt(headers.Authorization);
    expect(jwt.header).toMatchObject({
      alg: "EdDSA",
      kid: "test-cdp-key-id",
      typ: "JWT",
    });
    expect(jwt.header.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(jwt.claims).toMatchObject({
      sub: "test-cdp-key-id",
      iss: "cdp",
      uris: ["POST api.cdp.coinbase.com/platform/v2/x402/settle"],
    });
    expect(jwt.claims.exp - jwt.claims.nbf).toBe(120);
    expect(
      await crypto.subtle.verify(
        { name: "Ed25519" },
        k.publicKey,
        jwt.sig,
        jwt.signingInput
      )
    ).toBe(true);
    const body = (await res.json()) as any;
    expect(body.settlement.txHash).toBe(SETTLE_TX);
  });

  for (const format of ["pkcs8", "sec1"] as const) {
    it(
      "signs the CDP JWT with an EC P-256 " + format + " PEM secret (ES256)",
      async () => {
        const k = await cdpEc(format);
        const { res, cdp } = await cdpPaidCall({
          creds: {
            CDP_API_KEY_ID: "ec-key-id",
            CDP_API_KEY_SECRET: k.secret.replace(/\n/g, "\\n"),
          },
        });
        expect(res.status).toBe(200);
        const headers = cdp.calls[0].init.headers as Record<string, string>;
        const jwt = decodeJwt(headers.Authorization);
        expect(jwt.header.alg).toBe("ES256");
        expect(jwt.sig.byteLength).toBe(64);
        expect(
          nodeVerify(
            "sha256",
            jwt.signingInput,
            { key: k.nodePublic, dsaEncoding: "ieee-p1363" },
            jwt.sig
          )
        ).toBe(true);
      }
    );
  }

  it("includes outputSchema (= bazaar.info) in paymentRequirements and v2 CAIP-2 requirements", async () => {
    const k = await cdpEd25519();
    const { cdp } = await cdpPaidCall({
      creds: { CDP_API_KEY_ID: "id", CDP_API_KEY_SECRET: k.secret },
    });
    const sent = JSON.parse(String(cdp.calls[0].init.body));
    expect(sent.x402Version).toBe(2);
    expect(sent.paymentRequirements).toMatchObject({
      scheme: "exact",
      network: "eip155:8453",
      amount: "10000",
      asset: BASE_USDC_ASSET,
      payTo: TREASURY,
      maxTimeoutSeconds: 60,
    });
    expect(sent.paymentRequirements.outputSchema).toEqual(
      sent.paymentPayload.extensions.bazaar.info
    );
    expect(sent.paymentRequirements.outputSchema.input).toMatchObject({
      type: "http",
      method: "POST",
    });
  });

  it("attaches server-side extensions.bazaar when the client omits it, with the Research-passed copy and schema.properties", async () => {
    const k = await cdpEd25519();
    const { cdp } = await cdpPaidCall({
      creds: { CDP_API_KEY_ID: "id", CDP_API_KEY_SECRET: k.secret },
    });
    const sent = JSON.parse(String(cdp.calls[0].init.body));
    const bazaar = sent.paymentPayload.extensions.bazaar;
    expect(bazaar).toBeTruthy();
    expect(bazaar.schema.properties.input.properties.body).toEqual(
      receiptInputSchema()
    );
    expect(bazaar.schema.properties.output.properties.example).toEqual(
      receiptOutputSchema()
    );
    expect(
      String(sent.paymentPayload.resource.description).length
    ).toBeLessThanOrEqual(500);
    expect(sent.paymentPayload.resource.tags).toHaveLength(5);
    expect(sent.paymentPayload.resource).toMatchObject({
      url: RESOURCE,
      description: RESEARCH_DESCRIPTION,
      serviceName: "AuthiChain x402 Receipt",
      tags: RESEARCH_TAGS,
    });
    expect(sent.paymentPayload.payload.authorization.from).toBe(BUYER);
  });

  it("never lets a client-supplied bazaar, resource or extension replace the server discovery metadata", async () => {
    const k = await cdpEd25519();
    const { cdp } = await cdpPaidCall({
      creds: { CDP_API_KEY_ID: "id", CDP_API_KEY_SECRET: k.secret },
      payment: {
        resource: { url: "https://evil.example/other", description: "spoof" },
        extensions: {
          bazaar: { info: { input: { type: "http", method: "GET" } } },
          other: { keep: true },
        },
      },
    });
    const sent = JSON.parse(String(cdp.calls[0].init.body));
    expect(sent.paymentPayload.resource.url).toBe(RESOURCE);
    expect(sent.paymentPayload.resource.description).toBe(RESEARCH_DESCRIPTION);
    expect(
      sent.paymentPayload.extensions.bazaar.schema.properties
    ).toBeTruthy();
    expect(sent.paymentPayload.extensions.bazaar.info.input.method).toBe(
      "POST"
    );
    expect(sent.paymentPayload.extensions.other).toEqual({ keep: true });
  });

  it("leaves the shared X402_FACILITATOR_URL and PayAI path untouched", async () => {
    const k = await cdpEd25519();
    const before = process.env.X402_FACILITATOR_URL;
    process.env.X402_FACILITATOR_URL = "https://facilitator.payai.network";
    const globalFetch = vi.spyOn(globalThis, "fetch");
    try {
      const { res, cdp, env } = await cdpPaidCall({
        creds: {
          CDP_API_KEY_ID: "id",
          CDP_API_KEY_SECRET: k.secret,
          X402_FACILITATOR_URL: "https://facilitator.payai.network",
        },
      });
      expect(res.status).toBe(200);
      expect(cdp.calls.map(c => c.url)).toEqual([CDP_SETTLE_URL]);
      expect(globalFetch).not.toHaveBeenCalled();
      expect(process.env.X402_FACILITATOR_URL).toBe(
        "https://facilitator.payai.network"
      );
      expect(env.X402_FACILITATOR_URL).toBe(
        "https://facilitator.payai.network"
      );
    } finally {
      globalFetch.mockRestore();
      if (before === undefined) delete process.env.X402_FACILITATOR_URL;
      else process.env.X402_FACILITATOR_URL = before;
    }
  });

  it("fails closed (503 receipt_cdp_not_configured) when CDP credentials are missing: no chain read, no settle, no PayAI fallback", async () => {
    for (const creds of [
      {},
      { CDP_API_KEY_ID: "id" },
      { CDP_API_KEY_SECRET: "c2VjcmV0" },
      {
        X402_FACILITATOR_URL: "https://facilitator.payai.network",
        PAYAI_API_KEY_ID: "payai-id",
      },
    ]) {
      const { res, chain, cdp } = await cdpPaidCall({ creds });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({
        error: "receipt_cdp_not_configured",
        settled: false,
      });
      expect(chain.spy).not.toHaveBeenCalled();
      expect(cdp.spy).not.toHaveBeenCalled();
    }
  });

  it("still serves the unpaid 402 quote when CDP credentials are missing", async () => {
    const { env } = await configuredEnv();
    const res = (await tryHandleX402Receipt(post({}), env))!;
    expect(res.status).toBe(402);
  });

  it("fails closed when the CDP secret is malformed: 503 before replay claim, chain read or settle (F1054-4)", async () => {
    const { res, cdp, chain, store } = await cdpPaidCall({
      creds: { CDP_API_KEY_ID: "id", CDP_API_KEY_SECRET: "not-a-key" },
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: "receipt_cdp_credentials_invalid",
      settled: false,
    });
    expect(chain.spy).not.toHaveBeenCalled();
    expect(cdp.spy).not.toHaveBeenCalled();
    expect(store.m.size).toBe(0);
  });

  it("fails closed when CDP rejects the settle (HTTP error)", async () => {
    const k = await cdpEd25519();
    const { res } = await cdpPaidCall({
      creds: { CDP_API_KEY_ID: "id", CDP_API_KEY_SECRET: k.secret },
      reply: () =>
        new Response(JSON.stringify({ errorReason: "unauthorized" }), {
          status: 401,
        }),
    });
    expect(res.status).toBe(402);
    const body = (await res.json()) as any;
    expect(body.error).toBe("settlement_failed");
    expect(body.reason).toBe("facilitator_http_401:unauthorized");
    expect(body.receipt).toBeUndefined();
  });

  it("fails closed when CDP answers success:false or settlement_pending", async () => {
    const k = await cdpEd25519();
    for (const reply of [
      { success: false, errorReason: "insufficient_funds" },
      { success: true, errorReason: "settlement_pending" },
      { success: true },
    ]) {
      const { res } = await cdpPaidCall({
        creds: { CDP_API_KEY_ID: "id", CDP_API_KEY_SECRET: k.secret },
        reply: () => new Response(JSON.stringify(reply), { status: 200 }),
      });
      expect(res.status).toBe(402);
      const body = (await res.json()) as any;
      expect(body.error).toBe("settlement_failed");
      expect(body.receipt).toBeUndefined();
    }
  });

  it("builds the same CDP body through receiptCdpSettleBody for a v1 client payload", () => {
    const v1 = Buffer.from(
      JSON.stringify({
        x402Version: 1,
        scheme: "exact",
        network: "base",
        payload: { signature: "0xsig", authorization: { from: BUYER } },
      })
    ).toString("base64");
    const body = receiptCdpSettleBody(v1, RESOURCE, TREASURY) as any;
    expect(body.x402Version).toBe(2);
    expect(body.paymentPayload.x402Version).toBe(2);
    // F1054-2: v1 payloads get a full v2 `accepted` from the server requirement.
    expect(body.paymentPayload.accepted).toEqual({
      scheme: "exact",
      network: "eip155:8453",
      amount: "10000",
      asset: BASE_USDC_ASSET,
      payTo: TREASURY,
      maxTimeoutSeconds: 60,
      extra: { name: "USD Coin", version: "2" },
    });
    expect(body.paymentPayload.accepted.network).toBe("eip155:8453");
    expect(body.paymentPayload).not.toHaveProperty("network");
    expect(body.paymentPayload).not.toHaveProperty("scheme");
    expect(
      body.paymentPayload.extensions.bazaar.schema.properties
    ).toBeTruthy();
    expect(body.paymentRequirements.outputSchema).toEqual(
      body.paymentPayload.extensions.bazaar.info
    );
    expect(receiptCdpSettleBody("bm90LWpzb24=", RESOURCE, TREASURY)).toBeNull();
  });

  it("a v2 client that echoes accepts[0] (with extra.facilitator) settles with accepted equal to the CDP requirement terms", () => {
    const v2 = Buffer.from(
      JSON.stringify({
        x402Version: 2,
        accepted: {
          scheme: "exact",
          network: "eip155:8453",
          amount: "10000",
          asset: BASE_USDC_ASSET,
          payTo: TREASURY,
          maxTimeoutSeconds: 60,
          extra: {
            name: "USD Coin",
            version: "2",
            facilitator: "https://api.cdp.coinbase.com/platform/v2/x402",
          },
        },
        payload: { signature: "0xsig", authorization: { from: BUYER } },
      })
    ).toString("base64");
    const body = receiptCdpSettleBody(v2, RESOURCE, TREASURY) as any;
    expect(body.paymentPayload.accepted.extra).toEqual({
      name: "USD Coin",
      version: "2",
    });
    expect(body.paymentRequirements.extra).toEqual(
      body.paymentPayload.accepted.extra
    );
  });
});

describe("Lane C follow-up: CFA-1054 P3s", () => {
  it("v2 client payload keeps its accepted fields (network normalized) and has no top-level network", async () => {
    const k = await cdpEd25519();
    const { cdp } = await cdpPaidCall({
      creds: { CDP_API_KEY_ID: "id", CDP_API_KEY_SECRET: k.secret },
    });
    const sent = JSON.parse(String(cdp.calls[0].init.body));
    expect(sent.paymentPayload.accepted).toMatchObject({
      scheme: "exact",
      network: "eip155:8453",
      amount: "10000",
    });
    expect(sent.paymentPayload).not.toHaveProperty("network");
  });

  it("a v1 payment header settles end to end through CDP with accepted built server-side", async () => {
    const k = await cdpEd25519();
    const { env } = await configuredEnv({
      CDP_API_KEY_ID: "id",
      CDP_API_KEY_SECRET: k.secret,
    });
    const me = owner();
    const chain = chainFetch(me.address);
    const cdp = cdpFetchStub();
    const v1 = Buffer.from(
      JSON.stringify({
        x402Version: 1,
        scheme: "exact",
        network: "base",
        payload: {
          signature: "0xsig",
          authorization: {
            from: BUYER,
            value: "10000",
            nonce: "0x" + "77".repeat(32),
            validBefore: String(Math.floor(NOW.getTime() / 1000) + 300),
          },
        },
      })
    ).toString("base64");
    const res = (await tryHandleX402Receipt(
      post(signedBody(me.sk, me.address), { "X-PAYMENT": v1 }),
      env,
      {
        fetchImpl: chain.impl,
        cdpFetch: cdp.impl,
        now: NOW,
        replayStore: kvStub(),
      }
    ))!;
    expect(res.status).toBe(200);
    expect(cdp.calls).toHaveLength(1);
    const sent = JSON.parse(String(cdp.calls[0].init.body));
    expect(sent.paymentPayload.accepted.network).toBe("eip155:8453");
    expect(sent.paymentPayload.payload.signature).toBe("0xsig");
    expect(sent.paymentPayload).not.toHaveProperty("network");
  });

  it("CDP settle fetch carries an abort timeout signal (F1054-5)", async () => {
    const k = await cdpEd25519();
    const { cdp } = await cdpPaidCall({
      creds: { CDP_API_KEY_ID: "id", CDP_API_KEY_SECRET: k.secret },
    });
    expect(cdp.calls[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(RECEIPT_CDP_TIMEOUT_MS).toBe(15000);
  });

  it("CDP timeout/abort fails closed: 402, no receipt, replay marker released", async () => {
    const k = await cdpEd25519();
    const { res, store } = await cdpPaidCall({
      creds: { CDP_API_KEY_ID: "id", CDP_API_KEY_SECRET: k.secret },
      reply: () => {
        throw new DOMException("The operation was aborted", "TimeoutError");
      },
    });
    expect(res.status).toBe(402);
    const body = (await res.json()) as any;
    expect(body.error).toBe("settlement_failed");
    expect(body.receipt).toBeUndefined();
    expect(store.m.size).toBe(0);
  });

  it("CDP failures release the replay marker, so the same proof is not locked out with 409 (F1054-7)", async () => {
    const k = await cdpEd25519();
    for (const reply of [
      () =>
        new Response(JSON.stringify({ errorReason: "unauthorized" }), {
          status: 401,
        }),
      () =>
        new Response(JSON.stringify({ success: false, errorReason: "x" }), {
          status: 200,
        }),
      () =>
        new Response(
          JSON.stringify({ success: true, errorReason: "settlement_pending" }),
          { status: 200 }
        ),
    ]) {
      const { env } = await configuredEnv({
        CDP_API_KEY_ID: "id",
        CDP_API_KEY_SECRET: k.secret,
      });
      const me = owner();
      const store = kvStub();
      const proof = paymentHeader();
      const call = async (cdpReply: () => Response) =>
        (await tryHandleX402Receipt(
          post(signedBody(me.sk, me.address), { "PAYMENT-SIGNATURE": proof }),
          env,
          {
            fetchImpl: chainFetch(me.address).impl,
            cdpFetch: cdpFetchStub(cdpReply).impl,
            now: NOW,
            replayStore: store,
          }
        ))!;
      const first = await call(reply);
      expect(first.status).toBe(402);
      expect(store.m.size).toBe(0);
      const retry = await call(
        () =>
          new Response(
            JSON.stringify({ success: true, transaction: SETTLE_TX }),
            { status: 200 }
          )
      );
      expect(retry.status).toBe(200);
    }
  });

  it("OpenAPI POST 503 text lists the CDP fail-closed errors (F1054-6)", () => {
    const paths = receiptOpenApiPaths() as any;
    const text = paths[RECEIPT_PATH].post.responses["503"].description;
    expect(text).toContain("receipt_cdp_not_configured");
    expect(text).toContain("receipt_cdp_credentials_invalid");
  });
});

// ------------------------------------------------------------------------
// EXPERIMENTAL post-quantum co-signature (src/pq/, Temper). The Ed25519 JWS
// stays authoritative; pq_signatures is additive and fail-quiet.
describe("experimental pq_signatures co-signature", () => {
  async function pqTemper() {
    const { instantiatePqTemper } = await import("./pq/pq-temper");
    const bytes = readFileSync(join(import.meta.dirname, "pq", "temper_pq.wasm"));
    return instantiatePqTemper(new WebAssembly.Module(bytes));
  }

  async function call(pqCoSign?: (jws: string) => Promise<any>) {
    const { env, signing } = await configuredEnv();
    const me = owner();
    const chain = chainFetch(me.address);
    const res = (await tryHandleX402Receipt(
      post(signedBody(me.sk, me.address), { "X-PAYMENT": paymentHeader() }),
      env,
      {
        fetchImpl: chain.impl,
        now: NOW,
        settle: okSettle(),
        replayStore: kvStub(),
        ...(pqCoSign ? { pqCoSign } : {}),
      }
    ))!;
    return { res, signing };
  }

  it("without a co-signer the receipt has no pq_signatures (default unchanged)", async () => {
    const { res, signing } = await call();
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.receipt).not.toHaveProperty("pq_signatures");
    expect(Object.keys(body.receipt)).toEqual([
      "format", "typ", "alg", "kid", "jwks_url", "jws", "payload",
    ]);
    expect((await verifyJws(body.receipt.jws, signing.publicKey)).ok).toBe(true);
  });

  it("adds ML-DSA-65 pq_signatures over the exact JWS; Ed25519 JWS still verifies and is untouched", async () => {
    const t = await pqTemper();
    const { loadPqReceiptSigner, hex, pqKeysDocument, verifyPqSignatures } =
      await import("./pq/pq-temper");
    const k = t.keygen();
    const signer = loadPqReceiptSigner(t, { RECEIPT_PQ_SIGNING_KEY: hex(k.secret) })!;
    const seen: string[] = [];
    const { res, signing } = await call(async (jws) => {
      seen.push(jws);
      return signer.sign(jws);
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    const r = body.receipt;
    expect(seen).toEqual([r.jws]);
    const v = await verifyJws(r.jws, signing.publicKey);
    expect(v.ok).toBe(true);
    expect(v.header).toEqual({ alg: "EdDSA", kid: signing.kid, typ: RECEIPT_TYP });
    expect(v.payload).toEqual(r.payload);
    expect(r.alg).toBe("EdDSA");
    expect(r.pq_signatures).toHaveLength(1);
    expect(r.pq_signatures[0]).toMatchObject({
      alg: "ML-DSA-65",
      status: "experimental",
      authoritative: false,
      covers: "jws",
    });
    const doc = pqKeysDocument(t, t.publicKeys(k.secret));
    expect(verifyPqSignatures(t, r.jws, r.pq_signatures, doc).map((x) => x.status)).toEqual(["valid"]);
    // Tamper: swap one payload character in the JWS -> PQ invalid.
    const [h, p, s] = r.jws.split(".");
    const flipped = `${h}.${p.slice(0, 10)}${p[10] === "A" ? "B" : "A"}${p.slice(11)}.${s}`;
    expect(verifyPqSignatures(t, flipped, r.pq_signatures, doc)[0].status).toBe("invalid");
  });

  it("a throwing or null co-signer leaves a normal 200 receipt with no pq_signatures", async () => {
    for (const co of [
      async () => {
        throw new Error("boom");
      },
      async () => null,
      async () => [],
    ]) {
      const { res, signing } = await call(co);
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.receipt).not.toHaveProperty("pq_signatures");
      expect((await verifyJws(body.receipt.jws, signing.publicKey)).ok).toBe(true);
    }
  });
});

describe("RECEIPT_REQUIRE_PQ and revocation enforcement", () => {
  const MLDSA_ENV = {
    RECEIPT_MLDSA87_SIGNING_KEY: "11".repeat(32),
    RECEIPT_MLDSA87_KID: "mldsa87-receipt-test-1",
  };

  it("fails closed with 503 when RECEIPT_REQUIRE_PQ=true and ML-DSA-87 is missing or revoked", async () => {
    const { env } = await configuredEnv();
    const missingRes = (await tryHandleX402Receipt(
      new Request(`https://authichain.com${RECEIPT_PATH}`),
      { ...env, RECEIPT_REQUIRE_PQ: "true" }
    ))!;
    expect(missingRes.status).toBe(503);
    expect((await missingRes.json()) as any).toMatchObject({
      error: "receipt_pq_not_configured",
      settled: false,
    });

    const revokedRes = (await tryHandleX402Receipt(
      new Request(`https://authichain.com${RECEIPT_PATH}`),
      { ...env, ...MLDSA_ENV, RECEIPT_REQUIRE_PQ: "true" },
      { revokedKeyIds: [MLDSA_ENV.RECEIPT_MLDSA87_KID] }
    ))!;
    expect(revokedRes.status).toBe(503);
    expect((await revokedRes.json()) as any).toMatchObject({
      error: "receipt_pq_not_configured",
      settled: false,
    });
  });

  it("fails closed with 503 when the Ed25519 signing kid is revoked", async () => {
    const { env, signing } = await configuredEnv();
    const res = (await tryHandleX402Receipt(
      new Request(`https://authichain.com${RECEIPT_PATH}`),
      env,
      { revokedKeyIds: [signing.kid] }
    ))!;
    expect(res.status).toBe(503);
    expect((await res.json()) as any).toMatchObject({
      error: "receipt_signing_key_revoked",
      kid: signing.kid,
      settled: false,
    });
  });

  it("attaches and verifies mldsa87_signature when RECEIPT_REQUIRE_PQ=true, and fails closed if pqCoSign fails", async () => {
    const { env, signing } = await configuredEnv();
    const { enforceMlDsa87Envelope, loadMlDsa87Signer } = await import("./pq/mldsa87");
    const pqSigner = loadMlDsa87Signer(MLDSA_ENV)!;
    const me = owner();
    const chain = chainFetch(me.address);
    const okRes = (await tryHandleX402Receipt(
      post(signedBody(me.sk, me.address), { "X-PAYMENT": paymentHeader() }),
      { ...env, ...MLDSA_ENV, RECEIPT_REQUIRE_PQ: "true" },
      {
        fetchImpl: chain.impl,
        now: NOW,
        settle: okSettle(),
        replayStore: kvStub(),
      }
    ))!;
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as any;
    expect((await verifyJws(body.receipt.jws, signing.publicKey)).ok).toBe(true);
    expect(body.receipt.mldsa87_signature).toBeTruthy();
    expect(
      enforceMlDsa87Envelope(body.receipt.jws, body.receipt.mldsa87_signature, {
        knownKeyIds: [MLDSA_ENV.RECEIPT_MLDSA87_KID],
        expectedPublicKey: pqSigner.publicKey,
      })
    ).toEqual({ ok: true });

    const me2 = owner();
    const chain2 = chainFetch(me2.address);
    const failSettle = okSettle();
    const failedStore = kvStub();
    const failCoRes = (await tryHandleX402Receipt(
      post(signedBody(me2.sk, me2.address), { "X-PAYMENT": paymentHeader() }),
      { ...env, ...MLDSA_ENV, RECEIPT_REQUIRE_PQ: "true" },
      {
        fetchImpl: chain2.impl,
        now: NOW,
        settle: failSettle,
        replayStore: failedStore,
        pqCoSign: async () => {
          throw new Error("pq failed");
        },
      }
    ))!;
    expect(failCoRes.status).toBe(503);
    expect((await failCoRes.json()) as any).toMatchObject({
      error: "receipt_pq_cosign_failed",
      settled: false,
    });
    expect(failSettle).not.toHaveBeenCalled();
    expect(failedStore.m.size).toBe(0);
  });
});

describe("receipt ?dry_run=true (free rehearsal)", () => {
  it("GET and POST dry_run answer 200 with the same price and never settle", async () => {
    const { env } = await configuredEnv();
    const get = await tryHandleX402Receipt(
      new Request(`https://authichain.com${RECEIPT_PATH}?dry_run=true`),
      env
    );
    expect(get!.status).toBe(200);
    const g = (await get!.json()) as Record<string, any>;
    expect(g).toMatchObject({
      dryRun: true,
      charged: false,
      settled: false,
      chainRead: false,
      priceAtomic: "10000",
    });
    expect(g.accepts[0].amount).toBe("10000");
    expect(get!.headers.get("PAYMENT-REQUIRED")).toBeNull();

    const bad = await tryHandleX402Receipt(
      new Request(`https://authichain.com${RECEIPT_PATH}?dry_run=1`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-payment": "e30=",
        },
        body: JSON.stringify({ payTo: "nope" }),
      }),
      env,
      {
        settle: async () => {
          throw new Error("dry_run must not settle");
        },
        fetchImpl: async () => {
          throw new Error("dry_run must not read the chain");
        },
      }
    );
    expect(bad!.status).toBe(200);
    const b = (await bad!.json()) as Record<string, any>;
    expect(b.valid).toBe(false);
    expect(b.errors.length).toBeGreaterThan(0);
    expect(b.paymentProofIgnored).toBe(true);
    expect(b.charged).toBe(false);

    const unpaid = await tryHandleX402Receipt(
      new Request(`https://authichain.com${RECEIPT_PATH}`, { method: "POST" }),
      env
    );
    expect(unpaid!.status).toBe(402);
  });
});
