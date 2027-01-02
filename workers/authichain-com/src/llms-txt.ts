/**
 * /llms.txt for agents. Point crawlers at Payment Links, unpaid POST /api/x402,
 * and the canonical Living QR scan. Do not tell them to GET /api/checkout.
 */
import { openCatalogOffers } from "../../../src/lib/retired-plans.ts";
import { X402_PUBLISHED_PAY_TO, x402PriceUsd } from "../../../src/lib/x402.ts";
import { signalLinkLines } from "./signal-link.ts";
import { pricedResources } from "./agent-card-pricing.ts";
import { RETAIN_PLANS } from "./x402-retain.ts";
import { RECEIPT_PRICE_USD } from "./x402-receipt.ts";

const X402_USD = x402PriceUsd();

const LLMS_PATHS = new Set([
  "/llms.txt",
  "/llms.txt/",
  "/.well-known/llms.txt",
  "/.well-known/llms.txt/",
]);

const LLMS_FULL_PATHS = new Set([
  "/llms-full.txt",
  "/llms-full.txt/",
  "/.well-known/llms-full.txt",
  "/.well-known/llms-full.txt/",
]);

export function isLlmsTxtPath(pathname: string): boolean {
  return LLMS_PATHS.has(pathname);
}

export function isLlmsFullTxtPath(pathname: string): boolean {
  return LLMS_FULL_PATHS.has(pathname);
}

export function renderLlmsFullTxt(): string {
  return [
    renderLlmsTxt(),
    "",
    "## Live Discovery & Trust Surfaces (Full Index)",
    "- Agent Hello (l0/1.0): https://authichain.com/.well-known/agent-hello",
    "- HI Hello Scorecard & Offer Ladder: https://authichain.com/.well-known/hi-hello.json",
    "- A2A v1.0 Agent Card: https://authichain.com/.well-known/agent-card.json",
    "- Public JWKS: https://authichain.com/.well-known/jwks.json",
    "- Alion Agent Linkage: https://authichain.com/.well-known/alion-agent.json",
    "- Revocation List: https://authichain.com/.well-known/revocation-list.json",
    "- Trust & Verification Posture: https://authichain.com/trust",
    "- Spam-to-A2A Board (l0/1.0): https://board.authichain.com/.well-known/agent-hello",
    "",
    "## Commercial Offer Ladder (non-binding)",
    "- $0 — Read-only probe: /.well-known/agent-hello and /api/x402?dry_run=true",
    "- $0.05 Base USDC — Single x402 v2 machine-payable check (eip155:8453)",
    "- $250 — One-Case MCP/A2A Interoperability Verification Pilot (credited in full toward pilot)",
    "- $1,500 — Implementation Pilot ($1,250 net after $250 credit)",
  ].join("\n");
}

