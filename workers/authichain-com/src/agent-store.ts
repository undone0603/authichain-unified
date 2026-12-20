import {
  x402Catalog,
  usdToAtomic,
  type X402CatalogBody,
} from "../../../src/lib/x402";
import {
  SIGNAL_TIER_NAMES,
  tierPriceUsd,
  type SignalTier,
} from "../../../src/lib/x402-tiers";
import { healthEnv, type X402Env } from "./x402-routes";
import {
  QUICKCHECK_SERVICE_ID,
  QUICKCHECK_ORDER_PATH,
  QUICKCHECK_PRICE_USD,
  tryHandleQuickCheckOrders,
  type QuickCheckEnv,
} from "./quickcheck-orders";

export const AGENT_STORE_VERSION = "0.2.0";
export const AGENT_STORE_CATALOG_PATH = "/api/agent-store/catalog";
export const AGENT_STORE_WELL_KNOWN_PATH = "/.well-known/ai-store.json";
export const AGENT_STORE_PAGE_PATH = "/agent-store";
export const AGENT_STORE_QUOTE_PATH = "/api/agent-store/quote";
const MANUAL_REVIEW_PRICE_USD = 250;
const MAX_QUOTE_BODY_BYTES = 8192;

export type AgentStoreCatalog = {
  schema: "https://authichain.com/schemas/agent-store/v0.1";
  version: typeof AGENT_STORE_VERSION;
  name: "AuthiChain Agent Store";
  description: string;
  status: "limited_live_mvp";
  origin: "https://authichain.com";
  discovery: Record<string, string>;
  services: Array<Record<string, unknown>>;
  purchaseRules: Record<string, unknown>;
  limits: string[];
  generatedAt: string;
};

export type QuoteResult = { isError: boolean; body: Record<string, unknown> };

function rejected(error: string): QuoteResult {
  return {
    isError: true,
    body: {
      status: "rejected",
      error,
      binding: false,
      accepted: false,
      payment_authorized: false,
      settled: false,
      side_effects: false,
    },
  };
}

function verifyAvailable(x402: X402CatalogBody): boolean {
  return (
    x402.ready === true && x402.paidVerify.bound === true && Boolean(x402.payTo)
  );
}

