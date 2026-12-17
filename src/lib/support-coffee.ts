/**
 * AuthiChain Proof-of-Support (Coffee) — zero platform-cut tip rail.
 *
 * Dual path on https://authichain.com/coffee:
 *   GET  Accept: text/html  → HTML 1-tap fiat
 *   GET  Accept: application/json | ?rail=x402 → HTTP 402 Base USDC
 *     challenge (eip155:8453 to the published payTo). Automated x402
 *     facilitator settlement / receipt minting is not wired on /coffee yet.
 *   POST /api/coffee/checkout → Stripe Checkout Session only.
 *     Missing credentials or Stripe errors fail closed; no static-price fallback.
 *
 * Compliance: AuthiChain is an operating brand of Zachary Kietzman, sole
 * proprietor. Never an Inc. corporate entity. Never 501(c)(3) / tax-deductible.
 * Ed25519 Proof-of-Coffee JWS receipts and the "Thanks for the coffee" state
 * mint only after Stripe payment_status === "paid" && status === "complete"
 * && metadata.kind === "coffee_support". Live signing requires a valid
 * COFFEE_RECEIPT_PRIVATE_JWK — never fall back to the sample key. Unset or
 * invalid key still flips Thanks for the coffee (fail closed on JWS).
 *
 * protocol/samples/coffee-receipt-demo.jwks.json is the SAMPLE public key
 * only. The matching private scalar was discarded after pre-signing
 * coffee-receipt-demo.receipt.json. Do not add it to /.well-known/jwks.json.
 */
import {
  applyHostedCheckoutRecovery,
  hostedCheckoutRecoveryParams,
} from "./checkout-recovery";
import { checkoutReturnOrigin } from "./checkout-gate";
import { CHECKOUT_REDIRECT_HEADERS } from "./checkout-email";
import {
  BASE_USDC_ASSET,
  X402_PUBLISHED_PAY_TO,
  encodeX402HeaderJson,
} from "./x402";
import sampleCoffeeJwksJson from "../../protocol/samples/coffee-receipt-demo.jwks.json";
import sampleCoffeeReceiptJson from "../../protocol/samples/coffee-receipt-demo.receipt.json";

export const COFFEE_UNIT_CENTS = 500;
export const COFFEE_PRESETS = Object.freeze([1, 3, 5] as const);
export const MIN_SUPPORT_CENTS = 300;
export const MAX_SUPPORT_CENTS = 50000;
export const HANDLE_MAX = 40;
export const MESSAGE_MAX = 140;

export const NON_TAX_DEDUCTIBLE_DISCLOSURE =
  "Voluntary commercial support for AuthiChain software development (Zachary Kietzman, sole proprietor). Not a charitable donation and not tax-deductible; confers no equity, tokens, credits, or SLA.";

export const SUPPORT_SKU = "proof_of_support_coffee";
export const SUPPORT_KIND = "coffee_support";
export const SUPPORT_PRODUCT_NAME = "Buy AuthiChain a Coffee";
export const RECEIPT_TYPE = "authichain.proof_of_coffee.v1";

/** Live Stripe product on acct_1SXIyEGqTruSqV8T. */
export const COFFEE_PRODUCT_ID = "prod_VZzV7sMrcp0RPu";
/** Live custom-amount Price ($5 preset, $3–$500 bounds). */
export const COFFEE_PRICE_ID = "price_1UYpWwGqTruSqV8Te1I5kliJ";
export const COFFEE_PATH = "/coffee";
export const COFFEE_CHECKOUT_PATH = "/api/coffee/checkout";
export const COFFEE_JWKS_PATH = "/coffee/jwks.json";
export const COFFEE_SAMPLE_RECEIPT_PATH = "/coffee/sample-receipt.json";
export const COFFEE_RECEIPT_PATH = "/api/coffee/receipt";
export const COFFEE_ORIGIN = "https://authichain.com";
export const COFFEE_CANONICAL = `${COFFEE_ORIGIN}${COFFEE_PATH}`;

export const THANKS_COPY = "Thanks for the coffee";
export const THANKS_BADGE = "Thanks for the coffee ☕";
export const BUY_ANOTHER_COPY = "Buy another coffee";
export const BUY_HEADING = "Buy AuthiChain a coffee";
export const FREE_PREVIEW_V1 = "FREE-PREVIEW-V1";
export const RECEIPT_KEY_UNBOUND_COPY =
  "Payment verified — signed receipt key not yet bound on this edge node";

/** Non-PII returning-supporter flag. HttpOnly=false so widgets can read it. */
export const COFFEE_THANKS_COOKIE = "ac_coffee_thanks";
export const COFFEE_THANKS_STORAGE_KEY = "ac_coffee_thanks";

export const SAMPLE_COFFEE_JWKS = sampleCoffeeJwksJson as {
  keys: CoffeeJwk[];
};
export const SAMPLE_COFFEE_RECEIPT = sampleCoffeeReceiptJson as {
  sampleOnly: true;
  signer: { kind: "bundled_sample_ed25519"; kid: string; note: string };
  record: ProofOfCoffeeRecord;
  jws: string;
  jwks: { keys: CoffeeJwk[] };
};
export const SAMPLE_COFFEE_PUBLIC_JWK = SAMPLE_COFFEE_JWKS.keys[0] as CoffeeJwk;
export const SAMPLE_COFFEE_KID = String(
  SAMPLE_COFFEE_PUBLIC_JWK?.kid || "support-receipt-sample"
);

/** Public half of the live receipt key CF Deploy binds as COFFEE_RECEIPT_PRIVATE_JWK. */
export const LIVE_COFFEE_RECEIPT_PUBLIC_JWK: CoffeeJwk = {
  crv: "Ed25519",
  x: "wrT2tuJ_wS0e5CuLy2Rc5xalX4PszE6PfprHc6WqZn8",
  kty: "OKP",
  kid: "coffee-receipt-live-d5f45f56b842581f",
  alg: "EdDSA",
  use: "sig",
};
export const LIVE_COFFEE_RECEIPT_KID = LIVE_COFFEE_RECEIPT_PUBLIC_JWK.kid!;

export const COFFEE_PROMISES = Object.freeze({
  equity: false,
  tokens: false,
  sla: false,
  productEntitlement: false,
  taxDeductible: false,
  charity: false,
});

