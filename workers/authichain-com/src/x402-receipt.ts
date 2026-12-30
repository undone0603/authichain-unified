/**
 * CD-23: paid x402 receipt verification on authichain.com.
 *
 * POST /api/x402/receipt  ($0.01 = 10000 atomic USDC on Base, eip155:8453)
 *
 * A seller asks for a signed receipt about ONE Base transaction that paid
 * the seller's own payTo. The seller proves it controls that payTo by
 * signing a fixed EIP-191 (personal_sign) message from the payTo address.
 * Requests about any other wallet are refused before settlement (403), and
 * a tx that does not pay the requester's payTo gets a "mismatch" verdict
 * with no details about other parties.
 *
 * Spec: /workspace/briefs/x402-receipt-verify-2026-12-04.md (AuthiChain
 * Research, Dec 4 2026) and Zac's Dec 4 go. Verdict labels are exactly
 * "settled", "not found", "mismatch" and "observed onchain pattern".
 *
 * Reads public Base chain data only (default RPC mainnet.base.org, no
 * paid RPC, $0 spend). Every chain read happens BEFORE settlement, so a
 * failed read never charges the buyer.
 *
 * Signing key: parameterized, fail closed. Nothing is signed or sold unless
 * all three are set:
 *   RECEIPT_SIGNING_KEY  (secret) Ed25519 private key: OKP JWK JSON, PKCS#8
 *                        PEM, base64(PEM) or base64 PKCS#8 DER.
 *   RECEIPT_SIGNING_KID  (var) must equal the RFC 7638 thumbprint of
 *                        RECEIPT_SIGNING_KEY's public half.
 *   RECEIPT_JWKS_URL     (var) public JWKS that lists that kid.
 * Unset or inconsistent: every request (quote included) answers 503
 * receipt_signing_not_configured and no payment is requested or taken.
 * The receipt key is a fresh Ed25519 key (Zac go t1148s3908, Dec 13 2026).
 * Its public JWK is listed in protocol-jwks-route.ts and served at
 * https://authichain.com/.well-known/jwks.json; wrangler.toml sets the kid
 * and the JWKS URL, and RECEIPT_SIGNING_KEY is bound only after the gate.
 *
 * Optional:
 *   RECEIPT_RPC_URL          https JSON-RPC for Base (default mainnet.base.org).
 *   RECEIPT_RPC_FALLBACK_URLS optional comma-separated https Base JSON-RPCs tried
 *                            in order (max 2) when the primary read fails (CD-35).
 *   RECEIPT_LOGS_RPC_URL     https JSON-RPC used only for the eth_getLogs
 *                            funding lookback (default base-rpc.publicnode.com).
 *   RECEIPT_LOOKBACK_BLOCKS  payTo -> payer funding lookback, default
 *                            1,000,000 blocks (~55.6 h at 0.2 s/block), max
 *                            2,000,000 so one request stays under the free
 *                            plan's 50-subrequest limit (50,000 blocks per
 *                            eth_getLogs call on the public RPC).
 *
 * Rollback: revert the PR (or unset RECEIPT_SIGNING_KEY: the route then
 * answers 503 before any payment).
 */
import {
  BASE_USDC_ASSET,
  BASE_USDC_EIP712,
  decodeFacilitatorPaymentPayload,
  encodePaymentRequiredHeader,
  facilitatorErrorSuffix,
  parsePaymentHeader,
  paymentResponseHeaders,
  readPaymentProofHeader,
  settlePayment,
  usdToAtomic,
  verifyPaymentProof,
  X402_MAX_TIMEOUT_SECONDS,
  type PaymentRequirement,
  type SettlementResult,
} from "../../../src/lib/x402";
import { retentionExtension } from "./x402-retain";
import {
  claimReplay,
  nonTrustlessAllowed,
  releaseReplay,
  rememberSettledProof,
  replayKeys,
  scopedReplayStore,
  validityRefusal,
  type ReplayStore,
} from "../../../src/lib/paid-seal-verify";
import { stableStringify } from "../../../src/lib/x402-tiers";
import { EVM_ADDRESS_RE, isPersonalSignBy, keccak256Text } from "./eip191";
import { resolveRevokedKeyIds } from "./discovery-routes";
import {
  getMlDsa87Readiness,
  isReceiptPqRequired,
  signReceiptWithMlDsa87,
  type MlDsa87Env,
} from "./pq/mldsa87";
import type { PqSignatureEntry } from "./pq/pq-temper";

export const RECEIPT_PATH = "/api/x402/receipt";
export const RECEIPT_PRICE_USD = 0.01;
export const RECEIPT_AMOUNT_ATOMIC = "10000";
export const RECEIPT_NETWORK = "eip155:8453";
export const RECEIPT_TYP = "authichain-receipt+jws";
export const RECEIPT_VERSION = "receipt/0.1";
export const RECEIPT_METHOD_VERSION = "x402-receipt-method/0.1";
export const RECEIPT_DEFAULT_RPC_URL = "https://mainnet.base.org";
// CD-35 split RPC: mainnet.base.org returns 429 on eth_getLogs, publicnode serves it.
export const RECEIPT_DEFAULT_LOGS_RPC_URL = "https://base-rpc.publicnode.com";
export const RECEIPT_DEFAULT_LOOKBACK_BLOCKS = 1_000_000;
export const RECEIPT_MAX_LOOKBACK_BLOCKS = 2_000_000;
export const RECEIPT_LOGS_CHUNK_BLOCKS = 50_000;
/** personal_sign request must be signed within this window of the server clock. */
export const RECEIPT_SIGNATURE_MAX_AGE_SECONDS = 600;
const MAX_BODY_BYTES = 8 * 1024;

export const RECEIPT_VERDICTS = [
  "settled",
  "not found",
  "mismatch",
  "observed onchain pattern",
] as const;
export type ReceiptVerdict = (typeof RECEIPT_VERDICTS)[number];

// Receipt description, 496 chars: Marketing's shortened copy
// cdp-bazaar-description-500.txt (sha256 deb9f4c5...), within CDP's
// 500-char description limit (CFA-1054 F1054-1 / Research B1). Used on the
// 402 resource and, through it, on the CDP settle payload.
export const RECEIPT_DESCRIPTION =
  "Ed25519-signed JWS receipt for one Base USDC payment to your own x402 payTo ($0.01 / 10000 atomic per call, no subscription). Requires EIP-191 personal_sign proof of payTo control; reads public Base chain data before charging. Returns a JWS verifiable at https://authichain.com/.well-known/jwks.json with up to 7 checks, 4 verdicts (settled, not found, mismatch, observed onchain pattern), and does_not_prove limits: states chain facts only, not buyer independence, service delivery, or identity.";
export const RECEIPT_SERVICE_NAME = "AuthiChain x402 Receipt";
export const RECEIPT_TAGS = [
  "receipt",
  "x402",
  "verification",
  "base",
  "usdc",
] as const;

export const RECEIPT_DOES_NOT_PROVE = [
  "buyer independence from seller",
  "service delivery",
  "buyer identity",
  "price at time of call",
  "legal or regulatory status",
] as const;

export const RECEIPT_NOTICE =
  "Observed onchain data at the stated block. Not an endorsement by any government or by Coinbase or Base.";

export const TRANSFER_TOPIC = keccak256Text(
  "Transfer(address,address,uint256)"
);
export const AUTHORIZATION_USED_TOPIC = keccak256Text(
  "AuthorizationUsed(address,bytes32)"
);
/** EIP-3009 transferWithAuthorization / receiveWithAuthorization selectors. */
export const EIP3009_SELECTORS = ["0xe3ee160e", "0xef55bec6"] as const;

const TX_RE = /^0x[0-9a-fA-F]{64}$/;
const SIG_RE = /^0x[0-9a-fA-F]{130}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

// ---------------------------------------------------------------- env

export type ReceiptEnv = {
  RECEIPT_SIGNING_KEY?: string;
  RECEIPT_SIGNING_KID?: string;
  RECEIPT_JWKS_URL?: string;
  RECEIPT_RPC_URL?: string;
  RECEIPT_RPC_FALLBACK_URLS?: string;
  RECEIPT_LOGS_RPC_URL?: string;
  RECEIPT_LOOKBACK_BLOCKS?: string;
  X402_PAY_TO?: string;
  X402_FACILITATOR_URL?: string;
  PAYAI_API_KEY_ID?: string;
  PAYAI_API_KEY_SECRET?: string;
  /** Coinbase CDP API key id (secret). Receipt settles through CDP only. */
  CDP_API_KEY_ID?: string;
  /** Coinbase CDP API key secret (secret): Ed25519 base64 or EC P-256 PEM. */
  CDP_API_KEY_SECRET?: string;
  X402_REPLAY_KV?: ReplayStore;
  REVOKED_KEY_IDS?: string;
} & MlDsa87Env;