export function buildAgentStoreCatalog(
  x402: X402CatalogBody
): AgentStoreCatalog {
  const tiers = SIGNAL_TIER_NAMES.map(tier => {
    const price = tierPriceUsd(tier, x402.pricePerCall.usd);
    return {
      tier,
      currency: "USDC",
      price_usd: price,
      amount_atomic: usdToAtomic(price),
      scope:
        tier === "ping"
          ? "Registry existence only; does not verify the signature."
          : tier === "evidence"
            ? "Signature/validity baseline plus a SHA-256 digest of the returned answer."
            : "Signature/validity baseline; no real-world authenticity claim.",
    };
  });
  const dppCheckout = x402.humanCheckout.dppPaymentLink ?? null;
  const starterCheckout = x402.humanCheckout.starterPaymentLink ?? null;

  return {
    schema: "https://authichain.com/schemas/agent-store/v0.1",
    version: AGENT_STORE_VERSION,
    name: "AuthiChain Agent Store",
    description:
      "Machine-readable services for AI agents: free capabilities, live payment terms, signed $29 QuickCheck purchases, and non-binding quotes for human-reviewed work.",
    status: "limited_live_mvp",
    origin: "https://authichain.com",
    discovery: {
      catalog: "https://authichain.com" + AGENT_STORE_CATALOG_PATH,
      well_known: "https://authichain.com" + AGENT_STORE_WELL_KNOWN_PATH,
      human_page: "https://authichain.com" + AGENT_STORE_PAGE_PATH,
      mcp: "https://authichain.com/mcp",
      a2a_agent_card: "https://authichain.com/.well-known/agent-card.json",
      x402_catalog: "https://authichain.com/api/x402/catalog",
      x402_health: "https://authichain.com/api/x402/health",
    },
    services: [
      {
        service_id: "seal.verify",
        name: "Seal registry verification",
        category: "verification",
        buyer: "ai_agent",
        status: verifyAvailable(x402) ? "available" : "closed_until_rail_ready",
        fulfillment: "synchronous_api",
        description:
          "Checks a registered seal identifier against the configured registry and returns the protocol signature/validity result. It does not authenticate the physical object or prove title.",
        access: {
          mcp: {
            url: "https://authichain.com/mcp",
            tool: "verify",
            tiers: ["ping", "verify", "evidence"],
          },
          http: {
            method: "POST",
            url: "https://authichain.com/api/v1/agent-verify",
            payment_header: "X-PAYMENT or PAYMENT-SIGNATURE",
          },
        },
        payment: {
          rail: "x402",
          scheme: "exact",
          network: x402.network,
          chain_id: x402.chainId,
          asset: x402.asset,
          pay_to: x402.payTo,
          source_of_truth:
            "The HTTP 402 challenge and /api/x402/health are authoritative at call time.",
        },
        tiers,
        limitations: [
          "An absent registry record is not proof that an object is counterfeit.",
          "A valid signature does not establish physical authenticity, ownership, or custody.",
          "Do not pay if the live 402 terms, amount, recipient, or output scope differ from the buyer's approved limits.",
        ],
      },
      {
        service_id: "record.verify",
        name: "Signed provenance record verification",
        category: "verification",
        buyer: "ai_agent",
        status: "available",
        fulfillment: "synchronous_mcp",
        price_usd: 0,
        currency: "USD",
        access: {
          mcp: {
            url: "https://authichain.com/mcp/free",
            tool: "verify_record",
          },
        },
        description:
          "Free reference verifier for a signed AuthiChain protocol record and optional anchor. It does not inspect a physical product.",
      },
      {
        service_id: "dpp.readiness",
        name: "Digital Product Passport readiness check",
        category: "readiness",
        buyer: "ai_agent",
        status: "available",
        fulfillment: "synchronous_mcp",
        price_usd: 0,
        currency: "USD",
        access: {
          mcp: {
            url: "https://authichain.com/mcp/free",
            tool: "dpp_readiness_check",
          },
        },
        description:
          "Free informational readiness scoring and gap identification. Not legal advice, a passport, or a compliance certification.",
      },
      {
        service_id: "qron.scan",
        name: "Living QR presentation lookup",
        category: "presentation",
        buyer: "ai_agent",
        status: "available",
        fulfillment: "synchronous_mcp",
        price_usd: 0,
        currency: "USD",
        access: {
          mcp: {
            url: "https://authichain.com/mcp/free",
            tool: "scan_living_qr",
          },
        },
        description:
          "Reads an existing signed Living QR presentation. Does not create a QR or inspect a physical product.",
      },
      {
        service_id: "mcp.a2a.review.250",
        name: "MCP/A2A interoperability and evidence review",
        category: "human_reviewed_service",
        buyer: "ai_agent_or_business_operator",
        status: "quote_only_manual_acceptance",
        fulfillment: "human_reviewed",
        price_usd: MANUAL_REVIEW_PRICE_USD,
        currency: "USD",
        billing: "fixed_fee_bounded_pilot",
        deliverables: [
          "One agreed MCP/A2A workflow or endpoint reviewed",
          "Tool discovery and schema compatibility findings",
          "Bounded protocol and failure-path tests",
          "Evidence-linked findings and reproducible checks",
          "Human authorization-boundary review",
        ],
        acceptance:
          "Written scope acceptance and independently confirmed settled payment before work begins.",
        description:
          "A fixed-price, human-reviewed service. Not an unattended order and not a certification.",
      },
      {
        service_id: QUICKCHECK_SERVICE_ID,
        name: "MCP/A2A Agent QuickCheck",
        category: "automated_endpoint_review",
        buyer: "ai_agent",
        status: "payment_required",
        fulfillment: "automatic_read_only_report",
        price_usd: QUICKCHECK_PRICE_USD,
        currency: "USDC",
        payment: {
          rail: "base-usdc-transfer",
          network: "base",
          chain_id: 8453,
          asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          pay_to: "0x5db511706FB6317cd23A7655F67450c5AC6e6AA2",
          amount_atomic: "29000000",
          authorization: "EIP-191 personal_sign over exact order scope",
        },
        access: {
          order: {
            method: "POST",
            url: "https://authichain.com" + QUICKCHECK_ORDER_PATH,
            payment_required_status: 402,
          },
        },
        deliverables: [
          "One public HTTPS MCP endpoint or A2A Agent Card",
          "MCP initialize/tools/list or A2A Agent Card discovery checks",
          "Up to three selected tool/skill schema digests and availability findings",
          "JSON report and SHA-256 digest, returned after verified payment",
        ],
        limitations: [
          "No credentials, cookies, or secrets are accepted.",
          "No MCP tool is invoked and no A2A task is submitted.",
          "No production writes or external side effects are performed.",
        ],
        description:
          "Automatic fixed-scope protocol and schema check for one public MCP endpoint or A2A Agent Card. Payment is accepted only after buyer signature and Base USDC transfer verification.",
      },
      {
        service_id: "dpp.workspace",
        name: "EU DPP Readiness Workspace",
        category: "human_checkout",
        buyer: "human_operator",
        status: dppCheckout
          ? "human_checkout_available"
          : "checkout_not_published",
        fulfillment: "human_checkout",
        price_usd: x402.humanCheckout.dppUsd,
        currency: "USD",
        payment: { rail: "stripe", checkout: dppCheckout },
        description:
          "Human-completed Stripe checkout for the DPP workspace. Agent discovery does not authorize a purchase.",
      },
      {
        service_id: "qron.starter",
        name: "QRON Starter Pack",
        category: "human_checkout",
        buyer: "human_operator",
        status: starterCheckout
          ? "human_checkout_available"
          : "checkout_not_published",
        fulfillment: "human_checkout",
        price_usd: x402.humanCheckout.starterUsd,
        currency: "USD",
        payment: { rail: "stripe", checkout: starterCheckout },
        description:
          "Human-completed Stripe checkout. Not an AI-agent wallet purchase.",
      },
    ],
    purchaseRules: {
      quotes_are_binding: false,
      budget_is_payment_authorization: false,
      paid_api_payment:
        "x402 exact; the live HTTP 402 challenge is authoritative",
      manual_work:
        "written scope acceptance plus independently confirmed settled payment before work",
      human_checkout:
        "a human completes Stripe checkout; an agent quote does not authorize it",
      machine_agent_purchase:
        "The $29 QuickCheck returns HTTP 402, requires an EIP-191 buyer mandate, then an exact Base USDC transfer whose receipt is verified before automatic report generation.",
    },
    limits: [
      "This is a limited live catalog, not a general marketplace for arbitrary third-party services.",
      "Only seal.verify is an autonomous paid service in this catalog, limited to its stated verification output.",
      "The $29 QuickCheck is limited to public endpoint discovery and schema metadata; no tool invocation or A2A task execution occurs.",
      "Manual MCP/A2A review is quote-only and requires human scope acceptance and settled payment.",
      "Human Stripe products are human checkout; no agent is authorized to spend a human's card.",
      "No service claims physical authenticity unless its evidence and independent inspection support that exact claim.",
    ],
    generatedAt: new Date().toISOString(),
  };
}