const URL_RE =
  /(?:https?:\/\/|www\.|[a-z0-9-]+\.(?:com|io|net|org|xyz|co|ai|app|dev|gg|me|info|biz)\b)/gi;
const HANDLE_SAFE = /[^a-zA-Z0-9_\-.\s@]/g;
const WHITESPACE = /\s+/g;

export type CoffeeJwk = {
  kty: string;
  crv: string;
  x: string;
  kid?: string;
  use?: string;
  alg?: string;
  d?: string;
};

export type CoffeePrivateJwk = CoffeeJwk & {
  d: string;
  purpose?: string;
};

export type CoffeeEnv = {
  STRIPE_SECRET_KEY?: string;
  COFFEE_RECEIPT_PRIVATE_JWK?: string;
  COFFEE_RECEIPTS?: DurableObjectNamespace;
};

export type SupportAmount =
  | { ok: true; cents: number; units: number | null; label: string }
  | { ok: false; error: string };

export type CoffeePageMode = "buy" | "paid_thanks" | "returning_thanks";

export type CoffeeThanksFlag = { receiptId: string; ts: number };

const JSON_HEADERS = {
  "Cache-Control": "private, no-store",
  "CDN-Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
};

export function stripUrls(value: unknown): string {
  return String(value ?? "")
    .replace(URL_RE, "")
    .replace(WHITESPACE, " ")
    .trim();
}

export function sanitizeSupporterFields(
  input: { handle?: unknown; message?: unknown } = {}
): { handle: string | null; message: string | null } {
  const handle = stripUrls(input.handle)
    .replace(HANDLE_SAFE, "")
    .trim()
    .slice(0, HANDLE_MAX);
  const message = stripUrls(input.message).slice(0, MESSAGE_MAX);
  return {
    handle: handle || null,
    message: message || null,
  };
}

export function resolveSupportAmount(
  input: {
    units?: unknown;
    customUsd?: unknown;
    customCents?: unknown;
    amount_cents?: unknown;
    amountCents?: unknown;
  } = {}
): SupportAmount {
  const unitsRaw = input.units;
  const customCentsRaw =
    input.customCents ?? input.amount_cents ?? input.amountCents;
  const customUsdRaw = input.customUsd;

  if (unitsRaw !== undefined && unitsRaw !== null && unitsRaw !== "") {
    const units = Number(unitsRaw);
    if (
      !Number.isInteger(units) ||
      !(COFFEE_PRESETS as readonly number[]).includes(units)
    ) {
      return {
        ok: false,
        error: `units must be one of ${COFFEE_PRESETS.join(", ")}`,
      };
    }
    const cents = units * COFFEE_UNIT_CENTS;
    return {
      ok: true,
      cents,
      units,
      label: `${units}× coffee ($${(cents / 100).toFixed(2)})`,
    };
  }

  let cents: number | null = null;
  const centsInput = customCentsRaw;
  if (centsInput !== undefined && centsInput !== null && centsInput !== "") {
    cents = Number(centsInput);
  } else if (
    customUsdRaw !== undefined &&
    customUsdRaw !== null &&
    customUsdRaw !== ""
  ) {
    const usd = Number(customUsdRaw);
    if (!Number.isFinite(usd)) {
      return { ok: false, error: "customUsd must be a finite number" };
    }
    cents = Math.round(usd * 100);
  } else {
    return {
      ok: false,
      error: "Provide units (1|3|5) or customUsd / customCents",
    };
  }

  if (!Number.isInteger(cents)) {
    return { ok: false, error: "amount must resolve to whole cents" };
  }
  if (cents < MIN_SUPPORT_CENTS) {
    return {
      ok: false,
      error: `minimum support is $${(MIN_SUPPORT_CENTS / 100).toFixed(2)}`,
    };
  }
  if (cents > MAX_SUPPORT_CENTS) {
    return {
      ok: false,
      error: `maximum support is $${(MAX_SUPPORT_CENTS / 100).toFixed(2)}`,
    };
  }

  return {
    ok: true,
    cents,
    units: null,
    label: `custom ($${(cents / 100).toFixed(2)})`,
  };
}

export function negotiateSupportRail(
  input: { accept?: string | null; rail?: string | null } = {}
): "html" | "x402" {
  const rail = String(input.rail ?? "")
    .trim()
    .toLowerCase();
  if (rail === "x402" || rail === "agent" || rail === "usdc") return "x402";
  const accept = String(input.accept ?? "").toLowerCase();
  if (
    accept.includes("application/json") ||
    accept.includes("application/x402") ||
    accept.includes("application/payment-required")
  ) {
    return "x402";
  }
  return "html";
}

export function centsToUsdcAtomic(cents: number): string {
  if (!Number.isInteger(cents) || cents < 0) {
    throw new Error("cents must be a non-negative integer");
  }
  return String(BigInt(cents) * 10000n);
}