export type ReceiptOptions = {
  fetchImpl?: typeof fetch;
  now?: Date;
  replayStore?: ReplayStore | null;
  /** Test seam: replace facilitator settlement. */
  settle?: typeof settlePayment;
  /** Test seam: fetch used for the CDP facilitator call (no live calls in tests). */
  cdpFetch?: typeof fetch;
  /**
   * EXPERIMENTAL post-quantum co-signer (src/pq/, Temper). Given the final
   * compact JWS it returns additive pq_signatures, or null to omit them. The
   * Ed25519 JWS stays authoritative and is never changed; a throw or null
   * leaves the receipt exactly as it is without PQ. Unset = no PQ field.
   */
  pqCoSign?: (jws: string) => Promise<PqSignatureEntry[] | null>;
  /** Optional override for revoked key IDs (defaults to resolveRevokedKeyIds(env)). */
  revokedKeyIds?: readonly string[];
  /** Optional override for RECEIPT_REQUIRE_PQ enforcement. */
  requirePq?: boolean;
};

const JSON_HEADERS = {
  "Cache-Control": "private, no-store",
  "CDN-Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
};

function json(
  status: number,
  body: unknown,
  extra?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...extra },
  });
}

export function isReceiptPath(pathname: string): boolean {
  const p =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.replace(/\/+$/, "")
      : pathname;
  return p === RECEIPT_PATH;
}

export function receiptLookbackBlocks(raw?: string): number {
  if (raw === undefined || raw.trim() === "") {
    return RECEIPT_DEFAULT_LOOKBACK_BLOCKS;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return RECEIPT_DEFAULT_LOOKBACK_BLOCKS;
  return Math.min(Math.floor(n), RECEIPT_MAX_LOOKBACK_BLOCKS);
}

export function receiptRpcUrl(raw?: string): string | null {
  const value = (raw || "").trim() || RECEIPT_DEFAULT_RPC_URL;
  try {
    const u = new URL(value);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Same https-only validation as receiptRpcUrl; default publicnode for eth_getLogs. */
export function receiptLogsRpcUrl(raw?: string): string | null {
  const value = (raw || "").trim() || RECEIPT_DEFAULT_LOGS_RPC_URL;
  try {
    const u = new URL(value);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** CD-35 follow-up: max fallback RPCs tried after the primary. */
export const RECEIPT_MAX_FALLBACK_RPCS = 2;

/**
 * Parse RECEIPT_RPC_FALLBACK_URLS (comma-separated). Unset or blank -> [] (the
 * single-RPC behavior). Any non-https or unparsable entry -> null so the
 * caller answers 503 before claiming replay. Duplicates and the primary are
 * dropped; at most RECEIPT_MAX_FALLBACK_RPCS entries are kept.
 */
export function receiptRpcFallbackUrls(
  raw?: string,
  primaryUrl?: string
): string[] | null {
  const value = (raw || "").trim();
  if (!value) return [];
  const out: string[] = [];
  for (const part of value.split(",")) {
    const entry = part.trim();
    if (!entry) continue;
    let normalized: string;
    try {
      const u = new URL(entry);
      if (u.protocol !== "https:") return null;
      normalized = u.toString();
    } catch {
      return null;
    }
    if (normalized === primaryUrl || out.includes(normalized)) continue;
    out.push(normalized);
  }
  return out.slice(0, RECEIPT_MAX_FALLBACK_RPCS);
}

// ---------------------------------------------------------- signing key

function b64urlBytes(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlText(text: string): string {
  return b64urlBytes(new TextEncoder().encode(text));
}

function bytesFromB64(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

type KeyMaterial =
  | { format: "jwk"; jwk: JsonWebKey & { x: string; d: string } }
  | { format: "pkcs8"; der: Uint8Array<ArrayBuffer> };

// PKCS#8 PEM armor, assembled so secret scanners do not flag the parser.
const PEM_LABEL = ["PRIVATE", "KEY"].join(" ");
const PEM_BEGIN = `BEGIN ${PEM_LABEL}`;
const PEM_ARMOR_RE = new RegExp(`-----(BEGIN|END) ${PEM_LABEL}-----`, "g");

/** Same accepted formats as authichain-api CERT_SIGNING_KEY. */
function parseKeyMaterial(raw: string): KeyMaterial {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    const jwk = JSON.parse(trimmed) as Record<string, unknown>;
    if (
      jwk.kty !== "OKP" ||
      jwk.crv !== "Ed25519" ||
      typeof jwk.d !== "string" ||
      typeof jwk.x !== "string"
    ) {
      throw new Error("not a private Ed25519 OKP JWK");
    }
    return {
      format: "jwk",
      jwk: jwk as unknown as JsonWebKey & { x: string; d: string },
    };
  }
  let pem = trimmed;
  if (!pem.includes(PEM_BEGIN)) {
    try {
      const decoded = atob(trimmed.replace(/\s+/g, ""));
      if (decoded.includes(PEM_BEGIN)) pem = decoded;
    } catch {
      /* not base64 PEM */
    }
  }
  const body = pem.includes(PEM_BEGIN) ? pem.replace(PEM_ARMOR_RE, "") : pem;
  return { format: "pkcs8", der: bytesFromB64(body) };
}

export async function rfc7638Thumbprint(x: string): Promise<string> {
  const input = JSON.stringify({ crv: "Ed25519", kty: "OKP", x });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input)
  );
  return b64urlBytes(digest);
}

export type ReceiptSigner = {
  kid: string;
  jwksUrl: string;
  sign(payload: Record<string, unknown>): Promise<string>;
};

export type SignerResult =
  { ok: true; signer: ReceiptSigner } | { ok: false; reason: string };

/**
 * Load the receipt signer from env. Fail closed: any missing or
 * inconsistent setting returns { ok: false } and nothing is sold.
 * The reason is a fixed code; key material is never echoed.
 */
export async function loadReceiptSigner(
  env: ReceiptEnv | undefined
): Promise<SignerResult> {
  const raw = (env?.RECEIPT_SIGNING_KEY || "").trim();
  const kid = (env?.RECEIPT_SIGNING_KID || "").trim();
  const jwksUrl = (env?.RECEIPT_JWKS_URL || "").trim();
  if (!raw) return { ok: false, reason: "signing_key_unset" };
  if (!kid) return { ok: false, reason: "signing_kid_unset" };
  if (!jwksUrl) return { ok: false, reason: "jwks_url_unset" };
  try {
    if (new URL(jwksUrl).protocol !== "https:") {
      return { ok: false, reason: "jwks_url_not_https" };
    }
  } catch {
    return { ok: false, reason: "jwks_url_invalid" };
  }
  let privateKey: CryptoKey;
  let x: string;
  try {
    const material = parseKeyMaterial(raw);
    if (material.format === "jwk") {
      privateKey = await crypto.subtle.importKey(
        "jwk",
        material.jwk,
        { name: "Ed25519" },
        false,
        ["sign"]
      );
      x = material.jwk.x;
    } else {
      const extractable = (await crypto.subtle.importKey(
        "pkcs8",
        material.der,
        { name: "Ed25519" },
        true,
        ["sign"]
      )) as CryptoKey;
      const exported = (await crypto.subtle.exportKey(
        "jwk",
        extractable
      )) as JsonWebKey;
      if (!exported.x) throw new Error("no public x");
      x = exported.x;
      privateKey = (await crypto.subtle.importKey(
        "pkcs8",
        material.der,
        { name: "Ed25519" },
        false,
        ["sign"]
      )) as CryptoKey;
    }
  } catch {
    return { ok: false, reason: "signing_key_invalid" };
  }
  const thumb = await rfc7638Thumbprint(x);
  if (thumb !== kid) return { ok: false, reason: "signing_kid_mismatch" };
  const header = { alg: "EdDSA", kid, typ: RECEIPT_TYP };
  return {
    ok: true,
    signer: {
      kid,
      jwksUrl,
      async sign(payload) {
        const input = `${b64urlText(JSON.stringify(header))}.${b64urlText(
          JSON.stringify(payload)
        )}`;
        const sig = await crypto.subtle.sign(
          { name: "Ed25519" },
          privateKey,
          new TextEncoder().encode(input)
        );
        return `${input}.${b64urlBytes(sig)}`;
      },
    },
  };
}

// ------------------------------------------------------ request + message

export type ReceiptRequest = {
  payTo: string;
  tx: string;
  issuedAt: string;
  signature: string;
};

/** The exact UTF-8 text the payTo owner signs with personal_sign. */
export function receiptRequestMessage(input: {
  payTo: string;
  tx: string;
  issuedAt: string;
}): string {
  return [
    "AuthiChain x402 receipt request",
    `payTo: ${input.payTo.toLowerCase()}`,
    `tx: ${input.tx.toLowerCase()}`,
    `chain: ${RECEIPT_NETWORK}`,
    `issuedAt: ${input.issuedAt}`,
  ].join("\n");
}

export type ParsedReceiptRequest =
  | { kind: "empty" }
  | { kind: "invalid"; errors: string[] }
  | { kind: "ok"; request: ReceiptRequest };

export function parseReceiptRequest(body: unknown): ParsedReceiptRequest {
  if (
    body === null ||
    body === undefined ||
    (typeof body === "object" &&
      !Array.isArray(body) &&
      Object.keys(body as object).length === 0)
  ) {
    return { kind: "empty" };
  }
  if (typeof body !== "object" || Array.isArray(body)) {
    return { kind: "invalid", errors: ["body must be a JSON object"] };
  }
  const b = body as Record<string, unknown>;
  const errors: string[] = [];
  if (typeof b.payTo !== "string" || !EVM_ADDRESS_RE.test(b.payTo)) {
    errors.push("payTo must be a 0x-prefixed 20-byte address");
  }
  if (typeof b.tx !== "string" || !TX_RE.test(b.tx)) {
    errors.push("tx must be a 0x-prefixed 32-byte transaction hash");
  }
  if (
    typeof b.issuedAt !== "string" ||
    !ISO_RE.test(b.issuedAt) ||
    Number.isNaN(Date.parse(b.issuedAt))
  ) {
    errors.push("issuedAt must be an ISO 8601 UTC timestamp");
  }
  if (typeof b.signature !== "string" || !SIG_RE.test(b.signature)) {
    errors.push(
      "signature must be a 65-byte 0x-prefixed personal_sign signature"
    );
  }
  if (errors.length) return { kind: "invalid", errors };
  return {
    kind: "ok",
    request: {
      payTo: (b.payTo as string).toLowerCase(),
      tx: (b.tx as string).toLowerCase(),
      issuedAt: b.issuedAt as string,
      signature: b.signature as string,
    },
  };
}

export type OwnershipCheck =
  { ok: true } | { ok: false; status: 403; error: string };

/**
 * The requester must sign receiptRequestMessage() from the payTo itself,
 * recently. A signature from any other address is a third-party query and
 * is refused.
 */
export function checkPayToOwnership(
  request: ReceiptRequest,
  now: Date
): OwnershipCheck {
  const age = (now.getTime() - Date.parse(request.issuedAt)) / 1000;
  if (Math.abs(age) > RECEIPT_SIGNATURE_MAX_AGE_SECONDS) {
    return { ok: false, status: 403, error: "ownership_signature_expired" };
  }
  const message = receiptRequestMessage(request);
  if (!isPersonalSignBy(message, request.signature, request.payTo)) {
    return { ok: false, status: 403, error: "payto_ownership_not_proven" };
  }
  return { ok: true };
}

// ------------------------------------------------------------ chain read

type RpcLog = {
  address: string;
  topics: string[];
  data: string;
};

type RpcReceipt = {
  status: string;
  blockNumber: string;
  from: string;
  to: string | null;
  logs: RpcLog[];
};

export type ChainReadInfo = {
  method?: string;
  /** Hostname only; never the full URL (the path can hold an API key). */
  rpcHost?: string;
  httpStatus?: number;
  rpcErrorCode?: number | string;
  reason:
    "network_error" | "http_error" | "non_json" | "rpc_error" | "not_base";
};

export class ChainReadError extends Error {
  constructor(
    message: string,
    readonly info: ChainReadInfo
  ) {
    super(message);
    this.name = "ChainReadError";
  }
}

function rpcHostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "invalid_url";
  }
}

export type ChainReadLogStage =
  "primary_failed" | "fallback_failed" | "all_failed";

const HEX_LONG_RE = /0x[0-9a-fA-F]{40,}/g;
const URL_IN_TEXT_RE = /https?:\/\/\S+/gi;
const LOG_MESSAGE_MAX = 120;

/**
 * One sanitized console.warn JSON line for a failed chain read. Carries the
 * RPC hostname, method, HTTP status and JSON-RPC code only: never headers,
 * secrets, tx hashes, payer, payTo, the payment header or a full URL.
 */
export function logChainReadError(e: unknown, stage: ChainReadLogStage): void {
  const raw = e instanceof Error ? e.message : String(e);
  const message = raw
    .replace(HEX_LONG_RE, "0x…")
    .replace(URL_IN_TEXT_RE, "[url]")
    .slice(0, LOG_MESSAGE_MAX);
  const info = e instanceof ChainReadError ? e.info : undefined;
  console.warn(
    JSON.stringify({
      event: "x402_receipt_chain_read_error",
      stage,
      rpcHost: info?.rpcHost ?? null,
      method: info?.method ?? null,
      httpStatus: info?.httpStatus ?? null,
      rpcErrorCode: info?.rpcErrorCode ?? null,
      errorName: e instanceof Error ? e.name : "NonError",
      reason: info?.reason ?? null,
      message,
    })
  );
}

export function rpcClient(url: string, fetchImpl: typeof fetch) {
  let id = 0;
  const rpcHost = rpcHostOf(url);
  return async function rpc<T>(method: string, params: unknown[]): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      });
    } catch {
      throw new ChainReadError(`${method}: network_error`, {
        method,
        rpcHost,
        reason: "network_error",
      });
    }
    if (!res.ok)
      throw new ChainReadError(`${method}: http_${res.status}`, {
        method,
        rpcHost,
        httpStatus: res.status,
        reason: "http_error",
      });
    let j: { result?: T; error?: unknown };
    try {
      j = (await res.json()) as { result?: T; error?: unknown };
    } catch {
      throw new ChainReadError(`${method}: non_json`, {
        method,
        rpcHost,
        httpStatus: res.status,
        reason: "non_json",
      });
    }
    if (j.error !== undefined) {
      const code = (j.error as { code?: unknown } | null)?.code;
      const rpcErrorCode =
        typeof code === "number" ||
        (typeof code === "string" && code.length <= 16)
          ? code
          : undefined;
      throw new ChainReadError(`${method}: rpc_error`, {
        method,
        rpcHost,
        httpStatus: res.status,
        rpcErrorCode,
        reason: "rpc_error",
      });
    }
    return j.result as T;
  };
}