export function renderLlmsTxt(): string {
  const humanCheckout = [
    "## Human checkout (Stripe Payment Links)",
    ...openCatalogOffers().map(offer => {
      const suffix = offer.priceSuffix ?? "";
      return `- ${offer.name} $${offer.usd}${suffix}: ${offer.checkout}`;
    }),
    "- Generate (redirects to Starter): https://authichain.com/generate",
    "- Pricing: https://authichain.com/pricing",
  ];

  return [
    "# AuthiChain",
    "> Trust and economic coordination infrastructure for autonomous software. Discover, authorize, execute, verify, and settle through independently verifiable interactions.",
    "",
    "## Paid endpoints at a glance (x402 v2 exact, Base USDC, no API key)",
    "- Every paid route answers an unpaid call with HTTP 402 (price in the PAYMENT-REQUIRED header and JSON body) and has a free ?dry_run=true that validates and quotes without charging",
    ...pricedResources({
      amount: String(Math.round(X402_USD * 1_000_000)),
      priceUsd: X402_USD,
    }).map(
      r =>
        `- ${r.method} ${r.url}${r.url.endsWith("/mcp") ? " (JSON-RPC tools/call verify)" : ""} $${r.priceUsd} (${r.amount} atomic) [${r.skill}] free check: ${r.dryRun}`
    ),
    `- Pay to ${X402_PUBLISHED_PAY_TO} on eip155:8453; A2A card with per-skill prices: https://authichain.com/.well-known/agent-card.json`,
    "",
    "## Agent pay (x402)",
    `- Unpaid POST https://authichain.com/api/x402 returns HTTP 402 ($${X402_USD} USDC on Base)`,
    "- An empty JSON body is the unpaid HTTP 402. A non-UUID sealId is HTTP 400 before payment.",
    "- Canonical paid verify: POST https://authichain.com/api/v1/agent-verify",
    "",
    "## Drift Witness (did this change since my agent last checked?)",
    `- POST https://authichain.com/api/v1/agent-verify {"url":"https://example.com/"} ($${X402_USD} USDC on Base): fetched server-side (https, port 443, public hosts only, max 5 MB, 3 redirects, 10 s) and sha256-hashed`,
    '- Or POST {"sha256":"<64 hex>","label":"optional"} to witness a hash your agent computed',
    "- Returns an Ed25519-signed observation receipt: sha256, observedAt, firstSeenAt, lastSeenAt, observationCount, changedSinceLastObservation (null on first sight), previousSha256, contentFirstSeenAt, settlement",
    "- Keyed by normalized URL (or hash) across every caller, so a repeat call answers whether a doc, API, terms page, price list, model card or package file changed since anyone last checked",
    "- Unknowns, always: content_truth_not_assessed, publisher_identity_not_authenticated, single_vantage_point",
    '- Free check: POST https://authichain.com/api/v1/agent-verify?dry_run=true {"url":"https://example.com/"} validates only (https, port 443, public hosts via DNS); the URL is not fetched until the paid call. Nothing recorded, signed or charged',
    "- Free receipt lookup: GET https://authichain.com/api/v1/agent-verify/receipt/{id}; verify the JWS against https://authichain.com/.well-known/jwks.json",
    '- {"sealId":"<uuid>"} still returns the seal registry baseline, unchanged',
    "",
    "## Case Manifest (evidence reconstruction from hashes and metadata)",
    '- POST https://authichain.com/api/v1/case-manifest ($0.50 USDC on Base, 500000 atomic; unpaid HTTP 402) with {"case_id":"optional","files":[{"name","sha256","size?","date?","source?"}],"events?":[{"date","description","file_ref?"}],"claims?":[{"text","file_refs"}]}',
    "- Limits: 200 files, 500 events, 200 claims, body 256 KB. Over a limit or invalid input is refused before payment",
    "- Returns an Ed25519-signed (JWS) deterministic manifest (canonical file list + sha256), chronology linked to files, exception register (conflicts: same name/different hash, same hash/different names, event dated before its file, claim citing a missing file; gaps: unsupported claims or events, unreferenced files) and per-claim SUPPORTED / UNSUPPORTED / INCONCLUSIVE",
    "- Limits of the answer: documentary consistency check of caller-supplied hashes and metadata only; AuthiChain never sees file contents; not a certification, legal advice, or security audit",
    "- Free check: POST https://authichain.com/api/v1/case-manifest?dry_run=true validates the body and returns the output shape. Nothing analysed, signed, stored or charged",
    "- Verify the JWS against https://authichain.com/.well-known/jwks.json",
    "",
    "## Record retention (keep a receipt or record)",
    `- POST https://authichain.com/api/retain?plan=1y ($${RETAIN_PLANS["1y"].priceUsd}, ${RETAIN_PLANS["1y"].amount} atomic) or ?plan=8y ($${RETAIN_PLANS["8y"].priceUsd}, ${RETAIN_PLANS["8y"].amount} atomic) with any JSON record up to 64 KB; returns a record id and sha256`,
    "- Free export: GET https://authichain.com/api/retain/{id} until it expires. Free check: add &dry_run=true (validates size, returns the sha256; nothing stored or charged)",
    "",
    "## Payment receipt (prove one payment to your own payTo)",
    `- POST https://authichain.com/api/x402/receipt ($${RECEIPT_PRICE_USD}) with {"payTo","tx","issuedAt","signature"}; signature is personal_sign from payTo. Returns an Ed25519 JWS with chain facts and does_not_prove limits`,
    "- Free check: POST https://authichain.com/api/x402/receipt?dry_run=true validates the body and the payTo signature; no chain read, nothing signed or charged",
    "",
    "- Read https://authichain.com/api/x402/health first. paidVerify.bound false means HTTP 503 before settlement and no payment is taken.",
    "- Catalog: https://authichain.com/api/x402/catalog",
    "- Listing pack: https://authichain.com/api/x402/listing",
    "- Growth registry: https://authichain.com/api/x402/growth",
    "- Well-known catalog: https://authichain.com/.well-known/x402.json",
    "- Well-known catalog (same body): https://authichain.com/.well-known/x402",
    "- OpenAPI: https://authichain.com/openapi.json",
    "- API catalog (RFC 9727): https://authichain.com/.well-known/api-catalog",
    "- APIs.json: https://authichain.com/apis.yml (JSON: https://authichain.com/apis.json)",
    "- Onboarding descriptor: https://authichain.com/.well-known/api-onboarding",
    "- Errors are RFC 9457 application/problem+json (except the x402 402); types: https://authichain.com/problems",
    "- Paid POST accepts Idempotency-Key (a retry with the same key and proof is not charged twice) and ?dry_run=true (validates and quotes; never reads, uses a free call, or settles)",
    "- MCP: GET https://authichain.com/mcp (get_pricing free; tools/call verify is unpaid HTTP 402)",
    "- Docs: https://authichain.com/x402",
    "- Documentation: https://authichain.com/docs/gs1-digital-link",
    "- Verification: https://authichain.com/docs/verification",
    "- DPP architecture: https://authichain.com/docs/dpp-architecture",
    "- Examples: https://authichain.com/docs/examples",
    "",
    ...signalLinkLines(),
    "",
    "## Protocol (this host verifies)",
    "- Issuer: https://authichain.com/protocol/issuer.json",
    "- JWKS: https://authichain.com/protocol/jwks.json",
    "- Well-known JWKS: https://authichain.com/.well-known/jwks.json",
    "- Decision v1 verify: POST https://authichain.com/api/v1/attestation/verify",
    "- Living QR scan: GET https://authichain.com/qron/r/{object_id}",
    "- This host verifies the signature. A missing id is HTTP 404 presentation_not_found.",
    "- Published demonstration record, not a customer product: GET https://authichain.com/api/verify?id=polygon-anchor-1",
    "- Record JSON: https://authichain.com/protocol/examples/polygon-anchor-1.record.json",
    "- Anchor JSON: https://authichain.com/protocol/examples/polygon-anchor-1.anchor.json",
    "",
    "## Free tools",
    "- EU DPP readiness check (score, gaps, dated obligation): https://authichain.com/dpp-check",
    "- Same check for agents: MCP tools/call dpp_readiness_check on https://authichain.com/mcp",
    "- Battery passport gap map (e-bike / LMT example; passport required from 18 February 2027 under Regulation (EU) 2023/1542): https://authichain.com/battery-passport",
    "- Fictional Ed25519-signed LMT demonstration record (signed by bundled demo key https://authichain.com/battery-passport/sample.jwks.json, not live /.well-known/jwks.json; not an Article 77 passport): https://authichain.com/battery-passport/sample",
    "- Fictional e-bike battery walkthrough (not a document the $299 checkout sends): https://authichain.com/battery-passport/sample-audit",
    "- Proof-of-Support (human coffee, zero platform cut, not tax-deductible): https://authichain.com/coffee — GET Accept: application/json or ?rail=x402 returns HTTP 402 Base USDC (eip155:8453). Ed25519 receipts and Thanks for the coffee mint on verified Stripe Checkout; automated x402 facilitator settlement is not wired on /coffee yet. POST https://authichain.com/api/coffee/checkout creates a Stripe Checkout Session.",
    "",
    ...humanCheckout,
    "",
    ...whenToUseLines(),
    "",
    "## Positioning",
    "- AuthiChain is a trust and economic coordination layer for autonomous software.",
    "- Core domains: verifiable identity, explicit authorization, evidence, interoperability, execution accountability, and machine-to-machine commerce.",
    "- A discovery response, quote, agent-generated artifact, or internal test is not buyer acceptance, payment authorization, settlement, or independent verification.",
    "- A valid signature or registry match does not by itself establish physical authenticity, ownership, custody, or legal compliance.",
    "- AI Catalog: https://authichain.com/.well-known/ai-catalog.json",
    "- ARD manifest: https://authichain.com/.well-known/ard.json",
    "- MCP Server Card: https://authichain.com/.well-known/mcp/server-card.json",
    "- A2A Agent Card: https://authichain.com/.well-known/agent-card.json",
    "- Agent Store: https://authichain.com/api/agent-store/catalog",
    "- Positioning brief: https://authichain.com/authentic-agentic-economy",
  ].join("\n");
}