export function buildStripeCheckoutPayload(
  opts: {
    units?: unknown;
    customUsd?: unknown;
    customCents?: unknown;
    amount_cents?: unknown;
    handle?: unknown;
    message?: unknown;
    origin?: string;
    brand?: string;
    publicAcknowledgement?: unknown;
  } = {}
):
  | { ok: false; error: string }
  | {
      ok: true;
      amount: Extract<SupportAmount, { ok: true }>;
      fields: { handle: string | null; message: string | null };
      disclosure: string;
      session: Record<string, unknown>;
    } {
  const amount = resolveSupportAmount(opts);
  if (!amount.ok) return { ok: false, error: amount.error };

  const publicAcknowledgement =
    opts.publicAcknowledgement === true ||
    opts.publicAcknowledgement === "true" ||
    opts.publicAcknowledgement === "on";
  const fields = publicAcknowledgement
    ? sanitizeSupporterFields(opts)
    : { handle: null, message: null };
  const origin = String(opts.origin || COFFEE_ORIGIN)
    .replace(/\/$/, "")
    .replace(/\/coffee$/i, "");
  const brand = String(opts.brand || "authichain").slice(0, 32);
  const recovery = hostedCheckoutRecoveryParams("payment");

  const session = {
    mode: "payment" as const,
    submit_type: "pay" as const,
    billing_address_collection: "auto" as const,
    ...recovery,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: amount.cents,
          product_data: {
            name: SUPPORT_PRODUCT_NAME,
            description: NON_TAX_DEDUCTIBLE_DISCLOSURE,
            metadata: {
              sku: SUPPORT_SKU,
              kind: SUPPORT_KIND,
              coffee_unit_cents: String(COFFEE_UNIT_CENTS),
              units: amount.units === null ? "custom" : String(amount.units),
              stripe_product_id: COFFEE_PRODUCT_ID,
            },
          },
        },
      },
    ],
    success_url: `${origin}/api/coffee/return?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}${COFFEE_PATH}`,
    metadata: {
      sku: SUPPORT_SKU,
      kind: SUPPORT_KIND,
      brand,
      rail: "fiat",
      amount_cents: String(amount.cents),
      units: amount.units === null ? "custom" : String(amount.units),
      non_tax_deductible: "true",
      stripe_product_id: COFFEE_PRODUCT_ID,
      stripe_price_id: COFFEE_PRICE_ID,
      supporter_details_consent: publicAcknowledgement ? "true" : "false",
      ...(fields.handle ? { supporter_handle: fields.handle } : {}),
      ...(fields.message ? { supporter_message: fields.message } : {}),
      disclosure: "commercial_tip_not_charity",
    },
    payment_intent_data: {
      description: `AuthiChain Proof-of-Support — ${amount.label}`,
      metadata: {
        sku: SUPPORT_SKU,
        kind: SUPPORT_KIND,
        brand,
        amount_cents: String(amount.cents),
        non_tax_deductible: "true",
      },
      statement_descriptor_suffix: "SUPPORT",
    },
    custom_text: {
      submit: {
        message: NON_TAX_DEDUCTIBLE_DISCLOSURE,
      },
    },
  };

  return {
    ok: true,
    amount,
    fields,
    disclosure: NON_TAX_DEDUCTIBLE_DISCLOSURE,
    session,
  };
}

export function buildX402SupportChallenge(
  opts: {
    units?: unknown;
    customUsd?: unknown;
    customCents?: unknown;
    amount_cents?: unknown;
    origin?: string;
    resource?: string;
    payTo?: string;
  } = {}
):
  | { ok: false; error: string }
  | {
      ok: true;
      status: 402;
      amount: Extract<SupportAmount, { ok: true }>;
      payTo: string;
      asset: string;
      network: string;
      body: Record<string, unknown>;
      v2: Record<string, unknown>;
      headers: Record<string, string>;
      disclosure: string;
    } {
  const hasAmount =
    opts.units != null && opts.units !== ""
      ? true
      : opts.customUsd != null && opts.customUsd !== ""
        ? true
        : opts.customCents != null && opts.customCents !== ""
          ? true
          : opts.amount_cents != null && opts.amount_cents !== "";
  const amount = resolveSupportAmount(hasAmount ? opts : { units: 1 });
  if (!amount.ok) return { ok: false, error: amount.error };

  const origin = String(opts.origin || COFFEE_ORIGIN)
    .replace(/\/$/, "")
    .replace(/\/coffee$/i, "");
  const resource = String(opts.resource || `${origin}${COFFEE_PATH}`);
  const payTo = String(opts.payTo || X402_PUBLISHED_PAY_TO);
  const asset = BASE_USDC_ASSET;
  const network = "base";
  const maxAmountRequired = centsToUsdcAtomic(amount.cents);

  const requirement = {
    scheme: "exact" as const,
    network,
    maxAmountRequired,
    resource,
    description:
      "AuthiChain Proof-of-Support micro-tip (USDC). Commercial tip only — not tax-deductible, no equity/tokens/SLA.",
    mimeType: "application/json" as const,
    payTo,
    maxTimeoutSeconds: 60,
    asset,
    extra: {
      name: "USD Coin",
      version: "2",
      sku: SUPPORT_SKU,
      kind: SUPPORT_KIND,
      amount_cents: amount.cents,
      units: amount.units,
      chainId: 8453,
      non_tax_deductible: true,
    },
  };

  const v1 = { x402Version: 1, accepts: [requirement] };
  const v2 = {
    x402Version: 2,
    error: "Payment required for Proof-of-Support",
    accepts: [{ ...requirement, network: "eip155:8453" }],
  };
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "PAYMENT-REQUIRED": encodeX402HeaderJson(v2),
    "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE",
    "Cache-Control": "no-store",
  };

  return {
    ok: true,
    status: 402,
    amount,
    payTo,
    asset,
    network,
    body: v1,
    v2,
    headers,
    disclosure: NON_TAX_DEDUCTIBLE_DISCLOSURE,
  };
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      out[k] = sortKeys((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

export function canonicalJson(obj: unknown): string {
  return JSON.stringify(sortKeys(obj));
}

function b64url(bytes: ArrayBuffer | Uint8Array | Buffer): string {
  const buf = Buffer.from(bytes as ArrayBuffer);
  return buf.toString("base64url");
}

function b64urlJson(obj: unknown): string {
  return b64url(Buffer.from(JSON.stringify(obj), "utf8"));
}

/** RFC 7515 §5.1 JWS Signing Input: ASCII(BASE64URL(header) || '.' || BASE64URL(payload)). */
export function coffeeJwsSigningInput(
  headerB64: string,
  payloadB64: string
): Uint8Array {
  return new TextEncoder().encode(`${headerB64}.${payloadB64}`);
}

function signingJwkFromPrivate(jwk: CoffeePrivateJwk): JsonWebKey {
  return {
    kty: "OKP",
    crv: "Ed25519",
    x: jwk.x,
    d: jwk.d,
    ext: true,
    key_ops: ["sign"],
  };
}

function publicJwkFromPrivate(jwk: CoffeePrivateJwk, kid: string): CoffeeJwk {
  return {
    kty: "OKP",
    crv: "Ed25519",
    x: jwk.x,
    kid,
    use: "sig",
    alg: "EdDSA",
  };
}

export async function generateSupportReceiptKeypair(): Promise<{
  kid: string;
  publicJwk: CoffeeJwk;
  privateJwk: CoffeePrivateJwk;
}> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey(
    "jwk",
    pair.publicKey
  )) as CoffeeJwk;
  const priv = (await crypto.subtle.exportKey(
    "jwk",
    pair.privateKey
  )) as CoffeePrivateJwk;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    Buffer.from(String(pub.x), "base64url")
  );
  const kid = `support-receipt-${Buffer.from(digest).toString("hex").slice(0, 16)}`;
  return {
    kid,
    publicJwk: { ...pub, kid, use: "sig", alg: "EdDSA" },
    privateJwk: {
      ...priv,
      kid,
      use: "sig",
      alg: "EdDSA",
      purpose: "generated demo key — not a live passport issuer",
    },
  };
}