function topicAddress(topic: string | undefined): string | null {
  if (!topic || !/^0x[0-9a-fA-F]{64}$/.test(topic)) return null;
  return `0x${topic.slice(26)}`.toLowerCase();
}

function padAddress(address: string): string {
  return `0x${address.toLowerCase().slice(2).padStart(64, "0")}`;
}

function hexToNumber(hex: string): number {
  return Number(BigInt(hex));
}

export type ReceiptCheck = {
  id: string;
  result: "pass" | "fail" | "not_checked";
  note?: string;
  lookback_blocks?: number;
  transfers_found?: number;
};

export type ChainFacts =
  | { found: false; headBlock: number }
  | {
      found: true;
      headBlock: number;
      block: number;
      blockTime: string;
      succeeded: boolean;
      transfer: { payer: string; amountAtomic: string } | null;
      authorizationUsed: { nonce: string } | null;
      selector: string | null;
      relayer: string;
      fundingTransfersFound: number | null;
      lookbackBlocks: number;
    };

/**
 * Read one tx from public Base data. Throws ChainReadError on any RPC
 * failure so the caller can refuse BEFORE settlement.
 */
export async function readChainFacts(input: {
  rpcUrl: string;
  /** RPC used ONLY for the eth_getLogs funding lookback (default: rpcUrl). */
  logsRpcUrl?: string;
  fetchImpl: typeof fetch;
  tx: string;
  payTo: string;
  lookbackBlocks: number;
}): Promise<ChainFacts> {
  const rpc = rpcClient(input.rpcUrl, input.fetchImpl);
  const [receipt, headHex, chainIdHex] = await Promise.all([
    rpc<RpcReceipt | null>("eth_getTransactionReceipt", [input.tx]),
    rpc<string>("eth_blockNumber", []),
    rpc<string>("eth_chainId", []),
  ]);
  // Never sign a Base (eip155:8453) receipt from another chain's RPC.
  if (
    typeof chainIdHex !== "string" ||
    !/^0x[0-9a-fA-F]+$/.test(chainIdHex) ||
    BigInt(chainIdHex) !== 8453n
  ) {
    throw new ChainReadError("eth_chainId: not_base", {
      method: "eth_chainId",
      rpcHost: rpcHostOf(input.rpcUrl),
      reason: "not_base",
    });
  }
  const headBlock = hexToNumber(headHex);
  if (!receipt) return { found: false, headBlock };

  const usdc = BASE_USDC_ASSET.toLowerCase();
  const payTo = input.payTo.toLowerCase();
  const succeeded = receipt.status === "0x1";
  const block = hexToNumber(receipt.blockNumber);

  let transfer: { payer: string; amountAtomic: string } | null = null;
  for (const log of receipt.logs || []) {
    if (
      log.address?.toLowerCase() === usdc &&
      log.topics?.[0]?.toLowerCase() === TRANSFER_TOPIC &&
      topicAddress(log.topics[2]) === payTo
    ) {
      const payer = topicAddress(log.topics[1]);
      if (!payer) continue;
      transfer = { payer, amountAtomic: BigInt(log.data).toString() };
      break;
    }
  }

  let authorizationUsed: { nonce: string } | null = null;
  if (transfer) {
    for (const log of receipt.logs || []) {
      if (
        log.address?.toLowerCase() === usdc &&
        log.topics?.[0]?.toLowerCase() === AUTHORIZATION_USED_TOPIC &&
        topicAddress(log.topics[1]) === transfer.payer &&
        typeof log.topics[2] === "string"
      ) {
        authorizationUsed = { nonce: log.topics[2].toLowerCase() };
        break;
      }
    }
  }

  const [txObj, blockObj] = await Promise.all([
    rpc<{ input?: string; from?: string } | null>("eth_getTransactionByHash", [
      input.tx,
    ]),
    rpc<{ timestamp?: string } | null>("eth_getBlockByNumber", [
      receipt.blockNumber,
      false,
    ]),
  ]);
  const selector =
    txObj?.input && txObj.input.length >= 10
      ? txObj.input.slice(0, 10).toLowerCase()
      : null;
  const blockTime = blockObj?.timestamp
    ? new Date(hexToNumber(blockObj.timestamp) * 1000).toISOString()
    : "";

  let fundingTransfersFound: number | null = null;
  const lookbackBlocks = input.lookbackBlocks;
  if (transfer && succeeded && lookbackBlocks > 0) {
    const from = Math.max(0, block - lookbackBlocks);
    const ranges: Array<[number, number]> = [];
    for (let start = from; start <= block; start += RECEIPT_LOGS_CHUNK_BLOCKS) {
      ranges.push([
        start,
        Math.min(block, start + RECEIPT_LOGS_CHUNK_BLOCKS - 1),
      ]);
    }
    const logsRpc = input.logsRpcUrl
      ? rpcClient(input.logsRpcUrl, input.fetchImpl)
      : rpc;
    const counts = await Promise.all(
      ranges.map(([a, b]) =>
        logsRpc<RpcLog[]>("eth_getLogs", [
          {
            address: BASE_USDC_ASSET,
            fromBlock: `0x${a.toString(16)}`,
            toBlock: `0x${b.toString(16)}`,
            topics: [
              TRANSFER_TOPIC,
              padAddress(payTo),
              padAddress(transfer!.payer),
            ],
          },
        ]).then(logs => (Array.isArray(logs) ? logs.length : 0))
      )
    );
    fundingTransfersFound = counts.reduce((s, n) => s + n, 0);
  }

  return {
    found: true,
    headBlock,
    block,
    blockTime,
    succeeded,
    transfer,
    authorizationUsed,
    selector,
    relayer: (txObj?.from || receipt.from || "").toLowerCase(),
    fundingTransfersFound,
    lookbackBlocks,
  };
}

