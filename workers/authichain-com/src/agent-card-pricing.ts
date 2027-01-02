/**
 * Per-skill x402 pricing on the A2A Agent Card (/.well-known/agent-card.json).
 *
 * Buyer agents and routers read the card before paying. Until now the card
 * carried one price (the $0.05 verify tier) and listed four resources, so
 * Case Manifest ($0.50), record retention ($0.01 / $0.047) and the payment
 * receipt ($0.01) were invisible to a card-only buyer. This adds:
 *
 * - the a2a-x402 extension (same URI Signal's card uses) whose params list
 *   every paid resource with its skill id, method, atomic amount, USD price
 *   and the free dry_run URL;
 * - skills for record retention and the payment receipt;
 * - every paid URL in card.x402.resources.
 *
 * Metadata only: prices are read from the same constants the 402 handlers
 * quote, so the card cannot drift from the live challenge. Nothing here
 * changes a price, payTo, asset, network or facilitator.
 */
import {
  CASE_MANIFEST_AMOUNT_ATOMIC,
  CASE_MANIFEST_PATH,
  CASE_MANIFEST_PRICE_USD,
} from "./case-manifest";
import {
  RECEIPT_AMOUNT_ATOMIC,
  RECEIPT_DESCRIPTION,
  RECEIPT_PATH,
  RECEIPT_PRICE_USD,
} from "./x402-receipt";
import {
  RETAIN_DESCRIPTION,
  RETAIN_PATH,
  RETAIN_PLANS,
  RETAIN_TAGS,
} from "./x402-retain";

const ORIGIN = "https://authichain.com";

export const A2A_X402_EXTENSION_URI =
  "https://github.com/google-agentic-commerce/a2a-x402/blob/main/spec/v0.2";

type Skill = {
  id: string;
  name: string;
  description: string;
  tags: string[];
  examples?: string[];
};

type CardLike = {
  skills: Skill[];
  capabilities: {
    extensions?: Array<{
      uri: string;
      description?: string;
      required?: boolean;
      params?: Record<string, unknown>;
    }>;
    [k: string]: unknown;
  };
  x402: {
    network: string;
    payTo: string | null;
    asset: string;
    amount: string;
    priceUsd: number;
    resources: string[];
    [k: string]: unknown;
  };
};

export type PricedResource = {
  skill: string;
  method: "GET" | "POST";
  url: string;
  amount: string;
  priceUsd: number;
  dryRun: string;
  description: string;
};

/** Every paid authichain.com resource, priced from the handlers' constants. */
export function pricedResources(verify: {
  amount: string;
  priceUsd: number;
}): PricedResource[] {
  const v = { amount: verify.amount, priceUsd: verify.priceUsd };
  const retain = (["1y", "8y"] as const).map(plan => ({
    skill: "record-retention",
    method: "POST" as const,
    url: `${ORIGIN}${RETAIN_PATH}?plan=${plan}`,
    amount: RETAIN_PLANS[plan].amount,
    priceUsd: RETAIN_PLANS[plan].priceUsd,
    dryRun: `${ORIGIN}${RETAIN_PATH}?plan=${plan}&dry_run=true`,
    description: `Keep a record JSON (up to 64 KB) for ${plan === "1y" ? "1 year" : "8 years"}; free export until it expires.`,
  }));
  return [
    {
      skill: "drift-witness",
      method: "POST",
      url: `${ORIGIN}/api/v1/agent-verify`,
      ...v,
      dryRun: `${ORIGIN}/api/v1/agent-verify?dry_run=true`,
      description:
        'Signed observation receipt for {"url"} or {"sha256"}: firstSeenAt, lastSeenAt, changedSinceLastObservation.',
    },
    {
      skill: "paid-evidence-check",
      method: "POST",
      url: `${ORIGIN}/api/x402`,
      ...v,
      dryRun: `${ORIGIN}/api/x402?dry_run=true`,
      description:
        "Seal registry verification with a signed record and explicit unknowns.",
    },
    {
      skill: "case-manifest",
      method: "POST",
      url: `${ORIGIN}${CASE_MANIFEST_PATH}`,
      amount: CASE_MANIFEST_AMOUNT_ATOMIC,
      priceUsd: CASE_MANIFEST_PRICE_USD,
      dryRun: `${ORIGIN}${CASE_MANIFEST_PATH}?dry_run=true`,
      description:
        "Signed evidence manifest, chronology and exception register from file hashes and metadata.",
    },
    ...retain,
    {
      skill: "payment-receipt",
      method: "POST",
      url: `${ORIGIN}${RECEIPT_PATH}`,
      amount: RECEIPT_AMOUNT_ATOMIC,
      priceUsd: RECEIPT_PRICE_USD,
      dryRun: `${ORIGIN}${RECEIPT_PATH}?dry_run=true`,
      description:
        "Signed JWS receipt for one Base USDC payment to your own payTo (proof of payTo control required).",
    },
    {
      skill: "paid-evidence-check",
      method: "POST",
      url: `${ORIGIN}/mcp`,
      ...v,
      dryRun: `${ORIGIN}/mcp?dry_run=true`,
      description: "MCP tools/call verify (GET /mcp and tools/list are free).",
    },
  ];
}