function publicJwkOnly(jwk: CoffeeJwk, kid = jwk.kid): CoffeeJwk {
  return {
    kty: "OKP",
    crv: "Ed25519",
    x: jwk.x,
    ...(kid ? { kid } : {}),
    use: "sig",
    alg: "EdDSA",
  };
}

function dedupeJwks(keys: CoffeeJwk[]): CoffeeJwk[] {
  const seen = new Set<string>();
  const out: CoffeeJwk[] = [];
  for (const key of keys) {
    const id = key.kid || key.x;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(publicJwkOnly(key));
  }
  return out;
}

/** Valid live private JWK or null. Never returns the sample key. */
export function parseCoffeeReceiptPrivateJwk(
  raw: string | CoffeePrivateJwk | undefined | null
): CoffeePrivateJwk | null {
  if (raw && typeof raw === "object" && raw.d && raw.x && raw.kty === "OKP") {
    return raw;
  }
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as CoffeePrivateJwk;
    if (
      parsed?.d &&
      parsed?.x &&
      parsed?.kty === "OKP" &&
      parsed?.crv === "Ed25519"
    ) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

export function coffeeJwksForEnv(env?: CoffeeEnv): {
  keys: CoffeeJwk[];
  liveBound: boolean;
  kid: string;
} {
  const bound = parseCoffeeReceiptPrivateJwk(env?.COFFEE_RECEIPT_PRIVATE_JWK);
  const keys: CoffeeJwk[] = [];
  if (bound) {
    keys.push(
      publicJwkFromPrivate(bound, String(bound.kid || LIVE_COFFEE_RECEIPT_KID))
    );
  }
  keys.push(LIVE_COFFEE_RECEIPT_PUBLIC_JWK);
  for (const sampleKey of SAMPLE_COFFEE_JWKS.keys) {
    keys.push(publicJwkOnly(sampleKey));
  }
  return {
    keys: dedupeJwks(keys),
    liveBound: Boolean(bound),
    kid: bound
      ? String(bound.kid || LIVE_COFFEE_RECEIPT_KID)
      : LIVE_COFFEE_RECEIPT_KID,
  };
}

export type ProofOfCoffeeRecord = {
  type: string;
  receiptId: string;
  issuedAt: string;
  brand: string;
  sku: string;
  rail: "fiat" | "x402";
  amount: { currency: string; cents: number; display: string };
  payment: {
    status: string;
    provider: string;
    reference: string | null;
    network: string | null;
  };
  supporter: { handle: string | null; message: string | null };
  promises: typeof COFFEE_PROMISES;
  disclosure: string;
  note: string;
  signer: {
    kind: "live_secret" | "bundled_sample_ed25519";
    kid: string;
    sample: boolean;
  };
};

export async function mintProofOfCoffeeReceipt(
  input: {
    rail: "fiat" | "x402";
    paymentStatus: string;
    amountCents: number;
    handle?: unknown;
    message?: unknown;
    paymentReference?: string;
    brand?: string;
    kid?: string;
    issuedAt?: string;
    receiptId?: string;
    privateJwk?: string | CoffeePrivateJwk;
    sampleLabel?: boolean;
  },
  privateKeySource?: string | CoffeePrivateJwk
): Promise<{
  record: ProofOfCoffeeRecord;
  jws: string;
  jwks: { keys: CoffeeJwk[] };
  sampleSigner: boolean;
  verification: {
    alg: "EdDSA";
    kid: string;
    canonical: string;
    offline: true;
  };
}> {
  const paymentStatus = String(input.paymentStatus || "").toLowerCase();
  const rail = input.rail;
  if (rail === "fiat" && paymentStatus !== "paid") {
    throw new Error('fiat rail requires paymentStatus === "paid"');
  }
  if (
    rail === "x402" &&
    paymentStatus !== "settled" &&
    paymentStatus !== "paid"
  ) {
    throw new Error('x402 rail requires paymentStatus "settled" or "paid"');
  }

  const amountCents = Number(input.amountCents);
  if (!Number.isInteger(amountCents) || amountCents < MIN_SUPPORT_CENTS) {
    throw new Error("amountCents below minimum or not an integer");
  }
  if (amountCents > MAX_SUPPORT_CENTS) {
    throw new Error("amountCents above maximum");
  }

  const jwk = parseCoffeeReceiptPrivateJwk(
    input.privateJwk || privateKeySource
  );
  if (!jwk) {
    throw new Error("COFFEE_RECEIPT_PRIVATE_JWK is not bound");
  }
  const sample = Boolean(input.sampleLabel);
  const kid = input.kid || String(jwk.kid || LIVE_COFFEE_RECEIPT_KID);
  const fields = sanitizeSupporterFields({
    handle: input.handle,
    message: input.message,
  });
  const issuedAt = input.issuedAt || new Date().toISOString();
  const receiptId =
    input.receiptId || `poc_${crypto.randomUUID().replace(/-/g, "")}`;

  const record: ProofOfCoffeeRecord = {
    type: RECEIPT_TYPE,
    receiptId,
    issuedAt,
    brand: String(input.brand || "authichain").slice(0, 32),
    sku: SUPPORT_SKU,
    rail,
    amount: {
      currency: rail === "x402" ? "USDC" : "USD",
      cents: amountCents,
      display: `$${(amountCents / 100).toFixed(2)}`,
    },
    payment: {
      status: paymentStatus,
      provider: rail === "x402" ? "x402" : "stripe",
      reference: String(input.paymentReference || "").slice(0, 128) || null,
      network: rail === "x402" ? "base" : null,
    },
    supporter: {
      handle: fields.handle,
      message: fields.message,
    },
    promises: { ...COFFEE_PROMISES },
    disclosure: NON_TAX_DEDUCTIBLE_DISCLOSURE,
    note: sample
      ? "SAMPLE Proof-of-Coffee signed by the bundled demonstration Ed25519 key. Not the live passport issuer. Offline-verifiable. Thanks for the support."
      : "Proof-of-Coffee. Offline-verifiable Ed25519 receipt. Thanks for the support.",
    signer: {
      kind: sample ? "bundled_sample_ed25519" : "live_secret",
      kid,
      sample,
    },
  };

  const payloadBytes = Buffer.from(canonicalJson(record), "utf8");
  const jwsHeader = { alg: "EdDSA", typ: "POC+JSON", kid };
  const headerB64 = b64urlJson(jwsHeader);
  const payloadB64 = b64url(payloadBytes);
  const signingInput = coffeeJwsSigningInput(headerB64, payloadB64);
  const key = await crypto.subtle.importKey(
    "jwk",
    signingJwkFromPrivate(jwk),
    { name: "Ed25519" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    { name: "Ed25519" },
    key,
    signingInput
  );
  const jws = `${headerB64}.${payloadB64}.${b64url(signature)}`;
  const jwks = { keys: [publicJwkFromPrivate(jwk, kid)] };

  return {
    record,
    jws,
    jwks,
    sampleSigner: sample,
    verification: {
      alg: "EdDSA",
      kid,
      canonical: "json-sort-keys-utf8",
      offline: true,
    },
  };
}

export async function verifyProofOfCoffeeReceipt(
  jws: string,
  jwksOrJwk: { keys: CoffeeJwk[] } | CoffeeJwk
): Promise<
  | {
      ok: true;
      record: ProofOfCoffeeRecord;
      header: { alg: string; kid?: string };
    }
  | { ok: false; error: string }
> {
  const parts = String(jws).split(".");
  if (parts.length !== 3) return { ok: false, error: "jws must have 3 parts" };

  let header: { alg?: string; kid?: string };
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  } catch {
    return { ok: false, error: "invalid jws header" };
  }
  if (header.alg !== "EdDSA") return { ok: false, error: "alg must be EdDSA" };
  if (typeof header.kid !== "string" || !header.kid) {
    return { ok: false, error: "jws kid is required" };
  }

  const payloadBytes = Buffer.from(parts[1], "base64url");
  let record: ProofOfCoffeeRecord;
  try {
    record = JSON.parse(payloadBytes.toString("utf8")) as ProofOfCoffeeRecord;
  } catch {
    return { ok: false, error: "invalid jws payload" };
  }
  if (record?.type !== RECEIPT_TYPE) {
    return { ok: false, error: "unexpected receipt type" };
  }
  if (
    record.signer?.kid !== header.kid ||
    record.signer?.sample !== (record.signer?.kind === "bundled_sample_ed25519")
  ) {
    return { ok: false, error: "receipt signer metadata mismatch" };
  }
  if (canonicalJson(record) !== payloadBytes.toString("utf8")) {
    return { ok: false, error: "payload is not canonical JSON" };
  }

  const keys = Array.isArray((jwksOrJwk as { keys?: CoffeeJwk[] }).keys)
    ? (jwksOrJwk as { keys: CoffeeJwk[] }).keys
    : [jwksOrJwk as CoffeeJwk];
  const jwk = keys.find(k => k.kid === header.kid);
  if (!jwk?.x) return { ok: false, error: "unknown jws kid" };
  if (
    jwk.kty !== "OKP" ||
    jwk.crv !== "Ed25519" ||
    (jwk.alg && jwk.alg !== "EdDSA")
  ) {
    return { ok: false, error: "unsupported verifying key" };
  }

  try {
    const publicKey = await crypto.subtle.importKey(
      "jwk",
      { kty: "OKP", crv: "Ed25519", x: jwk.x },
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    const signingInput = coffeeJwsSigningInput(parts[0], parts[1]);
    const valid = await crypto.subtle.verify(
      { name: "Ed25519" },
      publicKey,
      Buffer.from(parts[2], "base64url"),
      signingInput
    );
    if (!valid) return { ok: false, error: "invalid signature" };
  } catch {
    return { ok: false, error: "invalid signature" };
  }

  return { ok: true, record, header: { alg: "EdDSA", kid: header.kid } };
}

export function isStripeCheckoutSessionId(id: string): boolean {
  return /^cs_(test|live)_[A-Za-z0-9]+$/.test(id) && id.length <= 256;
}

export function isCoffeePaidSession(session: StripeCoffeeSession): boolean {
  const amountTotal = Number(session.amount_total);
  return (
    session.payment_status === "paid" &&
    session.status === "complete" &&
    session.mode === "payment" &&
    String(session.currency || "").toLowerCase() === "usd" &&
    session.metadata?.kind === SUPPORT_KIND &&
    session.metadata?.sku === SUPPORT_SKU &&
    Number.isInteger(amountTotal) &&
    amountTotal >= MIN_SUPPORT_CENTS &&
    amountTotal <= MAX_SUPPORT_CENTS &&
    session.metadata?.amount_cents === String(amountTotal) &&
    typeof session.created === "number" &&
    Number.isInteger(session.created) &&
    session.created > 0 &&
    typeof session.id === "string" &&
    /^cs_(test|live)_[A-Za-z0-9]+$/.test(session.id)
  );
}

export type StripeCoffeeSession = {
  id?: string;
  mode?: string | null;
  currency?: string | null;
  created?: number | null;
  payment_intent?: string | { id?: string } | null;
  payment_status?: string | null;
  status?: string | null;
  amount_total?: number | null;
  metadata?: Record<string, string> | null;
  error?: { message?: string };
};

export async function coffeeReceiptIdForSession(sessionId: string): Promise<string> {
  if (!isStripeCheckoutSessionId(sessionId)) {
    throw new Error("invalid Stripe Checkout Session id");
  }
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(sessionId)
  );
  return `poc_${Buffer.from(digest).toString("hex")}`;
}

export type StoredCoffeeReceipt =
  | {
      version: 1;
      status: "signed";
      receiptId: string;
      amountCents: number;
      issuedAt: string;
      receipt: {
        record: ProofOfCoffeeRecord;
        jws: string;
        jwks: { keys: CoffeeJwk[] };
      };
    }
  | {
      version: 1;
      status: "paid_unbound";
      receiptId: string;
      amountCents: number;
      issuedAt: string;
    };

async function coffeeReceiptDoRequest(
  env: CoffeeEnv,
  receiptId: string,
  body: { action: "get" } | { action: "put-if-absent"; record: StoredCoffeeReceipt }
): Promise<StoredCoffeeReceipt | null> {
  const namespace = env.COFFEE_RECEIPTS;
  if (!namespace) throw new Error("coffee receipt Durable Object binding is unavailable");
  const id = namespace.idFromName(`coffee-receipt:${receiptId}`);
  const stub = namespace.get(id);
  const response = await stub.fetch("https://rate-limiter/coffee-receipt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ receiptId, ...body }),
  });
  const payload = (await response.json()) as {
    record?: StoredCoffeeReceipt | null;
    error?: string;
  };
  if (!response.ok) {
    throw new Error(payload.error || `coffee receipt store returned HTTP ${response.status}`);
  }
  return payload.record || null;
}