// --------------------------------------------------------------- verdict

export type VerdictResult = {
  verdict: ReceiptVerdict;
  observedPattern: string[] | null;
  checks: ReceiptCheck[];
};

/**
 * Precedence: not found -> mismatch -> observed onchain pattern -> settled.
 * Pattern codes are neutral descriptions of chain data, never accusations.
 */
export function receiptVerdict(facts: ChainFacts): VerdictResult {
  if (!facts.found) {
    return {
      verdict: "not found",
      observedPattern: null,
      checks: [
        {
          id: "tx_found",
          result: "fail",
          note: "no receipt for this hash on Base at issue time",
        },
      ],
    };
  }
  const checks: ReceiptCheck[] = [
    { id: "tx_found", result: "pass" },
    { id: "tx_succeeded", result: facts.succeeded ? "pass" : "fail" },
    {
      id: "transfer_matches",
      result: facts.transfer && facts.succeeded ? "pass" : "fail",
      ...(facts.transfer
        ? {}
        : { note: "no USDC transfer to the requester's payTo in this tx" }),
    },
  ];
  if (!facts.succeeded || !facts.transfer) {
    return { verdict: "mismatch", observedPattern: null, checks };
  }
  const eip3009 =
    facts.authorizationUsed !== null &&
    facts.selector !== null &&
    (EIP3009_SELECTORS as readonly string[]).includes(facts.selector);
  checks.push({
    id: "eip3009_authorization_used",
    result: eip3009 ? "pass" : "fail",
  });
  checks.push({
    id: "amount_equals_quote",
    result: "not_checked",
    note: "needs seller quote at call time",
  });
  const funding: ReceiptCheck = {
    id: "payto_funded_payer_lookback",
    result:
      facts.fundingTransfersFound === null
        ? "not_checked"
        : facts.fundingTransfersFound === 0
          ? "pass"
          : "fail",
    lookback_blocks: facts.lookbackBlocks,
    ...(facts.fundingTransfersFound === null
      ? {}
      : { transfers_found: facts.fundingTransfersFound }),
  };
  checks.push(funding);
  checks.push({
    id: "payto_funded_payer_one_hop",
    result: "not_checked",
    note: "one-hop funding is outside this method version",
  });

  const patterns: string[] = [];
  if (!eip3009) patterns.push("payment_not_an_eip3009_authorization");
  if ((facts.fundingTransfersFound ?? 0) > 0) {
    patterns.push("payto_sent_usdc_to_payer_within_lookback");
  }
  if (patterns.length) {
    return {
      verdict: "observed onchain pattern",
      observedPattern: patterns,
      checks,
    };
  }
  return { verdict: "settled", observedPattern: null, checks };
}

// --------------------------------------------------------------- payload

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return Array.from(new Uint8Array(d))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function buildReceiptPayload(input: {
  request: ReceiptRequest;
  facts: ChainFacts;
  verdict: VerdictResult;
  rpcUrl: string;
  now: Date;
}): Promise<Record<string, unknown>> {
  const { facts, request } = input;
  const base: Record<string, unknown> = {
    v: RECEIPT_VERSION,
    issuer: "https://authichain.com",
    issued_at: input.now.toISOString(),
    method_version: RECEIPT_METHOD_VERSION,
    chain: RECEIPT_NETWORK,
    tx: request.tx,
    pay_to: request.payTo,
    requester_proof: "eip191_personal_sign_by_pay_to",
    verdict: input.verdict.verdict,
    observed_pattern: input.verdict.observedPattern,
    checks: input.verdict.checks,
    asset: BASE_USDC_ASSET,
    block: facts.found ? facts.block : null,
    block_time: facts.found ? facts.blockTime || null : null,
    confirmations_at_issue: facts.found
      ? Math.max(0, facts.headBlock - facts.block)
      : null,
    payer: facts.found && facts.transfer ? facts.transfer.payer : null,
    amount_atomic:
      facts.found && facts.transfer ? facts.transfer.amountAtomic : null,
    settlement:
      facts.found && facts.transfer
        ? {
            authorization_used: facts.authorizationUsed !== null,
            nonce: facts.authorizationUsed?.nonce ?? null,
            selector: facts.selector,
            relayer: facts.relayer || null,
          }
        : null,
    source: {
      rpc: new URL(input.rpcUrl).hostname,
      head_block_at_issue: facts.headBlock,
    },
    does_not_prove: [...RECEIPT_DOES_NOT_PROVE],
    notice: RECEIPT_NOTICE,
  };
  const receiptId = await sha256Hex(stableStringify(base));
  return { ...base, receipt_id: receiptId };
}

// --------------------------------------------------------------- schemas

const EXAMPLE_PAY_TO = "0x0000000000000000000000000000000000000001";
const EXAMPLE_TX = `0x${"0".repeat(63)}1`;
const EXAMPLE_TIME = "2026-01-01T00:00:00.000Z";

export function receiptInputExample(): ReceiptRequest {
  return {
    payTo: EXAMPLE_PAY_TO,
    tx: EXAMPLE_TX,
    issuedAt: EXAMPLE_TIME,
    signature: `0x${"0".repeat(130)}`,
  };
}

export function receiptOutputExample(): Record<string, unknown> {
  return {
    receipt: {
      format: "JWS",
      typ: RECEIPT_TYP,
      alg: "EdDSA",
      kid: "<RECEIPT_SIGNING_KID>",
      jwks_url: "<RECEIPT_JWKS_URL>",
      jws: "<header>.<payload>.<signature>",
      payload: {
        v: RECEIPT_VERSION,
        receipt_id: "0".repeat(64),
        issuer: "https://authichain.com",
        issued_at: EXAMPLE_TIME,
        method_version: RECEIPT_METHOD_VERSION,
        chain: RECEIPT_NETWORK,
        tx: EXAMPLE_TX,
        pay_to: EXAMPLE_PAY_TO,
        requester_proof: "eip191_personal_sign_by_pay_to",
        verdict: "settled",
        observed_pattern: null,
        checks: [
          { id: "tx_found", result: "pass" },
          { id: "tx_succeeded", result: "pass" },
          { id: "transfer_matches", result: "pass" },
          { id: "eip3009_authorization_used", result: "pass" },
          {
            id: "amount_equals_quote",
            result: "not_checked",
            note: "needs seller quote at call time",
          },
          {
            id: "payto_funded_payer_lookback",
            result: "pass",
            lookback_blocks: RECEIPT_DEFAULT_LOOKBACK_BLOCKS,
            transfers_found: 0,
          },
          {
            id: "payto_funded_payer_one_hop",
            result: "not_checked",
            note: "one-hop funding is outside this method version",
          },
        ],
        asset: BASE_USDC_ASSET,
        block: 1,
        block_time: EXAMPLE_TIME,
        confirmations_at_issue: 0,
        payer: "0x0000000000000000000000000000000000000002",
        amount_atomic: "10000",
        settlement: {
          authorization_used: true,
          nonce: `0x${"0".repeat(64)}`,
          selector: "0xe3ee160e",
          relayer: "0x0000000000000000000000000000000000000003",
        },
        source: { rpc: "base-rpc.publicnode.com", head_block_at_issue: 1 },
        does_not_prove: [...RECEIPT_DOES_NOT_PROVE],
        notice: RECEIPT_NOTICE,
      },
    },
    settlement: {
      payer: "0x0000000000000000000000000000000000000000",
      amountAtomic: RECEIPT_AMOUNT_ATOMIC,
      txHash: "0x",
      trustless: true,
    },
  };
}