export function quoteAgentService(
  input: unknown,
  catalog: AgentStoreCatalog,
  x402: X402CatalogBody
): QuoteResult {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return rejected("arguments_must_be_object");
  const args = input as Record<string, unknown>;
  const allowed = ["service_id", "tier", "max_budget_usd"];
  if (Object.keys(args).some(key => !allowed.includes(key)))
    return rejected("unsupported_terms");
  if (typeof args.service_id !== "string")
    return rejected("service_id_required");
  if (
    args.max_budget_usd !== undefined &&
    (typeof args.max_budget_usd !== "number" ||
      !Number.isFinite(args.max_budget_usd) ||
      args.max_budget_usd < 0 ||
      args.max_budget_usd > 1000000)
  )
    return rejected("invalid_budget");

  const service = catalog.services.find(
    item => item.service_id === args.service_id
  );
  if (!service) return rejected("unknown_service");
  const budget = args.max_budget_usd as number | undefined;

  if (service.service_id === "seal.verify") {
    const tier = (args.tier ?? "verify") as SignalTier;
    if (!(SIGNAL_TIER_NAMES as readonly string[]).includes(tier))
      return rejected("unknown_tier");
    const priceUsd = tierPriceUsd(tier, x402.pricePerCall.usd);
    const withinBudget = budget === undefined ? null : budget >= priceUsd;
    const available = verifyAvailable(x402);
    return {
      isError: false,
      body: {
        status: !available
          ? "unavailable"
          : withinBudget === false
            ? "do_not_pay_budget_below_price"
            : "non_binding_quote",
        service_id: service.service_id,
        tier,
        price_usd: priceUsd,
        currency: "USDC",
        amount_atomic: usdToAtomic(priceUsd),
        ...(budget !== undefined
          ? { max_budget_usd: budget, within_budget: withinBudget }
          : {}),
        x402: {
          scheme: "exact",
          network: x402.network,
          chain_id: x402.chainId,
          asset: x402.asset,
          pay_to: x402.payTo,
          resource: "https://authichain.com/api/v1/agent-verify",
          mcp_tool: "verify",
          authoritative_terms:
            "The HTTP 402 response at the requested resource is authoritative; re-check before signing.",
        },
        next_action: !available
          ? "do_not_pay_service_unavailable"
          : withinBudget === false
            ? "do_not_pay_budget_below_price"
            : "request_the_live_402_challenge_then_obtain_separate_buyer_payment_authorization",
        binding: false,
        accepted: false,
        payment_authorized: false,
        settled: false,
        side_effects: false,
      },
    };
  }

  const price = Number(service.price_usd ?? 0);
  const withinBudget = budget === undefined ? null : budget >= price;
  if (service.service_id === QUICKCHECK_SERVICE_ID) {
    return {
      isError: false,
      body: {
        status:
          withinBudget === false ? "do_not_proceed_budget_below_price" : "payment_required",
        service_id: service.service_id,
        price_usd: QUICKCHECK_PRICE_USD,
        amount_usdc: "29.00",
        amount_atomic: "29000000",
        currency: "USDC",
        network: "base",
        chain_id: 8453,
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        pay_to: "0x5db511706FB6317cd23A7655F67450c5AC6e6AA2",
        purchase_endpoint: "POST https://authichain.com" + QUICKCHECK_ORDER_PATH,
        required_authorization:
          "EIP-191 personal_sign by buyer_address over the returned order-specific mandate",
        settlement:
          "Exact Base USDC Transfer from the signed buyer to pay_to; canonical receipt and safe-block inclusion are verified before fulfillment.",
        ...(budget !== undefined
          ? { max_budget_usd: budget, within_budget: withinBudget }
          : {}),
        next_action:
          withinBudget === false
            ? "do_not_pay_budget_below_price"
            : "create_an_order_to_receive_the_HTTP_402_challenge_then_sign_and_pay_exactly_29_USDC",
        binding: false,
        accepted: false,
        payment_authorized: false,
        settled: false,
        side_effects: false,
      },
    };
  }
  if (service.service_id === "mcp.a2a.review.250") {
    return {
      isError: false,
      body: {
        status:
          withinBudget === false
            ? "do_not_proceed_budget_below_price"
            : "manual_acceptance_required",
        service_id: service.service_id,
        price_usd: price,
        currency: "USD",
        ...(budget !== undefined
          ? { max_budget_usd: budget, within_budget: withinBudget }
          : {}),
        required_gates: [
          "buyer confirms the interoperability/evidence problem",
          "buyer confirms purchasing authority and $250 budget",
          "written scope acceptance",
          "independently confirmed settled payment",
        ],
        next_action:
          withinBudget === false
            ? "do_not_proceed_budget_below_price"
            : "request_written_scope_and_buyer_authorization; no automated order or charge exists",
        binding: false,
        accepted: false,
        payment_authorized: false,
        settled: false,
        side_effects: false,
      },
    };
  }

  if (service.buyer === "human_operator") {
    return {
      isError: false,
      body: {
        status:
          withinBudget === false
            ? "do_not_proceed_budget_below_price"
            : "human_checkout_only",
        service_id: service.service_id,
        price_usd: price,
        currency: "USD",
        ...(budget !== undefined
          ? { max_budget_usd: budget, within_budget: withinBudget }
          : {}),
        checkout:
          (service.payment as { checkout?: string | null } | undefined)
            ?.checkout ?? null,
        next_action:
          "a human buyer must review terms and complete checkout; agent quote is not authorization",
        binding: false,
        accepted: false,
        payment_authorized: false,
        settled: false,
        side_effects: false,
      },
    };
  }

  return {
    isError: false,
    body: {
      status: "free_service",
      service_id: service.service_id,
      price_usd: 0,
      currency: "USD",
      next_action: "call_the_named_mcp_tool",
      binding: false,
      accepted: false,
      payment_authorized: false,
      settled: false,
      side_effects: false,
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      "CDN-Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

function escapeHtml(value: unknown): string {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return String(value ?? "").replace(
    /[&<>"']/g,
    char => entities[char] ?? char
  );
}

export function renderAgentStorePage(catalog: AgentStoreCatalog): string {
  const cards = catalog.services
    .map(service => {
      const price =
        typeof service.price_usd === "number"
          ? service.price_usd === 0
            ? "Free"
            : "$" + service.price_usd.toFixed(2)
          : "See live terms";
      const currency = service.currency === "USDC" ? " USDC" : "";
      return (
        '<article><div class="meta"><span>' +
        escapeHtml(service.category) +
        "</span><span>" +
        escapeHtml(String(service.status ?? "unknown").replace(/_/g, " ")) +
        "</span></div><h2>" +
        escapeHtml(service.name) +
        "</h2><p>" +
        escapeHtml(service.description) +
        "</p><strong>" +
        price +
        currency +
        "</strong></article>"
      );
    })
    .join("");
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    "<title>AuthiChain Agent Store</title>",
    '<meta name="description" content="Governed machine-readable services for AI agents.">',
    "<style>:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0b1220;color:#eef3fc;font:16px/1.6 system-ui,sans-serif}main{max-width:1040px;margin:0 auto;padding:48px 22px 72px}a{color:#9ed4ff}h1{font-size:clamp(2.2rem,6vw,4rem);line-height:1.05;margin:8px 0 18px}.eyebrow{color:#9ed4ff;text-transform:uppercase;letter-spacing:.12em;font-size:.8rem}.lede{max-width:760px;color:#c3ccda;font-size:1.15rem}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;margin:30px 0}.grid article{border:1px solid #304057;border-radius:16px;padding:20px;background:#131f31}.meta{display:flex;justify-content:space-between;gap:12px;color:#9aaabd;text-transform:uppercase;font-size:.72rem;letter-spacing:.06em}h2{font-size:1.22rem;line-height:1.25}.machine{border:1px solid #304057;border-radius:16px;padding:22px;background:#101a2b;margin-top:28px}.machine code{overflow-wrap:anywhere;color:#9ed4ff}.rule{color:#aeb9ca;font-size:.92rem}footer{border-top:1px solid #304057;margin-top:42px;padding-top:20px;color:#9aaabd;font-size:.9rem}</style>",
    '</head><body><main><div class="eyebrow">Machine-readable services · ' +
      AGENT_STORE_VERSION +
      "</div>",
    "<h1>AuthiChain Agent Store</h1>",
    '<p class="lede">A digital service vending machine for AI agents. Discover capabilities, inspect prices and limits, request non-binding quotes, or buy the $29 MCP/A2A QuickCheck with an exact signed Base USDC mandate.</p>',
    '<div class="grid">' + cards + "</div>",
    '<section class="machine"><h2>Connect an agent</h2>',
    '<p>Machine catalog: <a href="' +
      AGENT_STORE_WELL_KNOWN_PATH +
      '"><code>' +
      AGENT_STORE_WELL_KNOWN_PATH +
      '</code></a> · API: <a href="' +
      AGENT_STORE_CATALOG_PATH +
      '"><code>' +
      AGENT_STORE_CATALOG_PATH +
      "</code></a></p>",
    "<p>MCP endpoint: <code>https://authichain.com/mcp</code></p>",
    "<pre>tools: discover_services, quote_service\nPOST " +
      AGENT_STORE_QUOTE_PATH +
      '\n{\n  "service_id": "mcp.a2a.quickcheck.29",\n  "max_budget_usd": 29\n}\n\nPOST " +
      QUICKCHECK_ORDER_PATH +
      '\n{\n  "protocol": "mcp",\n  "endpoint_url": "https://agent.example.org/mcp",\n  "buyer_address": "0x..."\n}</pre>',
    '<p class="rule">QuickCheck returns HTTP 402 with an order-specific EIP-191 mandate. The buyer signs those exact terms, sends 29.00 USDC on Base, and submits the transaction hash for independent verification. Discovery and quotes do not authorize payment. This report does not invoke tools or submit A2A tasks.</p></section>',
    "<footer>AuthiChain is a brand. Service capability and payment status are reported per endpoint. A signed or paid result does not establish facts outside its stated verification scope.</footer>",
    "</main></body></html>",
  ].join("");
}

async function readBoundedBody(request: Request): Promise<string | null> {
  const claimedLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(claimedLength) && claimedLength > MAX_QUOTE_BODY_BYTES)
    return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_QUOTE_BODY_BYTES) {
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

export async function tryHandleAgentStore(
  request: Request,
  env?: X402Env
): Promise<Response | null> {
  const commerceResponse = await tryHandleQuickCheckOrders(
    request,
    env as (X402Env & QuickCheckEnv) | undefined
  );
  if (commerceResponse) return commerceResponse;
  const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
  const isCatalog =
    path === AGENT_STORE_CATALOG_PATH || path === AGENT_STORE_WELL_KNOWN_PATH;
  const isQuote = path === AGENT_STORE_QUOTE_PATH;
  const isPage = path === AGENT_STORE_PAGE_PATH;
  if (!isCatalog && !isQuote && !isPage) return null;
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      },
    });
  }
  if (isCatalog || isPage) {
    if (request.method !== "GET" && request.method !== "HEAD")
      return json({ error: "method_not_allowed" }, 405);
    const catalog = buildAgentStoreCatalog(await x402Catalog(healthEnv(env)));
    if (isPage) {
      return new Response(
        request.method === "HEAD" ? null : renderAgentStorePage(catalog),
        {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "private, no-store",
            "X-Robots-Tag": "index, follow",
          },
        }
      );
    }
    return new Response(
      request.method === "HEAD" ? null : JSON.stringify(catalog),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "private, no-store",
          "CDN-Cache-Control": "no-store",
        },
      }
    );
  }
  if (request.method !== "POST")
    return json({ error: "method_not_allowed" }, 405);
  const raw = await readBoundedBody(request);
  if (raw === null) return json({ error: "request_too_large" }, 413);
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const x402 = await x402Catalog(healthEnv(env));
  const quote = quoteAgentService(input, buildAgentStoreCatalog(x402), x402);
  return json(quote.body, quote.isError ? 400 : 200);
}