export async function persistCoffeeReceiptForPaidSession(
  session: StripeCoffeeSession,
  env: CoffeeEnv
): Promise<StoredCoffeeReceipt> {
  if (!isCoffeePaidSession(session)) {
    throw new Error("Stripe Checkout session is not a verified paid coffee support session");
  }
  const sessionId = String(session.id);
  const receiptId = await coffeeReceiptIdForSession(sessionId);
  const issuedAt = new Date(Number(session.created) * 1000).toISOString();
  const privateJwk = parseCoffeeReceiptPrivateJwk(env.COFFEE_RECEIPT_PRIVATE_JWK);
  let candidate: StoredCoffeeReceipt;
  if (!privateJwk) {
    candidate = {
      version: 1,
      status: "paid_unbound",
      receiptId,
      amountCents: Number(session.amount_total),
      issuedAt,
    };
  } else {
    const minted = await mintProofOfCoffeeReceipt(
      {
        rail: "fiat",
        paymentStatus: "paid",
        amountCents: Number(session.amount_total),
        handle: session.metadata?.supporter_handle,
        message: session.metadata?.supporter_message,
        paymentReference: sessionId,
        receiptId,
        issuedAt,
        privateJwk,
      },
      privateJwk
    );
    candidate = {
      version: 1,
      status: "signed",
      receiptId,
      amountCents: Number(session.amount_total),
      issuedAt,
      receipt: {
        record: minted.record,
        jws: minted.jws,
        jwks: minted.jwks,
      },
    };
  }

  // The DO instance is named by the session-derived receipt ID. Its SQLite
  // transaction serializes competing webhook/return deliveries for this
  // payment and makes the first signed receipt immutable.
  const stored = await coffeeReceiptDoRequest(env, receiptId, {
    action: "put-if-absent",
    record: candidate,
  });
  if (
    !stored ||
    stored.version !== 1 ||
    stored.receiptId !== receiptId ||
    stored.amountCents !== session.amount_total ||
    stored.issuedAt !== issuedAt
  ) {
    throw new Error("stored coffee receipt conflicts with the verified Stripe session");
  }
  if (stored.status === "signed") {
    const verified = await verifyProofOfCoffeeReceipt(
      stored.receipt.jws,
      stored.receipt.jwks
    );
    if (
      !verified.ok ||
      verified.record.receiptId !== receiptId ||
      verified.record.payment.reference !== sessionId ||
      verified.record.amount.cents !== session.amount_total ||
      verified.record.payment.status !== "paid"
    ) {
      throw new Error("stored coffee receipt failed signature or payment binding checks");
    }
  } else if (stored.status !== "paid_unbound") {
    throw new Error("stored coffee receipt has an unsupported status");
  }
  return stored;
}