const ADDRESS_SCHEMA = { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" };
const NULLABLE_ADDRESS_SCHEMA = {
  type: ["string", "null"],
  pattern: "^0x[0-9a-fA-F]{40}$",
};

export function receiptInputSchema(): Record<string, unknown> {
  return {
    type: "object",
    required: ["payTo", "tx", "issuedAt", "signature"],
    additionalProperties: false,
    properties: {
      payTo: {
        ...ADDRESS_SCHEMA,
        description:
          "Your own x402 payTo on Base. You must sign the request message from this address.",
      },
      tx: {
        type: "string",
        pattern: "^0x[0-9a-fA-F]{64}$",
        description: "Base transaction hash that paid payTo.",
      },
      issuedAt: {
        type: "string",
        format: "date-time",
        description: `ISO 8601 UTC time you signed at. Must be within ${RECEIPT_SIGNATURE_MAX_AGE_SECONDS} s of the server clock.`,
      },
      signature: {
        type: "string",
        pattern: "^0x[0-9a-fA-F]{130}$",
        description:
          "EIP-191 personal_sign by payTo over the exact text: 'AuthiChain x402 receipt request\\npayTo: <payTo lowercase>\\ntx: <tx lowercase>\\nchain: eip155:8453\\nissuedAt: <issuedAt>'. Signatures from any other address are refused before settlement.",
      },
    },
  };
}

const CHECK_SCHEMA = {
  type: "object",
  required: ["id", "result"],
  properties: {
    id: { type: "string" },
    result: { type: "string", enum: ["pass", "fail", "not_checked"] },
    note: { type: "string" },
    lookback_blocks: { type: "integer", minimum: 0 },
    transfers_found: { type: "integer", minimum: 0 },
  },
};

export function receiptPayloadSchema(): Record<string, unknown> {
  return {
    type: "object",
    required: [
      "v",
      "receipt_id",
      "issuer",
      "issued_at",
      "method_version",
      "chain",
      "tx",
      "pay_to",
      "requester_proof",
      "verdict",
      "observed_pattern",
      "checks",
      "asset",
      "source",
      "does_not_prove",
      "notice",
    ],
    properties: {
      v: { type: "string", const: RECEIPT_VERSION },
      receipt_id: { type: "string", pattern: "^[0-9a-f]{64}$" },
      issuer: { type: "string", const: "https://authichain.com" },
      issued_at: { type: "string", format: "date-time" },
      method_version: { type: "string", const: RECEIPT_METHOD_VERSION },
      chain: { type: "string", const: RECEIPT_NETWORK },
      tx: { type: "string", pattern: "^0x[0-9a-f]{64}$" },
      pay_to: ADDRESS_SCHEMA,
      requester_proof: {
        type: "string",
        const: "eip191_personal_sign_by_pay_to",
      },
      verdict: { type: "string", enum: [...RECEIPT_VERDICTS] },
      observed_pattern: {
        type: ["array", "null"],
        items: {
          type: "string",
          enum: [
            "payment_not_an_eip3009_authorization",
            "payto_sent_usdc_to_payer_within_lookback",
          ],
        },
      },
      checks: { type: "array", items: CHECK_SCHEMA },
      asset: ADDRESS_SCHEMA,
      block: { type: ["integer", "null"] },
      block_time: { type: ["string", "null"], format: "date-time" },
      confirmations_at_issue: { type: ["integer", "null"], minimum: 0 },
      payer: NULLABLE_ADDRESS_SCHEMA,
      amount_atomic: { type: ["string", "null"], pattern: "^[0-9]+$" },
      settlement: {
        type: ["object", "null"],
        properties: {
          authorization_used: { type: "boolean" },
          nonce: { type: ["string", "null"] },
          selector: { type: ["string", "null"] },
          relayer: NULLABLE_ADDRESS_SCHEMA,
        },
      },
      source: {
        type: "object",
        required: ["rpc", "head_block_at_issue"],
        properties: {
          rpc: { type: "string" },
          head_block_at_issue: { type: "integer" },
        },
      },
      does_not_prove: { type: "array", items: { type: "string" } },
      notice: { type: "string" },
    },
  };
}

export function receiptOutputSchema(): Record<string, unknown> {
  return {
    type: "object",
    required: ["receipt", "settlement"],
    properties: {
      receipt: {
        type: "object",
        required: ["format", "typ", "alg", "kid", "jwks_url", "jws", "payload"],
        properties: {
          format: { type: "string", const: "JWS" },
          typ: { type: "string", const: RECEIPT_TYP },
          alg: { type: "string", const: "EdDSA" },
          kid: { type: "string" },
          jwks_url: { type: "string" },
          jws: {
            type: "string",
            description:
              "Compact JWS (RFC 7515). Verify offline with jwks_url.",
          },
          payload: receiptPayloadSchema(),
        },
      },
      settlement: {
        type: "object",
        required: ["payer", "amountAtomic", "txHash", "trustless"],
        properties: {
          payer: ADDRESS_SCHEMA,
          amountAtomic: { type: "string", const: RECEIPT_AMOUNT_ATOMIC },
          txHash: { type: "string" },
          trustless: { type: "boolean" },
        },
      },
    },
  };
}

// ----------------------------------------------------------------- 402

export function receiptRequirement(
  resource: string,
  payTo: string
): PaymentRequirement {
  return {
    scheme: "exact",
    network: "base",
    maxAmountRequired: usdToAtomic(RECEIPT_PRICE_USD),
    resource,
    description: RECEIPT_DESCRIPTION,
    payTo,
    asset: BASE_USDC_ASSET,
    mimeType: "application/json",
    maxTimeoutSeconds: X402_MAX_TIMEOUT_SECONDS,
    extra: { ...BASE_USDC_EIP712 },
  };
}

export function receiptPaymentRequired(resource: string, payTo: string) {
  const input = {
    type: "http" as const,
    method: "POST" as const,
    bodyType: "json" as const,
    body: receiptInputExample(),
  };
  const v2 = {
    x402Version: 2 as const,
    error: "X-PAYMENT or PAYMENT-SIGNATURE header is required",
    resource: {
      url: resource,
      description: RECEIPT_DESCRIPTION,
      mimeType: "application/json" as const,
      serviceName: RECEIPT_SERVICE_NAME,
      tags: [...RECEIPT_TAGS],
    },
    accepts: [
      {
        scheme: "exact" as const,
        network: RECEIPT_NETWORK,
        amount: RECEIPT_AMOUNT_ATOMIC,
        asset: BASE_USDC_ASSET,
        payTo,
        maxTimeoutSeconds: X402_MAX_TIMEOUT_SECONDS,
        // Receipt settles only through CDP (Lane C), so it advertises CDP.
        extra: {
          ...BASE_USDC_EIP712,
          facilitator: RECEIPT_CDP_FACILITATOR_URL,
        },
      },
    ],
    extensions: {
      // Retention add-on advertised as an extension, not a second accepts[].
      ...retentionExtension(),
      bazaar: {
        info: {
          input,
          output: {
            type: "json" as const,
            example: {
              verdict: "settled",
              receipt: "<compact-jws>",
              kid: "mldsa87-prod-1",
              settled: true,
              trustless: true,
            },
          },
        },
        schema: {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          type: "object",
          required: ["input", "output"],
          additionalProperties: false,
          properties: {
            input: {
              type: "object",
              required: ["type", "method", "bodyType", "body"],
              additionalProperties: false,
              properties: {
                type: { const: "http" },
                method: { const: "POST" },
                bodyType: { const: "json" },
                body: {
                  type: "object",
                  required: ["txHash", "payTo", "signedAt", "signature"],
                  properties: {
                    txHash: { type: "string" },
                    payTo: { type: "string" },
                    signedAt: { type: "string", format: "date-time" },
                    signature: { type: "string" },
                  },
                },
              },
            },
            output: {
              type: "object",
              required: ["type", "example"],
              additionalProperties: false,
              properties: {
                type: { const: "json" },
                example: {
                  type: "object",
                  required: ["verdict", "receipt", "settled"],
                  properties: {
                    verdict: { type: "string" },
                    receipt: { type: "string" },
                    kid: { type: "string" },
                    settled: { type: "boolean" },
                    trustless: { type: "boolean" },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
  return {
    v2,
    headers: {
      // Compact: no outputSchema / extensions (they stay in the JSON body),
      // so Node fetch's 16 KiB header cap is never hit.
      "PAYMENT-REQUIRED": encodePaymentRequiredHeader(v2),
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE",
    },
  };
}

/** OpenAPI 3.1 path item merged into GET /openapi.json. */
export function receiptOpenApiPaths(): Record<string, unknown> {
  const paymentInfo = {
    protocols: [{ x402: {} }],
    price: {
      mode: "fixed",
      currency: "USD",
      amount: String(RECEIPT_PRICE_USD),
    },
    network: RECEIPT_NETWORK,
    amountAtomic: RECEIPT_AMOUNT_ATOMIC,
  };
  const errorBody = {
    type: "object",
    required: ["error"],
    properties: { error: { type: "string" }, settled: { type: "boolean" } },
  };
  const err = (description: string) => ({
    description,
    content: { "application/json": { schema: errorBody } },
  });
  const quote = {
    description:
      "Payment required (x402 v2). accepts[0].amount is 10000 atomic USDC on eip155:8453.",
    content: { "application/json": { schema: { type: "object" } } },
  };
  const dryRunParam = {
    name: "dry_run",
    in: "query",
    required: false,
    description:
      "true or 1: free rehearsal. Validates the body and the payTo ownership signature (POST) and returns the price; never reads the chain, settles or signs. An attached payment proof is ignored and stays unspent.",
    schema: { type: "boolean", default: false },
    example: true,
  };
  const dryRunOk = {
    description:
      "dry_run=true: free rehearsal (dryRun, charged:false, valid, errors, accepts). Nothing read, signed or charged.",
    content: { "application/json": { schema: { type: "object" } } },
  };
  return {
    [RECEIPT_PATH]: {
      get: {
        operationId: "x402ReceiptQuote",
        summary: "x402 payment receipt: price quote",
        security: [],
        parameters: [dryRunParam],
        responses: {
          "200": dryRunOk,
          "402": quote,
          "503": err(
            "receipt_signing_not_configured or payments_not_configured: no payment is requested"
          ),
        },
      },
      post: {
        operationId: "x402Receipt",
        summary: "Signed receipt for one Base USDC payment to your own payTo",
        description: RECEIPT_DESCRIPTION,
        "x-payment-info": paymentInfo,
        parameters: [dryRunParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: receiptInputSchema(),
              example: receiptInputExample(),
            },
          },
        },
        responses: {
          "200": {
            description:
              "Signed receipt (compact JWS) and settlement record; with dry_run=true a free rehearsal body instead.",
            content: {
              "application/json": {
                schema: receiptOutputSchema(),
                example: receiptOutputExample(),
              },
            },
          },
          "400": err("Malformed body. Refused before payment."),
          "402": quote,
          "403": err(
            "payto_ownership_not_proven or ownership_signature_expired. Refused before settlement; no payment is taken."
          ),
          "409": err("payment_proof_already_used"),
          "413": err("request_too_large"),
          "503": err(
            "receipt_signing_not_configured, payments_not_configured, receipt_cdp_not_configured, receipt_cdp_credentials_invalid, chain_read_unavailable or replay_store_unavailable. Refused before settlement."
          ),
        },
      },
    },
  };
}

// --------------------------------------------------------------- handler

async function readBoundedText(request: Request): Promise<string | null> {
  const claimed = request.headers.get("content-length");
  if (claimed && Number(claimed) > MAX_BODY_BYTES) return null;
  // Read incrementally so a streamed or unlabeled body is never fully buffered.
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

// ------------------------------------------------- CDP facilitator (Lane C)
//
// Coinbase CDP Bazaar indexes a resource only after a settle that goes through
// the CDP facilitator and whose paymentPayload carries extensions.bazaar.
// Receipt settlement therefore goes to CDP directly, with its own URL and its
// own credentials. The shared X402_FACILITATOR_URL (and the PayAI keys) used by
// the other x402 routes are not read or changed here.
//
// Fail closed: if CDP_API_KEY_ID / CDP_API_KEY_SECRET are not bound, the paid
// request answers 503 receipt_cdp_not_configured, and if the bound CDP secret
// cannot be imported as a signing key it answers 503
// receipt_cdp_credentials_invalid. Both happen BEFORE any replay claim, chain
// read or settle. There is no fallback to PayAI or to dev-mode settlement.

export const RECEIPT_CDP_FACILITATOR_URL =
  "https://api.cdp.coinbase.com/platform/v2/x402";
/** F1054-5: a hung CDP call is aborted; the result is 402 and the marker released. */
export const RECEIPT_CDP_TIMEOUT_MS = 15000;

function cdpB64url(data: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < data.byteLength; i++)
    binary += String.fromCharCode(data[i]);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function cdpB64Decode(s: string): Uint8Array<ArrayBuffer> {
  const raw = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function pemBody(pem: string): Uint8Array<ArrayBuffer> {
  return cdpB64Decode(
    pem
      .replace(/-----BEGIN [^-]+-----/, "")
      .replace(/-----END [^-]+-----/, "")
      .replace(/\s+/g, "")
  );
}

function cdpConcat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

type CdpKey = { alg: "EdDSA" | "ES256"; key: CryptoKey };

/**
 * CDP API key secrets are either an Ed25519 key (base64 of the 32-byte seed or
 * the 64-byte seed+public key) or an EC P-256 key in PEM (PKCS#8 or SEC1).
 */
async function importCdpKey(secret: string): Promise<CdpKey> {
  const subtle = crypto.subtle;
  if (secret.includes("BEGIN")) {
    let der = pemBody(secret);
    if (/BEGIN EC PRIVATE KEY/.test(secret)) {
      // Wrap SEC1 ECPrivateKey in a PKCS#8 PrivateKeyInfo for P-256.
      const algId = Uint8Array.from([
        0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06,
        0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07,
      ]);
      const inner = cdpConcat(
        algId,
        Uint8Array.from([0x04, der.byteLength]),
        der
      );
      // SEC1 keys with a public key are > 127 bytes: use long-form length.
      const content = cdpConcat(Uint8Array.from([0x02, 0x01, 0x00]), inner);
      const len =
        content.byteLength < 128
          ? Uint8Array.from([content.byteLength])
          : Uint8Array.from([0x81, content.byteLength]);
      if (content.byteLength > 255) throw new Error("cdp_secret_format");
      der = cdpConcat(Uint8Array.from([0x30]), len, content);
    }
    const key = await subtle.importKey(
      "pkcs8",
      der,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"]
    );
    return { alg: "ES256", key };
  }
  const raw = cdpB64Decode(secret);
  if (raw.byteLength !== 32 && raw.byteLength !== 64)
    throw new Error("cdp_secret_format");
  const pkcs8 = cdpConcat(
    Uint8Array.from([
      0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70,
      0x04, 0x22, 0x04, 0x20,
    ]),
    raw.subarray(0, 32)
  );
  const key = await subtle.importKey(
    "pkcs8",
    pkcs8,
    { name: "Ed25519" },
    false,
    ["sign"]
  );
  return { alg: "EdDSA", key };
}

export function receiptCdpCredentials(
  env: Pick<ReceiptEnv, "CDP_API_KEY_ID" | "CDP_API_KEY_SECRET">
): { keyId: string; secret: string } | null {
  const keyId = (env.CDP_API_KEY_ID || "").trim();
  const secret = (env.CDP_API_KEY_SECRET || "").trim().replace(/\\n/g, "\n");
  return keyId && secret ? { keyId, secret } : null;
}

/**
 * Bearer JWT for one CDP request. The method and URL are bound into the token
 * (`uris`), with a fresh nonce per call. Same shape as the CDP JWT already
 * used by the Signal server (agentz-dex-terminal src/x402.mjs).
 */
export async function receiptCdpAuthorization(
  method: string,
  url: string,
  creds: { keyId: string; secret: string },
  nowSeconds: number = Math.floor(Date.now() / 1000)
): Promise<string> {
  const { alg, key } = await importCdpKey(creds.secret);
  const target = new URL(url);
  const nonce = new Uint8Array(16);
  crypto.getRandomValues(nonce);
  const enc = new TextEncoder();
  const header = cdpB64url(
    enc.encode(
      JSON.stringify({
        alg,
        kid: creds.keyId,
        typ: "JWT",
        nonce: Array.from(nonce, b => b.toString(16).padStart(2, "0")).join(""),
      })
    )
  );
  const payload = cdpB64url(
    enc.encode(
      JSON.stringify({
        sub: creds.keyId,
        iss: "cdp",
        nbf: nowSeconds,
        exp: nowSeconds + 120,
        uris: [`${method.toUpperCase()} ${target.host}${target.pathname}`],
      })
    )
  );
  const message = `${header}.${payload}`;
  const sig = await crypto.subtle.sign(
    alg === "ES256" ? { name: "ECDSA", hash: "SHA-256" } : { name: "Ed25519" },
    key,
    enc.encode(message)
  );
  return `Bearer ${message}.${cdpB64url(new Uint8Array(sig))}`;
}

/** Server-owned Bazaar discovery declaration (same object as the 402 quote). */
export function receiptBazaarExtension(
  resource: string,
  payTo: string
): Record<string, unknown> {
  return receiptPaymentRequired(resource, payTo).v2.extensions.bazaar as Record<
    string,
    unknown
  >;
}

/**
 * Build the CDP /settle body. Always x402 v2. The server attaches its own
 * resource descriptor and extensions.bazaar; a client-supplied
 * extensions.bazaar or resource descriptor never replaces them. Other client
 * extensions are kept.
 */
export function receiptCdpSettleBody(
  proofHeader: string,
  resource: string,
  payTo: string
): Record<string, unknown> | null {
  const decoded = decodeFacilitatorPaymentPayload(proofHeader);
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded))
    return null;
  const raw = { ...(decoded as Record<string, unknown>) };
  const clientExt =
    raw.extensions &&
    typeof raw.extensions === "object" &&
    !Array.isArray(raw.extensions)
      ? { ...(raw.extensions as Record<string, unknown>) }
      : {};
  const quote = receiptPaymentRequired(resource, payTo).v2;
  const bazaar = quote.extensions.bazaar as { info: unknown };
  const paymentPayload: Record<string, unknown> = {
    ...raw,
    x402Version: 2,
    resource: { ...quote.resource },
    extensions: { ...clientExt, bazaar: quote.extensions.bazaar },
  };
  if (paymentPayload.accepted && typeof paymentPayload.accepted === "object") {
    const accepted: Record<string, unknown> = {
      ...(paymentPayload.accepted as Record<string, unknown>),
      network: RECEIPT_NETWORK,
    };
    // extra.facilitator is advertising only; keep `accepted` equal to the
    // paymentRequirements CDP receives (which never carried it).
    if (
      accepted.extra &&
      typeof accepted.extra === "object" &&
      !Array.isArray(accepted.extra)
    ) {
      const { facilitator: _f, ...extra } = accepted.extra as Record<
        string,
        unknown
      >;
      void _f;
      accepted.extra = extra;
    }
    paymentPayload.accepted = accepted;
  } else {
    // F1054-2: a v1 client payload has no `accepted`. Build it from the
    // server requirement so the v2 payload CDP receives is complete.
    paymentPayload.accepted = {
      scheme: "exact",
      network: RECEIPT_NETWORK,
      amount: RECEIPT_AMOUNT_ATOMIC,
      asset: BASE_USDC_ASSET,
      payTo,
      maxTimeoutSeconds: X402_MAX_TIMEOUT_SECONDS,
      extra: { ...BASE_USDC_EIP712 },
    };
  }
  // v2 paymentPayload carries scheme/network inside `accepted`, not at the
  // top level; drop the v1 top-level fields (e.g. network "base").
  delete paymentPayload.scheme;
  delete paymentPayload.network;
  return {
    x402Version: 2,
    paymentPayload,
    paymentRequirements: {
      scheme: "exact",
      network: RECEIPT_NETWORK,
      amount: RECEIPT_AMOUNT_ATOMIC,
      asset: BASE_USDC_ASSET,
      payTo,
      maxTimeoutSeconds: X402_MAX_TIMEOUT_SECONDS,
      extra: { ...BASE_USDC_EIP712 },
      // Missing schema field: the sibling v1 settle requirement carries
      // outputSchema = bazaar.info (buildPaymentRequired); Receipt did not.
      outputSchema: bazaar.info,
    },
  };
}

export async function settleReceiptViaCdp(
  proofHeader: string,
  env: ReceiptEnv,
  resource: string,
  payTo: string,
  fetchImpl: typeof fetch = fetch
): Promise<SettlementResult> {
  const creds = receiptCdpCredentials(env);
  if (!creds)
    return {
      settled: false,
      trustless: true,
      reason: "receipt_cdp_not_configured",
    };
  const body = receiptCdpSettleBody(proofHeader, resource, payTo);
  if (!body)
    return {
      settled: false,
      trustless: true,
      reason: "invalid_payment_payload",
    };
  const url = `${RECEIPT_CDP_FACILITATOR_URL}/settle`;
  let authorization: string;
  try {
    authorization = await receiptCdpAuthorization("POST", url, creds);
  } catch {
    return {
      settled: false,
      trustless: true,
      reason: "receipt_cdp_credentials_invalid",
    };
  }
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: authorization,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(RECEIPT_CDP_TIMEOUT_MS),
    });
    if (!res.ok)
      return {
        settled: false,
        trustless: true,
        reason: `facilitator_http_${res.status}${await facilitatorErrorSuffix(res)}`,
      };
    const j = (await res.json()) as {
      success?: boolean;
      txHash?: string;
      transaction?: string;
      errorReason?: string;
      error?: string;
    };
    const txHash = j.transaction ?? j.txHash;
    // CDP settlement_pending (or success without a transaction) is not paid.
    if (
      j.success &&
      typeof txHash === "string" &&
      /^0x[0-9a-fA-F]{64}$/.test(txHash)
    )
      return { settled: true, trustless: true, txHash };
    return {
      settled: false,
      trustless: true,
      reason: j.errorReason ?? j.error ?? "settle_failed",
    };
  } catch (err) {
    return {
      settled: false,
      trustless: true,
      reason: err instanceof Error ? err.message : "settle_error",
    };
  }
}

function hydrateSettleEnv(env: ReceiptEnv | undefined): void {
  const keys = [
    "X402_FACILITATOR_URL",
    "PAYAI_API_KEY_ID",
    "PAYAI_API_KEY_SECRET",
  ] as const;
  for (const k of keys) {
    const v = env?.[k];
    if (v && !process.env[k]) process.env[k] = v;
  }
}

/**
 * EXPERIMENTAL: additive post-quantum co-signatures over the final JWS.
 * Runs after settlement and after the Ed25519 signature, so it can never
 * change the price, the verdict, or the authoritative JWS. Fail-quiet.
 */
export async function receiptPqSignatures(
  jws: string,
  opts: ReceiptOptions
): Promise<PqSignatureEntry[] | null> {
  if (!opts.pqCoSign) return null;
  if (opts.requirePq) {
    const entries = await opts.pqCoSign(jws);
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new Error("receipt_pq_cosign_failed");
    }
    return entries;
  }
  try {
    const entries = await opts.pqCoSign(jws);
    return Array.isArray(entries) && entries.length > 0 ? entries : null;
  } catch {
    return null;
  }
}

/**
 * Body for ?dry_run=true. Price and accepts are the unpaid quote's, unchanged.
 * `valid` is true only when the body parses and the ownership signature is
 * from payTo and fresh; the paid call still reads the chain for the verdict.
 */
export function receiptDryRunBody(
  quoteV2: { accepts: unknown },
  parsed: ParsedReceiptRequest | null,
  ownership: OwnershipCheck | null,
  flags: { paymentProofIgnored?: boolean } = {}
): Record<string, unknown> {
  const errors =
    parsed === null
      ? []
      : parsed.kind === "invalid"
        ? parsed.errors
        : parsed.kind === "empty"
          ? ["body is required: {payTo, tx, issuedAt, signature}"]
          : ownership && !ownership.ok
            ? [ownership.error]
            : [];
  return {
    dryRun: true,
    charged: false,
    settled: false,
    chainRead: false,
    path: RECEIPT_PATH,
    priceUsd: RECEIPT_PRICE_USD,
    priceAtomic: RECEIPT_AMOUNT_ATOMIC,
    network: RECEIPT_NETWORK,
    ...(parsed === null ? {} : { valid: errors.length === 0, errors }),
    ...(flags.paymentProofIgnored ? { paymentProofIgnored: true } : {}),
    input: { example: receiptInputExample(), schema: receiptInputSchema() },
    signMessage: {
      method: "personal_sign by payTo, within the signature max age",
      template: receiptRequestMessage({
        payTo: "<payTo, lowercase>",
        tx: "<tx, lowercase>",
        issuedAt: "<issuedAt>",
      }),
    },
    accepts: quoteV2.accepts,
    next: "Send the same POST without dry_run. Unpaid, it answers HTTP 402 with this price; retry with X-PAYMENT or PAYMENT-SIGNATURE to get the signed receipt.",
  };
}

export async function tryHandleX402Receipt(
  request: Request,
  env: ReceiptEnv = {},
  opts: ReceiptOptions = {}
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!isReceiptPath(url.pathname)) return null;
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "POST" && method !== "HEAD") {
    return json(405, { error: "method not allowed" });
  }

  // Fail closed before any quote: never ask for money we cannot sign for.
  const revokedKeyIds = opts.revokedKeyIds ?? resolveRevokedKeyIds(env);
  const requirePq = opts.requirePq ?? isReceiptPqRequired(env);
  const signer = await loadReceiptSigner(env);
  if (!signer.ok) {
    return json(503, {
      error: "receipt_signing_not_configured",
      reason: signer.reason,
      settled: false,
    });
  }
  if (revokedKeyIds.includes(signer.signer.kid)) {
    return json(503, {
      error: "receipt_signing_key_revoked",
      kid: signer.signer.kid,
      settled: false,
    });
  }
  if (requirePq) {
    const pqReadiness = getMlDsa87Readiness(env, revokedKeyIds);
    if (!pqReadiness.quantum_safe) {
      return json(503, {
        error: "receipt_pq_not_configured",
        reason: pqReadiness.reason ?? "ML-DSA-87 unavailable or revoked",
        settled: false,
      });
    }
  }
  const payTo = (env.X402_PAY_TO || "").trim();
  if (!EVM_ADDRESS_RE.test(payTo)) {
    return json(503, { error: "payments_not_configured", settled: false });
  }
  const resource = `${url.origin}${RECEIPT_PATH}`;
  const quote = receiptPaymentRequired(resource, payTo);

  if (method === "HEAD") {
    return new Response(null, {
      status: 402,
      headers: { ...JSON_HEADERS, ...quote.headers },
    });
  }
  const dry = url.searchParams.get("dry_run");
  const isDry = dry === "true" || dry === "1";
  if (method === "GET") {
    if (isDry) return json(200, receiptDryRunBody(quote.v2, null, null));
    return json(402, quote.v2, quote.headers);
  }

  const text = await readBoundedText(request);
  if (text === null) return json(413, { error: "request_too_large" });
  let body: unknown = {};
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      return json(400, { error: "invalid_json" });
    }
  }
  const parsed = parseReceiptRequest(body);
  if (isDry) {
    // Free rehearsal: validate the body and the payTo ownership signature
    // (local crypto only). Never reads the chain, claims a replay key,
    // settles or signs; an attached payment proof is ignored and unspent.
    const ownership =
      parsed.kind === "ok"
        ? checkPayToOwnership(parsed.request, opts.now ?? new Date())
        : null;
    return json(200, receiptDryRunBody(quote.v2, parsed, ownership, {
      paymentProofIgnored: Boolean(
        readPaymentProofHeader(n => request.headers.get(n))
      ),
    }));
  }
  const proofHeader = readPaymentProofHeader(n => request.headers.get(n));

  if (!proofHeader) {
    if (parsed.kind === "invalid") {
      return json(400, { error: "invalid_request", details: parsed.errors });
    }
    // Unpaid: quote only. No chain read or signature work for free.
    return json(402, quote.v2, quote.headers);
  }

  // Fail closed before any replay claim, chain read or settle: without CDP
  // credentials Receipt cannot settle through CDP, and it never falls back to
  // PayAI or dev mode. The unpaid 402 quote is still served.
  if (!opts.settle) {
    const cdpCreds = receiptCdpCredentials(env);
    if (!cdpCreds) {
      return json(503, { error: "receipt_cdp_not_configured", settled: false });
    }
    // F1054-4: a malformed CDP secret also fails closed before the replay
    // claim and chain read.
    try {
      await importCdpKey(cdpCreds.secret);
    } catch {
      return json(503, {
        error: "receipt_cdp_credentials_invalid",
        settled: false,
      });
    }
  }
  hydrateSettleEnv(env);
  const requirement = receiptRequirement(resource, payTo);
  const proof = parsePaymentHeader(proofHeader);
  if (!proof)
    return json(
      402,
      { ...quote.v2, error: "invalid_payment_header" },
      quote.headers
    );
  const checked = verifyPaymentProof(proof, requirement);
  if (!checked.valid) {
    return json(
      402,
      {
        ...quote.v2,
        error: `payment_${(checked.reason || "invalid").replace(/\s+/g, "_")}`,
      },
      quote.headers
    );
  }
  const now = opts.now ?? new Date();
  const validity = validityRefusal(proofHeader, now.getTime());
  if (validity) return json(validity.status, validity.body);

  if (parsed.kind !== "ok") {
    return json(400, {
      error: "invalid_request",
      details: parsed.kind === "invalid" ? parsed.errors : ["body is required"],
      settled: false,
    });
  }
  const ownership = checkPayToOwnership(parsed.request, now);
  if (!ownership.ok) {
    return json(ownership.status, { error: ownership.error, settled: false });
  }

  const rpcUrl = receiptRpcUrl(env.RECEIPT_RPC_URL);
  const logsRpcUrl = receiptLogsRpcUrl(env.RECEIPT_LOGS_RPC_URL);
  const fallbackUrls = receiptRpcFallbackUrls(
    env.RECEIPT_RPC_FALLBACK_URLS,
    rpcUrl ?? undefined
  );
  if (!rpcUrl || !logsRpcUrl || fallbackUrls === null)
    return json(503, { error: "chain_read_unavailable", settled: false });

  const store =
    opts.replayStore !== undefined
      ? opts.replayStore
      : scopedReplayStore(env.X402_REPLAY_KV, "authichain-com");
  const keys = replayKeys(proofHeader, proof);
  const claim = await claimReplay(store, keys);
  if (claim) return json(claim.status, claim.body);

  const fetchImpl = opts.fetchImpl ?? fetch;
  // CD-35 follow-up: retry the WHOLE read on the next RPC (never per call, so
  // receipt/tx/block/head/chainId always come from one provider). Only a
  // ChainReadError moves on; "not found" is a valid result, not a failure.
  const rpcAttempts = [rpcUrl, ...fallbackUrls];
  let facts: ChainFacts | undefined;
  let usedRpcUrl = rpcUrl;
  for (let i = 0; i < rpcAttempts.length; i++) {
    try {
      facts = await readChainFacts({
        rpcUrl: rpcAttempts[i],
        logsRpcUrl,
        fetchImpl,
        tx: parsed.request.tx,
        payTo: parsed.request.payTo,
        lookbackBlocks: receiptLookbackBlocks(env.RECEIPT_LOOKBACK_BLOCKS),
      });
      usedRpcUrl = rpcAttempts[i];
      break;
    } catch (e) {
      const last = i === rpcAttempts.length - 1;
      const retryable = e instanceof ChainReadError;
      logChainReadError(
        e,
        last || !retryable
          ? "all_failed"
          : i === 0
            ? "primary_failed"
            : "fallback_failed"
      );
      if (last || !retryable) break;
    }
  }
  if (!facts) {
    await releaseReplay(store, keys);
    return json(503, { error: "chain_read_unavailable", settled: false });
  }
  const verdict = receiptVerdict(facts);
  const payload = await buildReceiptPayload({
    request: parsed.request,
    facts,
    verdict,
    rpcUrl: usedRpcUrl,
    now,
  });

  // Lane C: Receipt settles through the Coinbase CDP facilitator (Bazaar
  // indexing), never through the shared X402_FACILITATOR_URL / PayAI path.
  const settle = opts.settle ?? settlePayment;
  const settlement = opts.settle
    ? await settle(proofHeader, requirement)
    : await settleReceiptViaCdp(
        proofHeader,
        env,
        resource,
        payTo,
        opts.cdpFetch ?? fetch
      );
  if (
    !settlement.settled ||
    (!settlement.trustless && !nonTrustlessAllowed())
  ) {
    await releaseReplay(store, keys);
    return json(
      402,
      {
        ...quote.v2,
        error: "settlement_failed",
        reason: settlement.reason ?? "not_trustless",
        settled: false,
      },
      quote.headers
    );
  }
  await rememberSettledProof(store, keys, {
    txHash: settlement.txHash ?? null,
  });

  const jws = await signer.signer.sign(payload);
  const mlDsa87Signature = signReceiptWithMlDsa87(env, jws, revokedKeyIds);
  if (requirePq && !mlDsa87Signature) {
    return json(503, {
      error: "receipt_pq_signing_failed",
      settled: true,
    });
  }
  let pqSignatures: PqSignatureEntry[] | null;
  try {
    pqSignatures = await receiptPqSignatures(jws, { ...opts, requirePq });
  } catch {
    return json(503, {
      error: "receipt_pq_cosign_failed",
      settled: true,
    });
  }
  return json(
    200,
    {
      receipt: {
        format: "JWS",
        typ: RECEIPT_TYP,
        alg: "EdDSA",
        kid: signer.signer.kid,
        jwks_url: signer.signer.jwksUrl,
        jws,
        ...(mlDsa87Signature ? { mldsa87_signature: mlDsa87Signature } : {}),
        ...(pqSignatures ? { pq_signatures: pqSignatures } : {}),
        payload,
      },
      settlement: {
        payer: checked.payer,
        amountAtomic: RECEIPT_AMOUNT_ATOMIC,
        txHash: settlement.txHash ?? "",
        trustless: settlement.trustless,
      },
    },
    paymentResponseHeaders({
      success: true,
      transaction: settlement.txHash ?? null,
      network: RECEIPT_NETWORK,
      payer: checked.payer,
    })
  );
}