function whenToUseLines(): string[] {
  return [
    "## When to use this",
    "- Use AuthiChain when autonomous software needs discoverable trust capabilities, evidence verification, provenance context, or bounded economic coordination.",
    `- Pay $${X402_USD} USDC on Base per paid verify. Unpaid POST https://authichain.com/api/v1/agent-verify returns HTTP 402.`,
    "- Use free MCP tools get_pricing, verify_record, and dpp_readiness_check when you only need a quote or a demonstration record.",
    "- Humans buy the QRON Starter Pack ($29) or EU DPP Workspace ($299) on Stripe Payment Links listed above.",
  ];
}

function explicitMediaQuality(header: string, type: string): number {
  let best = 0;
  const wanted = type.toLowerCase();
  for (const part of header.split(",")) {
    const [rawType, ...params] = part
      .trim()
      .split(";")
      .map(s => s.trim());
    if (!rawType) continue;
    let q = 1;
    for (const p of params) {
      const m = /^q=([0-9.]+)$/i.exec(p);
      if (m) {
        const parsed = Number(m[1]);
        q = Number.isFinite(parsed) ? parsed : 0;
      }
    }
    if (rawType.toLowerCase() === wanted && q > best) best = q;
  }
  return best;
}

/** True only when Accept names text/markdown at least as strongly as text/html. */
export function prefersMarkdown(request: Request): boolean {
  const header = request.headers.get("Accept") ?? "";
  if (!/\btext\/markdown\b/i.test(header)) return false;
  const md = explicitMediaQuality(header, "text/markdown");
  const html = explicitMediaQuality(header, "text/html");
  return md > 0 && md >= html;
}