export async function coffeeReturnResponse(
  request: Request,
  env: CoffeeEnv = {},
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  const headers = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (request.method === "HEAD") return new Response(null, { status: 204, headers });
  if (request.method !== "GET") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8", Allow: "GET, HEAD" },
    });
  }
  const sessionId = (new URL(request.url).searchParams.get("session_id") || "").trim();
  if (!isStripeCheckoutSessionId(sessionId)) {
    return new Response(JSON.stringify({ error: "invalid_checkout_session_id" }), {
      status: 400,
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
    });
  }
  const key = (env.STRIPE_SECRET_KEY || "").trim();
  if (!key) {
    return new Response(JSON.stringify({ error: "stripe_verification_unavailable" }), {
      status: 503,
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
    });
  }
  const session = await retrieveCoffeeCheckoutSession(key, sessionId, fetchImpl);
  if (!session || !isCoffeePaidSession(session)) {
    return new Response(JSON.stringify({ error: "payment_not_verified" }), {
      status: 409,
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
    });
  }
  try {
    const stored = await persistCoffeeReceiptForPaidSession(session, env);
    const location = `${COFFEE_ORIGIN}${COFFEE_PATH}?thanks=1&receipt_id=${encodeURIComponent(stored.receiptId)}`;
    return new Response(null, {
      status: 303,
      headers: { ...headers, Location: location },
    });
  } catch {
    return new Response(JSON.stringify({ error: "coffee_receipt_persistence_failed" }), {
      status: 503,
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
    });
  }
}

export async function coffeeReceiptResponse(
  request: Request,
  env: CoffeeEnv = {}
): Promise<Response> {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (request.method === "HEAD") return new Response(null, { status: 204, headers });
  if (request.method !== "GET") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers: { ...headers, Allow: "GET, HEAD" },
    });
  }
  const receiptId = (new URL(request.url).searchParams.get("receipt_id") || "").trim();
  if (!/^poc_[a-f0-9]{64}$/.test(receiptId)) {
    return new Response(JSON.stringify({ error: "invalid_receipt_id" }), { status: 400, headers });
  }
  if (!env.COFFEE_RECEIPTS) {
    return new Response(JSON.stringify({ error: "coffee_receipt_store_unavailable" }), { status: 503, headers });
  }
  let stored: StoredCoffeeReceipt | null;
  try {
    stored = await coffeeReceiptDoRequest(env, receiptId, { action: "get" });
  } catch {
    return new Response(JSON.stringify({ error: "coffee_receipt_store_unavailable" }), { status: 503, headers });
  }
  if (!stored || stored.version !== 1 || stored.receiptId !== receiptId) {
    return new Response(JSON.stringify({ error: "coffee_receipt_not_found" }), { status: 404, headers });
  }
  if (stored.status === "signed") {
    const verified = await verifyProofOfCoffeeReceipt(stored.receipt.jws, stored.receipt.jwks);
    const sessionId = verified.ok ? verified.record.payment.reference : null;
    const deterministicReceiptId =
      verified.ok && typeof sessionId === "string"
        ? await coffeeReceiptIdForSession(sessionId)
        : null;
    if (
      !verified.ok ||
      verified.record.receiptId !== receiptId ||
      deterministicReceiptId !== receiptId ||
      verified.record.rail !== "fiat" ||
      verified.record.payment.provider !== "stripe" ||
      verified.record.payment.status !== "paid" ||
      verified.record.amount.cents !== stored.amountCents
    ) {
      return new Response(JSON.stringify({ error: "coffee_receipt_verification_failed" }), { status: 409, headers });
    }
  }
  return new Response(JSON.stringify(stored), { status: 200, headers });
}