function retentionSkill(): Skill {
  const body = JSON.stringify({
    receipt_id: "rcpt_example",
    sha256: "<64 hex>",
  });
  return {
    id: "record-retention",
    name: `Record retention: keep a receipt or record 1 year ($${RETAIN_PLANS["1y"].priceUsd}) or 8 years ($${RETAIN_PLANS["8y"].priceUsd})`,
    description: RETAIN_DESCRIPTION,
    tags: [...RETAIN_TAGS, "x402"],
    examples: [
      `POST ${ORIGIN}${RETAIN_PATH}?plan=1y ${body} with an X-PAYMENT header`,
      `POST ${ORIGIN}${RETAIN_PATH}?plan=8y&dry_run=true ${body} (free: validates size and returns the sha256; nothing stored or charged)`,
      `GET ${ORIGIN}${RETAIN_PATH}/{id} (free export until it expires)`,
    ],
  };
}

function receiptSkill(): Skill {
  return {
    id: "payment-receipt",
    name: `Payment receipt: signed JWS for one Base USDC payment to your payTo ($${RECEIPT_PRICE_USD})`,
    description: RECEIPT_DESCRIPTION,
    tags: ["receipt", "x402", "settlement", "evidence", "base"],
    examples: [
      `POST ${ORIGIN}${RECEIPT_PATH} {"payTo","tx","issuedAt","signature"} with an X-PAYMENT header`,
      `POST ${ORIGIN}${RECEIPT_PATH}?dry_run=true {"payTo","tx","issuedAt","signature"} (free: checks the body and the payTo signature; no chain read, nothing charged)`,
      `Verify the JWS at ${ORIGIN}/.well-known/jwks.json`,
    ],
  };
}

export function applyX402PricingAgentCard<T extends CardLike>(card: T): T {
  const resources = pricedResources({
    amount: card.x402.amount,
    priceUsd: card.x402.priceUsd,
  });
  const have = new Set(card.skills.map(s => s.id));
  const skills = [
    ...card.skills,
    ...(have.has("record-retention") ? [] : [retentionSkill()]),
    ...(have.has("payment-receipt") ? [] : [receiptSkill()]),
  ];
  const extensions = (card.capabilities.extensions ?? []).filter(
    e => e.uri !== A2A_X402_EXTENSION_URI
  );
  extensions.push({
    uri: A2A_X402_EXTENSION_URI,
    description:
      "x402 v2 exact on Base. Each paid skill's resource, method and price; every paid route has a free ?dry_run=true. The live HTTP 402 is authoritative.",
    required: false,
    params: {
      x402Version: 2,
      scheme: "exact",
      network: card.x402.network,
      asset: card.x402.asset,
      payTo: card.x402.payTo,
      resources,
    },
  });
  return {
    ...card,
    founderStewardship: {
      steward: "Zachary Kietzman",
      role: "Founder & Principal",
      organization: "AuthiChain",
      url: ORIGIN,
    },
    agentsMdUrl: `${ORIGIN}/agents.md`,
    probeNotes: {
      ucpMcpMethodRule:
        "GET 404/405 vs POST 200: bare HTTP GET probes to /api/ucp/mcp or JSON-RPC MCP endpoints may return 404 or 405 while POST JSON-RPC (initialize / tools/list) returns 200.",
      offlineVerifierStates: ["VERIFIED", "TAMPERED", "UNVERIFIED"],
      jwksUrl: `${ORIGIN}/.well-known/jwks.json`,
      postQuantumKid: "mldsa87-prod-1",
    },
    skills,
    capabilities: { ...card.capabilities, extensions },
    x402: {
      ...card.x402,
      resources: [
        ...new Set([...card.x402.resources, ...resources.map(r => r.url)]),
      ],
    },
  };
}