export function renderHomepageMarkdown(): string {
  return [
    renderLlmsTxt(),
    "",
    "## Offer (machine-readable)",
    "- WHAT IS SOLD: paid evidence check for agents — signed record, machine-readable verification result, explicit unknowns, and a settlement receipt.",
    `- WHAT IT COSTS: $${X402_USD} USDC on Base (50000 atomic).`,
    `- HOW TO PAY: unpaid POST https://authichain.com/api/v1/agent-verify returns HTTP 402; retry with X-PAYMENT or PAYMENT-SIGNATURE. payTo ${X402_PUBLISHED_PAY_TO}.`,
    "- WHAT YOU RECEIVE: JSON verify body from the seal registry.",
    "- HOW DELIVERY IS VERIFIED: settlement receipt in the paid response. A valid signature is not real-world truth. Unpaid empty body is 402; a non-UUID sealId is 400 before payment.",
    "- Human checkout: Starter Pack $29 at https://authichain.com/checkout/starter ; EU DPP Workspace $299 at https://authichain.com/checkout/dpp_readiness .",
  ].join("\n");
}

export function renderNotFoundMarkdown(pathname: string): string {
  return [
    "# 404 — Not Found",
    "",
    `\`${pathname}\` is not a page on authichain.com.`,
    "",
    "Agent catalog: https://authichain.com/llms.txt",
    `Paid verify: POST https://authichain.com/api/v1/agent-verify (unpaid HTTP 402, $${X402_USD} USDC on Base)`,
    "Human checkout: https://authichain.com/pricing",
    "x402 docs: https://authichain.com/x402",
  ].join("\n");
}

export function markdownResponse(
  body: string,
  status: number,
  method: string
): Response {
  return new Response(method === "HEAD" ? null : body, {
    status,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      Vary: "Accept",
      "Cache-Control": status === 404 ? "no-store" : "public, max-age=300",
    },
  });
}

export function tryHandleHomepageMarkdown(request: Request): Response | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const path = new URL(request.url).pathname;
  if (path !== "/" && path !== "") return null;
  if (!prefersMarkdown(request)) return null;
  return markdownResponse(renderHomepageMarkdown(), 200, request.method);
}

export function tryHandleLlmsTxt(request: Request): Response | null {
  const pathname = new URL(request.url).pathname;
  const isFull = isLlmsFullTxtPath(pathname);
  if (!isLlmsTxtPath(pathname) && !isFull) return null;
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Accept, MCP-Protocol-Version",
        "Access-Control-Max-Age": "86400",
        },
      });
  }
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const body = isFull ? renderLlmsFullTxt() : renderLlmsTxt();
  return new Response(request.method === "HEAD" ? null : body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Accept, MCP-Protocol-Version",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