export async function retrieveCoffeeCheckoutSession(
  stripeSecretKey: string,
  sessionId: string,
  fetchImpl: typeof fetch = fetch
): Promise<StripeCoffeeSession | null> {
  if (!stripeSecretKey || !isStripeCheckoutSessionId(sessionId)) return null;
  try {
    const res = await fetchImpl(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${stripeSecretKey}` },
      }
    );
    const data = (await res.json()) as StripeCoffeeSession;
    if (!res.ok || data.id !== sessionId) return null;
    return data;
  } catch {
    return null;
  }
}

export function parseCoffeeThanksCookie(
  cookieHeader: string | null | undefined
): CoffeeThanksFlag | null {
  const raw = String(cookieHeader || "");
  const parts = raw.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(`${COFFEE_THANKS_COOKIE}=`)) continue;
    const value = decodeURIComponent(
      trimmed.slice(`${COFFEE_THANKS_COOKIE}=`.length)
    );
    return parseCoffeeThanksFlag(value);
  }
  return null;
}

export function parseCoffeeThanksFlag(
  value: string | null | undefined
): CoffeeThanksFlag | null {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as {
        receiptId?: string;
        ts?: number;
        v?: number;
      };
      if (
        parsed.receiptId &&
        /^poc_[a-zA-Z0-9]+$/.test(parsed.receiptId) &&
        Number.isFinite(Number(parsed.ts))
      ) {
        return { receiptId: parsed.receiptId, ts: Number(parsed.ts) };
      }
    } catch {
      return null;
    }
    return null;
  }
  const [receiptId, tsRaw] = raw.split("|");
  if (!receiptId || !/^poc_[a-zA-Z0-9]+$/.test(receiptId)) return null;
  const ts = Number(tsRaw);
  if (!Number.isFinite(ts)) return null;
  return { receiptId, ts };
}

export function serializeCoffeeThanksCookie(flag: CoffeeThanksFlag): string {
  const value = encodeURIComponent(`${flag.receiptId}|${flag.ts}`);
  return `${COFFEE_THANKS_COOKIE}=${value}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`;
}

export function resolveCoffeePageMode(input: {
  thanksQuery?: boolean;
  sessionId?: string | null;
  paidSession?: boolean;
  cookieFlag?: CoffeeThanksFlag | null;
}): CoffeePageMode {
  const sessionId = String(input.sessionId || "").trim();
  if (sessionId) {
    return input.paidSession ? "paid_thanks" : "buy";
  }
  if (input.thanksQuery) return "buy";
  if (input.cookieFlag?.receiptId) return "returning_thanks";
  return "buy";
}

function checkoutBodyFromPayload(
  payload: Extract<ReturnType<typeof buildStripeCheckoutPayload>, { ok: true }>
): URLSearchParams {
  const session = payload.session as {
    mode: string;
    submit_type: string;
    billing_address_collection: string;
    success_url: string;
    cancel_url: string;
    metadata: Record<string, string>;
    payment_intent_data: {
      description: string;
      metadata: Record<string, string>;
      statement_descriptor_suffix: string;
    };
    custom_text: { submit: { message: string } };
    line_items: Array<{
      quantity: number;
      price_data: {
        currency: string;
        unit_amount: number;
        product_data: {
          name: string;
          description: string;
          metadata: Record<string, string>;
        };
      };
    }>;
  };
  const body = new URLSearchParams();
  body.set("mode", session.mode);
  body.set("submit_type", session.submit_type);
  body.set("billing_address_collection", session.billing_address_collection);
  body.set("line_items[0][quantity]", String(session.line_items[0].quantity));
  body.set(
    "line_items[0][price_data][currency]",
    session.line_items[0].price_data.currency
  );
  body.set(
    "line_items[0][price_data][unit_amount]",
    String(session.line_items[0].price_data.unit_amount)
  );
  body.set(
    "line_items[0][price_data][product_data][name]",
    session.line_items[0].price_data.product_data.name
  );
  body.set(
    "line_items[0][price_data][product_data][description]",
    session.line_items[0].price_data.product_data.description
  );
  const productMeta = session.line_items[0].price_data.product_data.metadata;
  for (const [k, v] of Object.entries(productMeta)) {
    body.set(`line_items[0][price_data][product_data][metadata][${k}]`, v);
  }
  body.set("success_url", session.success_url);
  body.set("cancel_url", session.cancel_url);
  for (const [k, v] of Object.entries(session.metadata)) {
    body.set(`metadata[${k}]`, v);
  }
  body.set(
    "payment_intent_data[description]",
    session.payment_intent_data.description
  );
  body.set(
    "payment_intent_data[statement_descriptor_suffix]",
    session.payment_intent_data.statement_descriptor_suffix
  );
  for (const [k, v] of Object.entries(session.payment_intent_data.metadata)) {
    body.set(`payment_intent_data[metadata][${k}]`, v);
  }
  body.set("custom_text[submit][message]", session.custom_text.submit.message);
  applyHostedCheckoutRecovery(body, "payment");
  return body;
}

export async function createCoffeeCheckoutSession(opts: {
  request?: Request;
  stripeSecretKey?: string;
  origin?: string;
  units?: unknown;
  customUsd?: unknown;
  customCents?: unknown;
  amount_cents?: unknown;
  handle?: unknown;
  message?: unknown;
  publicAcknowledgement?: unknown;
  idempotencyKey?: unknown;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; url: string; via: "stripe"; amountCents: number }
  | { ok: false; status: 400 | 503; error: string }
> {
  const payload = buildStripeCheckoutPayload({
    units: opts.units,
    customUsd: opts.customUsd,
    customCents: opts.customCents,
    amount_cents: opts.amount_cents,
    handle: opts.handle,
    message: opts.message,
    publicAcknowledgement: opts.publicAcknowledgement,
    origin:
      opts.origin ||
      (opts.request ? checkoutReturnOrigin(opts.request) : COFFEE_ORIGIN),
  });
  if (!payload.ok) return { ok: false, status: 400, error: payload.error };

  const idempotencyKey = String(opts.idempotencyKey || "").trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    return {
      ok: false,
      status: 400,
      error: "A valid checkout idempotencyKey is required; reload the form and retry.",
    };
  }

  const key = (opts.stripeSecretKey || "").trim();
  if (!key) {
    return {
      ok: false,
      status: 503,
      error: "Checkout is temporarily unavailable; no payment link fallback is offered because it could change the selected amount.",
    };
  }

  try {
    const fetchImpl = opts.fetchImpl || fetch;
    const stripeRes = await fetchImpl(
      "https://api.stripe.com/v1/checkout/sessions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": idempotencyKey,
        },
        body: checkoutBodyFromPayload(payload),
      }
    );
    const data = (await stripeRes.json()) as { url?: string };
    if (!stripeRes.ok || !data.url) {
      return {
        ok: false,
        status: 503,
        error: "Stripe could not create this checkout session. No payment was started; retry using the same form.",
      };
    }
    let checkoutUrl: URL;
    try {
      checkoutUrl = new URL(data.url);
    } catch {
      return { ok: false, status: 503, error: "Stripe returned an invalid checkout URL." };
    }
    if (checkoutUrl.protocol !== "https:" || checkoutUrl.hostname !== "checkout.stripe.com") {
      return { ok: false, status: 503, error: "Stripe returned an untrusted checkout URL." };
    }
    return {
      ok: true,
      url: checkoutUrl.toString(),
      via: "stripe",
      amountCents: payload.amount.cents,
    };
  } catch {
    return {
      ok: false,
      status: 503,
      error: "Stripe checkout could not be reached. No fallback payment link was opened; retry using the same form.",
    };
  }
}

export function wantsCoffeeJson(request: Request): boolean {
  const accept = (request.headers.get("accept") || "").toLowerCase();
  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("application/json")) return true;
  if (accept.includes("application/json") && !accept.includes("text/html")) {
    return true;
  }
  return false;
}

export async function readCoffeeCheckoutFields(
  request: Request
): Promise<Record<string, unknown>> {
  const url = new URL(request.url);
  const fromQuery: Record<string, unknown> = {
    units: url.searchParams.get("units") || undefined,
    customUsd: url.searchParams.get("customUsd") || undefined,
    customCents:
      url.searchParams.get("customCents") ||
      url.searchParams.get("amount_cents") ||
      undefined,
    handle: url.searchParams.get("handle") || undefined,
    message: url.searchParams.get("message") || undefined,
    publicAcknowledgement: url.searchParams.get("publicAcknowledgement") || undefined,
    idempotencyKey: request.headers.get("Idempotency-Key") || undefined,
  };
  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (request.method === "GET" || request.method === "HEAD") return fromQuery;
  try {
    if (contentType.includes("application/json")) {
      const body = (await request.json()) as Record<string, unknown>;
      return { ...fromQuery, ...body, idempotencyKey: request.headers.get("Idempotency-Key") || body.idempotencyKey || fromQuery.idempotencyKey };
    }
    if (
      contentType.includes("application/x-www-form-urlencoded") ||
      contentType.includes("multipart/form-data")
    ) {
      const form = await request.formData();
      const body: Record<string, unknown> = {};
      form.forEach((value, key) => {
        if (typeof value === "string") body[key] = value;
      });
      return { ...fromQuery, ...body, idempotencyKey: request.headers.get("Idempotency-Key") || body.idempotencyKey || fromQuery.idempotencyKey };
    }
  } catch {
    /* empty body */
  }
  return fromQuery;
}

export async function coffeeCheckoutResponse(
  request: Request,
  env: CoffeeEnv = {},
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  if (request.method === "HEAD") {
    return new Response(null, {
      status: 204,
      headers: CHECKOUT_REDIRECT_HEADERS,
    });
  }
  if (request.method === "GET") {
    return new Response(
      JSON.stringify({
        ok: true,
        methods: ["POST"],
        path: COFFEE_CHECKOUT_PATH,
        page: COFFEE_CANONICAL,
        note: "GET never creates a Stripe session. POST creates a Stripe Checkout Session only; when Stripe is unavailable, checkout fails closed without switching payment amounts.",
      }),
      { status: 200, headers: JSON_HEADERS }
    );
  }
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers: { ...JSON_HEADERS, Allow: "GET, HEAD, POST" },
    });
  }

  const fields = await readCoffeeCheckoutFields(request);
  const json = wantsCoffeeJson(request);
  const result = await createCoffeeCheckoutSession({
    request,
    stripeSecretKey: env.STRIPE_SECRET_KEY,
    units: fields.units,
    customUsd: fields.customUsd,
    customCents: fields.customCents ?? fields.amount_cents,
    handle: fields.handle,
    message: fields.message,
    publicAcknowledgement: fields.publicAcknowledgement,
    idempotencyKey: fields.idempotencyKey,
    fetchImpl,
  });
  if (!result.ok) {
    return new Response(JSON.stringify({ error: result.error }), {
      status: result.status,
      headers: JSON_HEADERS,
    });
  }
  if (json) {
    return new Response(JSON.stringify({ url: result.url, via: result.via }), {
      status: 200,
      headers: JSON_HEADERS,
    });
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: result.url,
      ...CHECKOUT_REDIRECT_HEADERS,
    },
  });
}

export function buildSampleCoffeeReceipt(): {
  sampleOnly: true;
  signer: {
    kind: "bundled_sample_ed25519";
    kid: string;
    note: string;
  };
  record: ProofOfCoffeeRecord;
  jws: string;
  jwks: { keys: CoffeeJwk[] };
} {
  return {
    sampleOnly: true,
    signer: SAMPLE_COFFEE_RECEIPT.signer,
    record: SAMPLE_COFFEE_RECEIPT.record,
    jws: SAMPLE_COFFEE_RECEIPT.jws,
    jwks: SAMPLE_COFFEE_RECEIPT.jwks,
  };
}
