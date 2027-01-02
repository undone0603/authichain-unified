/**
 * x402 on the landing worker so GET /api/x402 and /api/x402/health go live
 * via Deploy authichain-com, without waiting for gated edge-router deploys.
 *
 * Must run BEFORE APP_PREFIXES proxy — /api is otherwise forwarded to
 * authichain-edge-router, whose unmounted GET /api/* falls through to ASSETS
 * and answers an empty 404.
 *
 * GET  /api/x402 + /api/x402/health + /api/v1/agent-verify → 200 health
 *      (not_configured is OK — GET must not 404). `freeCalls` says whether
 *      the daily UUID allowance is armed. It never includes the salt or keys.
 * GET  /api/x402/catalog + /.well-known/x402 + /.well-known/x402.json → machine catalog
 * GET  /api/x402/listing → PayAPI-ready pack copied from health
 * GET  /api/x402/growth → directories + skills + sisters
 * GET  /.well-known/agent-card.json (+ agent.json) → A2A Agent Card
 *      with skills and x402 payment metadata. No contact email. No ERC-8004.
 * POST /api/a2a → A2A 1.0 JSON-RPC. Does not settle a payment.
 * GET  /.well-known/lumi-monitor.txt → Lumi Watch-trial domain proof.
 * GET  /openapi.json → OpenAPI 3.1 with x-payment-info
 * POST /api/x402 + /api/v1/agent-verify → 402 challenge when unpaid. A paid
 *      call reads auth_seals on this worker when SUPABASE_URL and a key are
 *      set (src/lib/paid-seal-verify.ts) and settles only after that read.
 *      Otherwise it forwards over VERIFY_APP. With neither, 503
 *      registry_not_bound before any settlement (X402_REGISTRY_NOT_BOUND).
 *      The bazaar example UUID and the stale PayAI sample `demo` are never a
 *      free 200: crawlers POST those bodies and treat 2xx as payability=free.
 *      Real UUIDs still get 3/IP/UTC-day. Empty unpaid POST stays 402.
 *
 * Do not rebind X402_PAY_TO away from the owner-authorized treasury
 * 0xC0D26735fd9e868eacc60400ef3171Fa4161177f. Do not rebind
 * X402_FACILITATOR_URL / X402_USDC_ASSET.
 */
import {
  buildPaymentRequired,
  forwardPaidVerify,
  parsePaymentHeader,
  readPaymentProofHeader,
  X402_REGISTRY_NOT_BOUND,
  X402_RESOURCE_DESCRIPTION,
  isDiscoveryExampleSealId,
  LUMI_MONITOR_VERIFY_LINE,
  x402AgentCard,
  x402Catalog,
  x402HealthReport,
  x402OpenApiDocument,
  signalOpenApiOverlay,
  x402PriceUsd,
  x402AdvertisedFacilitator,
  type X402EnvVars,
  type X402HealthEnv,
  type X402VerifyBinding,
} from "../../../src/lib/x402";
import { signalFanoutInstructions } from "./signal-link";
import {
  RECEIPT_AMOUNT_ATOMIC,
  RECEIPT_DESCRIPTION,
  RECEIPT_PATH,
  RECEIPT_PRICE_USD,
  RECEIPT_TAGS,
  receiptOpenApiPaths,
} from "./x402-receipt";
import { applyX402PricingAgentCard } from "./agent-card-pricing";
import { applyAgentsMdAndStewardshipAgentCard } from "./agents-md";
import {
  isRetainPath,
  retentionExtension,
  tryHandleRetain,
  type RetainOptions,
} from "./x402-retain";
import {
  applyRetentionCatalog,
  applyRetentionOpenApi,
} from "./x402-retain-discovery";
import {
  A2A_RPC_PATH,
  a2aMethodList,
  handleA2aJsonRpc,
  memoryA2aStore,
} from "../../../src/lib/a2a-jsonrpc";
import { growthDiscovery, x402ListingPack } from "../../../src/lib/x402-growth";
import {
  EVIDENCE_PRICE_USD,
  PING_PRICE_USD,
  resolveTierRequest,
} from "../../../src/lib/x402-tiers";
import {
  dppFirstEngagementOffer,
  listedPlans,
  planPaymentLink,
} from "../../../src/lib/plans";
import { sealBaseline } from "../../../src/lib/seal-baseline";
import {
  readSeal,
  guardedForward,
  scopedReplayStore,
  resolvePaidSealVerify,
  type ReplayStore,
  sealLookupCredentials,
  type SealLookupEnv,
} from "../../../src/lib/paid-seal-verify";
import {
  coerceSealBody,
  parseSealRequest,
  unpaidSealRefusal,
} from "../../../src/lib/agent-verify";
import {
  claimFreeCall,
  FREE_CALLS_HEADER,
  freeDailyCalls,
  supabaseFreeTierStore,
  type FreeTierStore,
} from "../../../src/lib/x402-free-tier";
import {
  IDEMPOTENCY_HEADER,
  isDryRun,
  problemResponse,
  toProblemResponse,
  withIdempotency,
  withRateLimitHeaders,
  type IdempotencyStore,
} from "./agent-readiness";
import { enrichOpenApiForAgents } from "./openapi-agent-readiness";
import {
  DRIFT_WITNESS_DESCRIPTION,
  DRIFT_WITNESS_TAGS,
  driftWitnessDiscovery,
  isWitnessReceiptPath,
  paidWitnessHook,
  parseWitnessRequest,
  witnessDryRun,
  witnessReceiptResponse,
  WITNESS_ISSUER,
  type WitnessEnv,
  type WitnessOptions,
} from "./drift-witness";
import { counterpartyFromBody } from "./erc8004-trust-screen";
import {
  applyDriftWitnessAgentCard,
  applyDriftWitnessOpenApi,
  applyDriftWitnessCatalog,
} from "./drift-witness-discovery";
import {
  CASE_MANIFEST_DESCRIPTION,
  CASE_MANIFEST_LEDGER,
  CASE_MANIFEST_PATH,
  CASE_MANIFEST_PRICE_USD,
  CASE_MANIFEST_TAGS,
  caseManifestDiscovery,
  caseManifestDryRun,
  paidCaseManifestHook,
  type CaseManifestOptions,
} from "./case-manifest";
import {
  applyCaseManifestAgentCard,
  applyCaseManifestCatalog,
  applyCaseManifestListing,
  applyCaseManifestOpenApi,
} from "./case-manifest-discovery";

export type X402Env = X402EnvVars &
  SealLookupEnv &
  WitnessEnv & {
    X402_FREE_DAILY_CALLS?: string;
    X402_FREE_IP_SALT?: string;
    /** [vars] in wrangler.toml; edge router derives the same via paidVerifyPath. */
    X402_PAID_VERIFY_PATH?: string;
    /** KV namespace for the x402 replay guard (CFA-343). */
    X402_REPLAY_KV?: ReplayStore;
  };

/** Test seams: inject the free-tier counter store and clock. */
export type X402Options = {
  freeStore?: FreeTierStore | null;
  now?: Date;
  fetchImpl?: typeof fetch;
  replayStore?: ReplayStore | null;
  /** Idempotency-Key answer cache; defaults to X402_REPLAY_KV (scoped). */
  idempotencyStore?: IdempotencyStore | null;
  /** Drift Witness seams: store, target fetch, DNS, signer, clock, ids. */
  witness?: WitnessOptions;
  /** Case Manifest seams: signer, clock, ids. */
  caseManifest?: CaseManifestOptions;
  /** Record retention seams: store, clock, ids. */
  retain?: RetainOptions;
};

/**
 * authichain-com's 402 discovery. The verify tier advertises the Drift
 * Witness body ({"url": ...}); ping and evidence keep the seal listing
 * because they do not take a witness body. Price/payTo/asset unchanged.
 */
function discoveryFor(tier: string): {
  description: string;
  discovery?: ReturnType<typeof driftWitnessDiscovery>;
  tags?: readonly string[];
  facilitator: string;
  extraExtensions: Record<string, unknown>;
} {
  // Every 402 on this worker advertises accepts[].extra.facilitator, the same
  // value as root x-facilitator in /openapi.json, and the retention add-on as
  // a top-level extensions entry (never a second accepts[] entry).
  const facilitator = x402AdvertisedFacilitator();
  const extraExtensions = retentionExtension();
  return tier === "verify"
    ? {
        description: DRIFT_WITNESS_DESCRIPTION,
        discovery: driftWitnessDiscovery(),
        tags: DRIFT_WITNESS_TAGS,
        facilitator,
        extraExtensions,
      }
    : { description: X402_RESOURCE_DESCRIPTION, facilitator, extraExtensions };
}

const JSON_HEADERS = {
  "Cache-Control": "private, no-store",
  "CDN-Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
};

function json(
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

// Public, unauthenticated A2A demonstration: bound memory consumption before
// parsing JSON or constructing tasks. No auth/tenant scoped persistence exists.
const MAX_ANONYMOUS_A2A_BYTES = 64 * 1024;

async function readBoundedA2aBody(request: Request): Promise<string | null> {
  const claimedLength = request.headers.get("content-length");
  if (claimedLength && Number(claimedLength) > MAX_ANONYMOUS_A2A_BYTES) {
    return null;
  }
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_ANONYMOUS_A2A_BYTES) {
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

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.replace(/\/+$/, "");
  }
  return pathname;
}

export function isX402Path(pathname: string): boolean {
  const p = normalizePath(pathname);
  return (
    p === "/api/x402" ||
    p === "/api/x402/health" ||
    p === "/api/x402/catalog" ||
    p === "/api/x402/listing" ||
    p === "/api/x402/growth" ||
    p === "/api/v1/agent-verify" ||
    p === CASE_MANIFEST_PATH ||
    isRetainPath(p) ||
    isWitnessReceiptPath(p) ||
    p === "/.well-known/x402" ||
    p === "/.well-known/x402.json" ||
    p === "/.well-known/agent-card.json" ||
    p === "/.well-known/agent.json" ||
    p === "/.well-known/plans.json" ||
    p === "/.well-known/rate-limits.json" ||
    p === "/.well-known/openapi-overlay.json" ||
    p === A2A_RPC_PATH ||
    p === "/.well-known/lumi-monitor.txt" ||
    p === "/openapi.json" ||
    p === "/.well-known/openapi.json"
  );
}

function isHealthPath(pathname: string): boolean {
  return normalizePath(pathname) === "/api/x402/health";
}

function isCatalogPath(pathname: string): boolean {
  const p = normalizePath(pathname);
  return (
    p === "/api/x402/catalog" ||
    p === "/.well-known/x402.json" ||
    p === "/.well-known/x402"
  );
}

function isListingPath(pathname: string): boolean {
  return normalizePath(pathname) === "/api/x402/listing";
}

function isGrowthPath(pathname: string): boolean {
  return normalizePath(pathname) === "/api/x402/growth";
}

function isAgentCardPath(pathname: string): boolean {
  const p = normalizePath(pathname);
  return (
    p === "/.well-known/agent-card.json" || p === "/.well-known/agent.json"
  );
}

function isLumiMonitorPath(pathname: string): boolean {
  return normalizePath(pathname) === "/.well-known/lumi-monitor.txt";
}

function lumiMonitorResponse(method: string): Response {
  const headers = {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "private, no-store",
    "CDN-Cache-Control": "no-store",
  };
  if (method.toUpperCase() === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return new Response(`${LUMI_MONITOR_VERIFY_LINE}\n`, {
    status: 200,
    headers,
  });
}

function isOpenApiPath(pathname: string): boolean {
  return (
    normalizePath(pathname) === "/openapi.json" ||
    normalizePath(pathname) === "/.well-known/openapi.json"
  );
}

function isPlansPath(pathname: string): boolean {
  return normalizePath(pathname) === "/.well-known/plans.json";
}

function isRateLimitsPath(pathname: string): boolean {
  return normalizePath(pathname) === "/.well-known/rate-limits.json";
}

function isOpenApiOverlayPath(pathname: string): boolean {
  return normalizePath(pathname) === "/.well-known/openapi-overlay.json";
}

function isPaidPath(pathname: string): boolean {
  const p = normalizePath(pathname);
  return p === "/api/x402" || p === "/api/v1/agent-verify";
}

function hydrateX402(env?: X402Env) {
  if (!env) return;
  const keys: Array<keyof X402EnvVars> = [
    "X402_PAY_TO",
    "X402_FACILITATOR_URL",
    "X402_NETWORK",
    "X402_CHAIN_ID",
    "X402_USDC_ASSET",
    "X402_PRICE_USD",
    "X402_DAILY_CAP_USD",
    "PAYAI_API_KEY_ID",
    "PAYAI_API_KEY_SECRET",
  ];
  for (const name of keys) {
    const value = env[name];
    if (value && !process.env[name]) process.env[name] = value;
  }
}

export function healthEnv(env?: X402Env): X402HealthEnv {
  return {
    X402_PAY_TO: env?.X402_PAY_TO || process.env.X402_PAY_TO,
    X402_FACILITATOR_URL:
      env?.X402_FACILITATOR_URL || process.env.X402_FACILITATOR_URL,
    X402_NETWORK: env?.X402_NETWORK || process.env.X402_NETWORK,
    X402_CHAIN_ID: env?.X402_CHAIN_ID || process.env.X402_CHAIN_ID,
    X402_USDC_ASSET: env?.X402_USDC_ASSET || process.env.X402_USDC_ASSET,
    X402_PRICE_USD: env?.X402_PRICE_USD || process.env.X402_PRICE_USD,
    X402_DAILY_CAP_USD:
      env?.X402_DAILY_CAP_USD || process.env.X402_DAILY_CAP_USD,
    X402_PAID_VERIFY_PATH: env?.X402_PAID_VERIFY_PATH,
  };
}

export type X402FreeCallsHealth = {
  armed: boolean;
  limit: number;
  window: "utc_day";
  requires: "sealId UUID";
};

/**
 * Public view of the daily free allowance. Armed only when this worker can
 * actually grant a call: a service-role registry, a non-empty IP salt, and
 * a positive limit. The salt and keys stay out of the JSON.
 */
export function x402FreeCallsHealth(env?: X402Env): X402FreeCallsHealth {
  const limit = freeDailyCalls(env?.X402_FREE_DAILY_CALLS);
  const salt = (env?.X402_FREE_IP_SALT || "").trim();
  const creds = sealLookupCredentials(env);
  const armed = salt.length > 0 && creds?.role === "service" && limit > 0;
  return {
    armed,
    limit: armed ? limit : 0,
    window: "utc_day",
    requires: "sealId UUID",
  };
}

async function healthResponse(env?: X402Env): Promise<Response> {
  hydrateX402(env);
  const report = await x402HealthReport(healthEnv(env));
  return json(200, { ...report, freeCalls: x402FreeCallsHealth(env) });
}

const X402_OPENAPI_GUIDANCE =
  "AuthiChain serves pay-per-call x402 v2 endpoints settled in USDC on Base (eip155:8453): GET/POST /api/x402 and /api/v1/agent-verify ($0.05), GET/POST /api/x402/receipt ($0.01), POST /api/v1/case-manifest ($0.50), and POST /api/retain?plan=1y|8y ($0.01 for 1y, $0.047 for 8y; append ?plan= for the live HTTP 402 quote). Unpaid calls to paid endpoints return HTTP 402 with the authoritative PAYMENT-REQUIRED challenge; retry with PAYMENT-SIGNATURE or X-PAYMENT. Free discovery routes include GET /api/x402/health, GET /api/x402/catalog, GET /.well-known/x402, GET /api/retain, GET /api/retain/{id}, and GET /mcp (POST /mcp and POST /api/mcp provide MCP tools/call with free discovery tools and paid verify). Signal endpoints (/api/x402/signal and /api/x402/pass) live on https://signal.authichain.com.";

const X402SCAN_DEAD_ORIGIN_PATHS = new Set([
  "/api/x402/signal",
  "/api/x402/pass",
]);
const NON_402_MCP_PATHS = new Set(["/mcp", "/api/mcp"]);

function normalizePaymentProtocols(
  obj: Record<string, unknown>
): Record<string, unknown> {
  const protocols = obj.protocols;
  if (!Array.isArray(protocols)) return obj;
  return {
    ...obj,
    protocols: protocols.map(p => (typeof p === "string" ? { [p]: {} } : p)),
  };
}

function applyX402ScanOriginComplianceOpenApi(
  doc: Record<string, unknown>
): Record<string, unknown> {
  const rawInfo = (
    doc.info && typeof doc.info === "object" ? doc.info : {}
  ) as Record<string, unknown>;
  const info = { ...rawInfo, "x-guidance": X402_OPENAPI_GUIDANCE };
  const rawPaths = (
    doc.paths && typeof doc.paths === "object" ? doc.paths : {}
  ) as Record<string, Record<string, unknown>>;
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [pathKey, pathItem] of Object.entries(rawPaths)) {
    if (X402SCAN_DEAD_ORIGIN_PATHS.has(pathKey)) continue;
    if (!pathItem || typeof pathItem !== "object") continue;
    const nextItem: Record<string, unknown> = {};
    for (const [method, op] of Object.entries(pathItem)) {
      if (op && typeof op === "object" && !Array.isArray(op)) {
        const opObj = op as Record<string, unknown>;
        const pi = opObj["x-payment-info"];
        if (pi && typeof pi === "object" && !Array.isArray(pi)) {
          nextItem[method] = {
            ...opObj,
            "x-payment-info": normalizePaymentProtocols(
              pi as Record<string, unknown>
            ),
          };
          continue;
        }
      }
      nextItem[method] = op;
    }
    paths[pathKey] = nextItem;
  }
  return { ...doc, info, paths };
}

async function catalogResponse(
  env?: X402Env,
  includeInstructions = false
): Promise<Response> {
  hydrateX402(env);
  const baseCatalog = applyRetentionCatalog(
    applyCaseManifestCatalog(
      applyDriftWitnessCatalog(await x402Catalog(healthEnv(env)))
    )
  );
  const receiptUrl = `https://authichain.com${RECEIPT_PATH}`;
  const catalog = {
    ...baseCatalog,
    endpoints: [
      ...baseCatalog.endpoints.filter(
        e => e.path !== RECEIPT_PATH && !NON_402_MCP_PATHS.has(e.path)
      ),
      {
        method: "GET",
        path: RECEIPT_PATH,
        paid: true,
        description: `${RECEIPT_DESCRIPTION} Unpaid GET returns HTTP 402 quote.`,
        priceUsd: RECEIPT_PRICE_USD,
        priceAtomic: RECEIPT_AMOUNT_ATOMIC,
        unpaidStatus: 402,
        answersPaidCalls: true,
        url: receiptUrl,
        resource: receiptUrl,
        tags: [...RECEIPT_TAGS],
      },
      {
        method: "POST",
        path: RECEIPT_PATH,
        paid: true,
        description: RECEIPT_DESCRIPTION,
        priceUsd: RECEIPT_PRICE_USD,
        priceAtomic: RECEIPT_AMOUNT_ATOMIC,
        unpaidStatus: 402,
        answersPaidCalls: true,
        url: receiptUrl,
        resource: receiptUrl,
        tags: [...RECEIPT_TAGS],
      },
    ],
  };
  return json(
    200,
    includeInstructions
      ? { ...catalog, instructions: signalFanoutInstructions() }
      : catalog,
    DISCOVERY_CORS_HEADERS
  );
}

async function listingResponse(env?: X402Env): Promise<Response> {
  hydrateX402(env);
  const health = await x402HealthReport(healthEnv(env));
  return json(200, applyCaseManifestListing(x402ListingPack(health)));
}

async function growthResponse(env?: X402Env): Promise<Response> {
  hydrateX402(env);
  const health = await x402HealthReport(healthEnv(env));
  return json(200, growthDiscovery(health));
}
const DISCOVERY_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, MCP-Protocol-Version",
};
const PUBLIC_DISCOVERY_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=300",
  "CDN-Cache-Control": "public, max-age=300",
};

async function agentCardResponse(env?: X402Env): Promise<Response> {
  hydrateX402(env);
  return json(
    200,
    applyAgentsMdAndStewardshipAgentCard(
      applyX402PricingAgentCard(
        applyCaseManifestAgentCard(
          applyDriftWitnessAgentCard(await x402AgentCard(healthEnv(env)))
        )
      )
    ),
    { ...DISCOVERY_CORS_HEADERS, ...PUBLIC_DISCOVERY_CACHE_HEADERS }
  );
}

async function openApiResponse(env?: X402Env): Promise<Response> {
  hydrateX402(env);
  const doc = await x402OpenApiDocument(healthEnv(env));
  // CD-23: POST /api/x402/receipt ($0.01) lives in x402-receipt.ts.
  // Agent-readiness: problem+json errors, Idempotency-Key, dry_run,
  // RateLimit headers, x402 security schemes and examples.
  return json(
    200,
    (() => {
      const facilitatorUrl = env?.X402_FACILITATOR_URL?.trim();
      const enriched = applyX402ScanOriginComplianceOpenApi(
        applyRetentionOpenApi(
          applyCaseManifestOpenApi(
            applyDriftWitnessOpenApi(
              enrichOpenApiForAgents(
                {
                  ...doc,
                  paths: { ...doc.paths, ...receiptOpenApiPaths() },
                },
                { freeDailyCalls: x402FreeCallsHealth(env).limit }
              )
            )
          )
        )
      );
      return facilitatorUrl
        ? { ...enriched, "x-facilitator": facilitatorUrl }
        : enriched;
    })(),
    { ...DISCOVERY_CORS_HEADERS, ...PUBLIC_DISCOVERY_CACHE_HEADERS }
  );
}

async function rateLimitsResponse(env?: X402Env): Promise<Response> {
  hydrateX402(env);
  const health = await x402HealthReport(healthEnv(env));
  const free = x402FreeCallsHealth(env);
  return json(200, {
    schema: "https://authichain.com/schemas/rate-limits/v1",
    version: "1.0.0",
    generatedAt: health.timestamp,
    policies: [
      {
        id: "agent-verify-free-daily-allowance",
        endpoint: "POST /api/v1/agent-verify",
        scope: "free calls only",
        configuredLimitPerClient: freeDailyCalls(env?.X402_FREE_DAILY_CALLS),
        effectiveLimitPerClient: free.limit,
        unit: "calls",
        window: "utc_day",
        armed: free.armed,
        clientKey:
          "CF-Connecting-IP; IPv6 reduced to /64; SHA-256 hashed with a per-UTC-day salt",
        requirements: [
          "X402_FREE_IP_SALT configured",
          "Supabase service-role registry credentials configured",
          "positive X402_FREE_DAILY_CALLS limit",
        ],
        exhaustedBehavior: "HTTP 402 (normal paid challenge)",
        failClosed: true,
      },
      {
        id: "x402-per-payer-daily-spend-cap",
        endpoint: "paid x402 verification",
        scope: "per payer",
        maximumSpend: { amount: health.dailyCapUsd, currency: "USD" },
        window: "rolling_24h",
        configuredBy: "X402_DAILY_CAP_USD",
        enforcement: "paid verification path",
      },
      ...["signal", "pass"].map(name => ({
        id: "signal-" + name + "-per-call-payment",
        endpoint: "GET https://signal.authichain.com/api/x402/" + name,
        scope: "per accepted request",
        requestFrequencyLimit: null,
        paymentRequiredPerAcceptedCall: true,
        quoteAuthority: "live HTTP 402 challenge",
        note: "No fixed request-frequency quota is published in the Signal OpenAPI; each accepted resource call is separately payable.",
      })),
    ],
    disclosure:
      "A null requestFrequencyLimit means no fixed request-count cap is published here; it is not a guarantee that the operator has no abuse controls. Current paid amounts are always taken from the live challenge.",
  });
}

function openApiOverlayResponse(): Response {
  return json(200, signalOpenApiOverlay());
}

async function plansResponse(env?: X402Env): Promise<Response> {
  hydrateX402(env);
  const health = await x402HealthReport(healthEnv(env));
  const brands = ["qron", "strainchain", "musa"] as const;
  const plans = brands.flatMap(brand =>
    listedPlans(brand).map(plan => ({
      id: plan.id,
      name: plan.name,
      brand,
      description: plan.description,
      price: {
        amount: plan.price,
        currency: "USD",
        billing:
          plan.price === 0
            ? "free"
            : plan.stripe_mode === "subscription"
              ? "subscription"
              : "one_time",
        suffix: plan.price_suffix ?? null,
      },
      entitlements: { generations: plan.generations },
      checkoutUrl: planPaymentLink(plan.id) ?? null,
      features: [...plan.features],
    }))
  );
  return json(200, {
    schema: "https://authichain.com/schemas/plans/v1",
    version: "1.0.0",
    generatedAt: health.timestamp,
    currency: "USD",
    source: "src/lib/plans.ts",
    plans,
    introductoryOffers: [dppFirstEngagementOffer()],
    apiServices: [
      {
        id: "authichain.x402.verify",
        endpoint: "https://authichain.com/api/v1/agent-verify",
        method: "POST",
        payment: {
          protocol: "x402",
          network: health.network,
          asset: health.asset,
          priceSource: "live HTTP 402 challenge",
          tiers: {
            ping: { amount: PING_PRICE_USD, currency: "USD" },
            verify: { amount: health.pricePerCall.usd, currency: "USD" },
            evidence: { amount: EVIDENCE_PRICE_USD, currency: "USD" },
          },
        },
        availability: health.paidVerify,
      },
      {
        id: "authichain.signal.tape",
        endpoint: "https://signal.authichain.com/api/x402/signal",
        method: "GET",
        payment: {
          protocol: "x402",
          quoteRequiredAtCallTime: true,
          quoteSource: "HTTP 402 challenge",
        },
      },
      {
        id: "authichain.signal.pass",
        endpoint: "https://signal.authichain.com/api/x402/pass",
        method: "GET",
        payment: {
          protocol: "x402",
          quoteRequiredAtCallTime: true,
          quoteSource: "HTTP 402 challenge",
        },
      },
    ],
    paymentDisclosure:
      "Discovery metadata is not authorization to pay. The live HTTP 402 challenge controls exact amount, network, asset, recipient and settlement terms.",
  });
}

function parseJsonObject(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Free daily allowance (X402_FREE_DAILY_CALLS, default 3 per client IP per
 * UTC day). Returns null when the caller must pay; never settles anything.
 */
async function tryFreeCall(
  request: Request,
  env: X402Env | undefined,
  opts: X402Options | undefined
): Promise<{ response: Response | null; remaining: number | null }> {
  const raw = coerceSealBody(parseJsonObject(await request.clone().text()));
  // A named seal that cannot exist is refused before the 402 (400). Listing
  // samples (`demo` / bazaar UUID) and no-sealId crawler probes are not
  // refused: they get the 402 so the price can be read (c7aebe90, 5e807fab).
  const refusal = unpaidSealRefusal(raw);
  if (refusal) {
    return { response: json(refusal.status, refusal.body), remaining: null };
  }
  const parsed = parseSealRequest(raw);
  if (!parsed.ok) {
    // Empty body or listing sample: 402 so a scanner can read the price.
    return { response: null, remaining: null };
  }
  // Listing example UUID: crawlers POST this body. A free 200 is classified
  // as payability=free so they never buy. Do not consume the real-UUID
  // allowance. Paid lookup of this id is still missing-seal evidence.
  if (isDiscoveryExampleSealId(parsed.sealId)) {
    return { response: null, remaining: null };
  }
  const limit = freeDailyCalls(env?.X402_FREE_DAILY_CALLS);
  const creds = sealLookupCredentials(env);
  if (!creds || limit <= 0)
    return { response: null, remaining: limit <= 0 ? 0 : null };
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const store =
    opts && "freeStore" in opts
      ? (opts.freeStore ?? null)
      : supabaseFreeTierStore(creds, fetchImpl);
  const claim = await claimFreeCall({
    request,
    store,
    limit,
    now: opts?.now ?? new Date(),
    salt: env?.X402_FREE_IP_SALT,
  });
  if (!claim.free) return { response: null, remaining: claim.remaining };
  const headers = { [FREE_CALLS_HEADER]: String(claim.remaining) };
  const lookup = await readSeal(fetchImpl, creds, parsed.sealId);
  if (!lookup.ok) {
    return {
      response: json(
        503,
        {
          error: "registry_unavailable",
          settled: false,
          freeCallsRemaining: claim.remaining,
        },
        headers
      ),
      remaining: claim.remaining,
    };
  }
  const answer = sealBaseline(lookup.seal);
  return {
    response: json(
      200,
      {
        ...answer,
        subject: parsed.sealId,
        settlement: null,
        free: true,
        freeCallsRemaining: claim.remaining,
        timestamp: new Date().toISOString(),
      },
      headers
    ),
    remaining: claim.remaining,
  };
}

function unpaidQuote(request: Request, env?: X402Env): Response {
  hydrateX402(env);
  const payTo = (env?.X402_PAY_TO || process.env.X402_PAY_TO || "").trim();
  const resource = new URL(request.url).toString();
  const tierReq = resolveTierRequest(
    resource,
    x402PriceUsd(env?.X402_PRICE_USD)
  );
  if (!tierReq.ok) return json(tierReq.status, tierReq.body);
  const priceUsd = tierReq.priceUsd;
  if (!payTo) {
    return json(503, {
      error: "payments_not_configured",
      status: "not_configured",
      health: "/api/x402/health",
    });
  }
  const required = buildPaymentRequired({
    resource,
    priceUsd,
    payTo,
    ...discoveryFor(tierReq.tier),
  });
  return json(402, required.v2, required.headers);
}

/**
 * POST ...?dry_run=true: validate the body and quote the price. Never reads
 * the registry, never claims a free call, never settles (a payment proof on
 * the request is ignored and not consumed).
 */
async function dryRunVerify(
  request: Request,
  env?: X402Env,
  opts?: X402Options
): Promise<Response> {
  hydrateX402(env);
  const payTo = (env?.X402_PAY_TO || process.env.X402_PAY_TO || "").trim();
  const url = new URL(request.url);
  url.searchParams.delete("dry_run");
  const resource = url.toString();
  const tierReq = resolveTierRequest(
    resource,
    x402PriceUsd(env?.X402_PRICE_USD)
  );
  if (!tierReq.ok) return json(tierReq.status, tierReq.body);
  if (!payTo) {
    return json(503, {
      error: "payments_not_configured",
      status: "not_configured",
      health: "/api/x402/health",
    });
  }
  const raw = coerceSealBody(parseJsonObject(await request.clone().text()));
  const refusal = unpaidSealRefusal(raw);
  if (refusal) return json(refusal.status, refusal.body);
  const parsed = parseSealRequest(raw);
  const required = buildPaymentRequired({
    resource,
    priceUsd: tierReq.priceUsd,
    payTo,
    ...discoveryFor(tierReq.tier),
  });
  const proofAttached = Boolean(
    readPaymentProofHeader(name => request.headers.get(name))
  );
  const witness =
    tierReq.tier === "verify"
      ? parseWitnessRequest(raw)
      : { kind: "none" as const };
  if (witness.kind !== "none") {
    // Drift Witness dry run. url: validation only (SSRF + DNS checks, never
    // fetched; the paid call fetches). sha256: previews what WOULD be
    // recorded. Nothing persisted, signed or settled.
    const preview = await witnessDryRun(witness, env, opts?.witness);
    if (preview.status !== 200) return json(preview.status, preview.body);
    return json(200, {
      dryRun: true,
      charged: false,
      settled: false,
      registryRead: false,
      tier: tierReq.tier,
      priceUsd: tierReq.priceUsd,
      sealId: null,
      sealIdValid: false,
      paymentProofIgnored: proofAttached,
      ...preview.body,
      accepts: required.v2.accepts,
      next: "Send the same request without dry_run. Unpaid, it answers HTTP 402 with this price; retry with X-PAYMENT or PAYMENT-SIGNATURE to fetch (url mode), record the observation and get a signed receipt.",
    });
  }
  return json(200, {
    dryRun: true,
    charged: false,
    settled: false,
    registryRead: false,
    tier: tierReq.tier,
    priceUsd: tierReq.priceUsd,
    sealId: parsed.ok ? parsed.sealId : null,
    sealIdValid: parsed.ok,
    paymentProofIgnored: proofAttached,
    accepts: required.v2.accepts,
    next: "Send the same request without dry_run. Unpaid, it answers HTTP 402 with this price; retry with X-PAYMENT or PAYMENT-SIGNATURE.",
  });
}

async function agentVerify(
  request: Request,
  env?: X402Env,
  verifyApp?: X402VerifyBinding,
  opts?: X402Options
): Promise<Response> {
  hydrateX402(env);
  const payTo = (env?.X402_PAY_TO || process.env.X402_PAY_TO || "").trim();
  const resource = new URL(request.url).toString();
  const verifyUsd = x402PriceUsd(env?.X402_PRICE_USD);
  const tierReq = resolveTierRequest(resource, verifyUsd);
  if (!tierReq.ok) return json(tierReq.status, tierReq.body);
  const priceUsd = tierReq.priceUsd;
  if (!payTo) {
    return json(503, {
      error: "payments_not_configured",
      status: "not_configured",
      health: "/api/x402/health",
    });
  }

  const listing = discoveryFor(tierReq.tier);
  const required = buildPaymentRequired({
    resource,
    priceUsd,
    payTo,
    ...listing,
  });
  const proofHeader = readPaymentProofHeader(name => request.headers.get(name));
  const proof = parsePaymentHeader(proofHeader);
  if (!proof || !proofHeader) {
    // The daily free allowance is the default (verify) tier only: the free
    // body is the verify baseline, which is not what ping or evidence sell.
    const free =
      tierReq.tier === "verify"
        ? await tryFreeCall(request, env, opts)
        : { response: null, remaining: null };
    if (free.response) return free.response;
    return json(402, required.v2, {
      ...required.headers,
      ...(free.remaining === null
        ? {}
        : { [FREE_CALLS_HEADER]: String(free.remaining) }),
    });
  }

  const bodyText = await request.text();
  const witnessReq =
    tierReq.tier === "verify"
      ? parseWitnessRequest(coerceSealBody(parseJsonObject(bodyText)))
      : { kind: "none" as const };
  const decision = await resolvePaidSealVerify({
    hasVerifyApp: Boolean(verifyApp),
    proofHeader,
    bodyText,
    resource,
    priceUsd,
    tier: tierReq.tier,
    verifyPriceUsd: verifyUsd,
    payTo,
    ...listing,
    env,
    fetchImpl: opts?.fetchImpl,
    ...(witnessReq.kind === "none"
      ? {}
      : {
          witness: paidWitnessHook(
            witnessReq,
            env,
            opts?.witness,
            WITNESS_ISSUER,
            counterpartyFromBody(coerceSealBody(parseJsonObject(bodyText)))
          ),
        }),
    replayStore:
      opts?.replayStore ??
      scopedReplayStore(env?.X402_REPLAY_KV, "authichain-com"),
  });
  if (decision.action === "answer") {
    return json(decision.status, decision.body, decision.headers);
  }
  if (decision.action === "forward" && verifyApp) {
    const sealReq = parseSealRequest(coerceSealBody(parseJsonObject(bodyText)));
    return guardedForward({
      proofHeader,
      replayStore:
        opts?.replayStore ??
        scopedReplayStore(env?.X402_REPLAY_KV, "authichain-com"),
      sealId: sealReq.ok ? sealReq.sealId : null,
      forward: () =>
        forwardPaidVerify(verifyApp, request, proofHeader, bodyText),
    });
  }
  // No registry lookup is bound here: refuse before settlePayment() so the
  // agent is never charged for an answer that cannot be real.
  return json(503, X402_REGISTRY_NOT_BOUND);
}

// ------------------------------------------------------------ Case Manifest

function isCaseManifestPath(pathname: string): boolean {
  return normalizePath(pathname) === CASE_MANIFEST_PATH;
}

function caseManifestRequired(request: Request, env?: X402Env) {
  hydrateX402(env);
  const payTo = (env?.X402_PAY_TO || process.env.X402_PAY_TO || "").trim();
  if (!payTo) return null;
  const url = new URL(request.url);
  url.searchParams.delete("dry_run");
  return {
    payTo,
    resource: url.toString(),
    required: buildPaymentRequired({
      resource: url.toString(),
      priceUsd: CASE_MANIFEST_PRICE_USD,
      payTo,
      description: CASE_MANIFEST_DESCRIPTION,
      discovery: caseManifestDiscovery(),
      tags: CASE_MANIFEST_TAGS,
      facilitator: x402AdvertisedFacilitator(),
      extraExtensions: retentionExtension(),
    }),
  };
}

const NOT_CONFIGURED = {
  error: "payments_not_configured",
  status: "not_configured",
  health: "/api/x402/health",
};

/** Unpaid: the plain 402, whatever the body (probe bodies included). */
function caseManifestQuote(request: Request, env?: X402Env): Response {
  const q = caseManifestRequired(request, env);
  if (!q) return json(503, NOT_CONFIGURED);
  return json(402, q.required.v2, q.required.headers);
}

async function caseManifestDry(
  request: Request,
  env?: X402Env
): Promise<Response> {
  const q = caseManifestRequired(request, env);
  if (!q) return json(503, NOT_CONFIGURED);
  const proofAttached = Boolean(
    readPaymentProofHeader(name => request.headers.get(name))
  );
  const preview = caseManifestDryRun(await request.clone().text());
  if (preview.status !== 200) return json(preview.status, preview.body);
  return json(200, {
    dryRun: true,
    charged: false,
    settled: false,
    priceUsd: CASE_MANIFEST_PRICE_USD,
    paymentProofIgnored: proofAttached,
    ...preview.body,
    accepts: q.required.v2.accepts,
    next: "Send the same request without dry_run. Unpaid, it answers HTTP 402 with this price; retry with X-PAYMENT or PAYMENT-SIGNATURE to get the signed manifest.",
  });
}

async function caseManifestPaid(
  request: Request,
  env?: X402Env,
  opts?: X402Options
): Promise<Response> {
  const q = caseManifestRequired(request, env);
  if (!q) return json(503, NOT_CONFIGURED);
  const proofHeader = readPaymentProofHeader(name => request.headers.get(name));
  const proof = parsePaymentHeader(proofHeader);
  if (!proof || !proofHeader) {
    return json(402, q.required.v2, q.required.headers);
  }
  const bodyText = await request.text();
  const decision = await resolvePaidSealVerify({
    hasVerifyApp: false,
    proofHeader,
    bodyText,
    resource: q.resource,
    priceUsd: CASE_MANIFEST_PRICE_USD,
    tier: "verify",
    verifyPriceUsd: x402PriceUsd(env?.X402_PRICE_USD),
    payTo: q.payTo,
    description: CASE_MANIFEST_DESCRIPTION,
    discovery: caseManifestDiscovery(),
    tags: CASE_MANIFEST_TAGS,
    facilitator: x402AdvertisedFacilitator(),
    extraExtensions: retentionExtension(),
    env,
    fetchImpl: opts?.fetchImpl,
    witness: paidCaseManifestHook(bodyText, env, opts?.caseManifest),
    ledgerName: CASE_MANIFEST_LEDGER,
    replayStore:
      opts?.replayStore ??
      scopedReplayStore(env?.X402_REPLAY_KV, "authichain-com"),
  });
  if (decision.action === "answer") {
    return json(decision.status, decision.body, decision.headers);
  }
  // A witness-hooked call never forwards; fail closed before settlement.
  return json(503, { error: "spend_ledger_unavailable", settled: false });
}

async function routeCaseManifest(
  request: Request,
  env: X402Env,
  opts?: X402Options
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "HEAD") {
    const quote = caseManifestQuote(request, env);
    return new Response(null, { status: quote.status, headers: quote.headers });
  }
  if (method === "GET") return caseManifestQuote(request, env);
  if (method !== "POST") return json(405, { error: "method not allowed" });
  const url = new URL(request.url);
  if (isDryRun(url)) return caseManifestDry(request, env);
  const idempotencyKey = request.headers.get(IDEMPOTENCY_HEADER);
  if (idempotencyKey !== null) {
    const store =
      opts && "idempotencyStore" in opts
        ? (opts.idempotencyStore ?? null)
        : scopedReplayStore(env?.X402_REPLAY_KV, "authichain-com");
    return withIdempotency(
      request,
      idempotencyKey,
      store,
      readPaymentProofHeader(name => request.headers.get(name)),
      () => caseManifestPaid(request, env, opts)
    );
  }
  return caseManifestPaid(request, env, opts);
}

/**
 * Routes the x402 paths, then applies the agent-readiness rails: RFC 9457
 * problem+json for non-402 errors, a 500 problem instead of an uncaught
 * throw, and RateLimit headers for the free verify allowance.
 */
export async function tryHandleX402(
  request: Request,
  env: X402Env = {},
  verifyApp?: X402VerifyBinding,
  opts?: X402Options
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!isX402Path(url.pathname)) return null;
  if (
    request.method === "OPTIONS" &&
    (isAgentCardPath(url.pathname) ||
      isCatalogPath(url.pathname) ||
      isHealthPath(url.pathname) ||
      isPaidPath(url.pathname) ||
      normalizePath(url.pathname) === A2A_RPC_PATH)
  ) {
    return new Response(null, {
      status: 204,
      headers: {
        ...DISCOVERY_CORS_HEADERS,
        ...(isPaidPath(url.pathname) ||
        normalizePath(url.pathname) === A2A_RPC_PATH
          ? { "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS" }
          : {}),
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  let res: Response | null;
  try {
    res = await routeX402(request, env, verifyApp, opts);
  } catch (err) {
    console.error(
      JSON.stringify({
        evt: "x402_route_error",
        path: url.pathname,
        message: err instanceof Error ? err.message : String(err),
      })
    );
    res = problemResponse(500, { error: "internal_error" });
  }
  if (!res) return null;
  res = await toProblemResponse(res);
  if (isPaidPath(url.pathname)) {
    const tierReq = resolveTierRequest(url.toString(), 0.05);
    const free = x402FreeCallsHealth(env);
    if (tierReq.ok && tierReq.tier === "verify" && free.armed) {
      res = withRateLimitHeaders(res, free.limit, opts?.now);
    }
  }
  return res;
}

async function routeX402(
  request: Request,
  env: X402Env,
  verifyApp?: X402VerifyBinding,
  opts?: X402Options
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!isX402Path(url.pathname)) return null;

  // Record retention add-on (1y $0.01, 8y $0.047): own 402 per plan.
  if (isRetainPath(url.pathname)) {
    hydrateX402(env);
    return tryHandleRetain(request, env, {
      fetchImpl: opts?.fetchImpl,
      ...(opts && "replayStore" in opts
        ? { replayStore: opts.replayStore }
        : {}),
      ...(opts && "idempotencyStore" in opts
        ? { idempotencyStore: opts.idempotencyStore }
        : {}),
      ...(opts?.retain ?? {}),
    });
  }

  // Case Manifest ($0.50): its own price, discovery and ledger row.
  if (isCaseManifestPath(url.pathname)) {
    return routeCaseManifest(request, env, opts);
  }

  // Drift Witness receipts: free, public lookup (GET/HEAD only).
  if (isWitnessReceiptPath(normalizePath(url.pathname))) {
    return witnessReceiptResponse(request, env, opts?.witness);
  }

  if (isLumiMonitorPath(url.pathname)) {
    if (request.method === "GET" || request.method === "HEAD") {
      return lumiMonitorResponse(request.method);
    }
    return json(405, { error: "method not allowed" });
  }

  if (request.method === "HEAD") {
    if (isPaidPath(url.pathname)) {
      const quote = unpaidQuote(request, env);
      return new Response(null, {
        status: quote.status,
        headers: quote.headers,
      });
    }
    return new Response(null, {
      status: 204,
      headers: {
        "Cache-Control": "private, no-store",
        "CDN-Cache-Control": "no-store",
      },
    });
  }

  if (request.method === "GET" && isCatalogPath(url.pathname)) {
    const isWellKnown = normalizePath(url.pathname).startsWith("/.well-known/");
    return catalogResponse(env, isWellKnown);
  }

  if (request.method === "GET" && isListingPath(url.pathname)) {
    return listingResponse(env);
  }

  if (request.method === "GET" && isGrowthPath(url.pathname)) {
    return growthResponse(env);
  }

  if (request.method === "GET" && isPlansPath(url.pathname)) {
    return plansResponse(env);
  }

  if (request.method === "GET" && isRateLimitsPath(url.pathname)) {
    return rateLimitsResponse(env);
  }

  if (request.method === "GET" && isOpenApiOverlayPath(url.pathname)) {
    return openApiOverlayResponse();
  }

  if (normalizePath(url.pathname) === A2A_RPC_PATH) {
    if (request.method === "GET") return json(200, a2aMethodList());
    if (request.method === "POST") {
      const body = await readBoundedA2aBody(request);
      if (body === null) {
        return json(413, { error: "a2a_request_too_large" });
      }
      // Public A2A is an immediate, unauthenticated demonstration. Using the
      // module-global task store would let one anonymous caller enumerate
      // another caller's task history via ListTasks/GetTask. Until a real
      // authenticated tenant-scoped store exists, keep each HTTP request
      // isolated; the completed task is returned to its sender immediately.
      const answered = handleA2aJsonRpc(body, {
        now: opts?.now,
        a2aVersion: request.headers.get("A2A-Version"),
        store: memoryA2aStore(),
      });
      if (answered.body === null) return new Response(null, { status: 204 });
      return json(answered.status, answered.body);
    }
    return json(405, { error: "method not allowed" });
  }

  if (request.method === "GET" && isAgentCardPath(url.pathname)) {
    return agentCardResponse(env);
  }

  if (request.method === "GET" && isOpenApiPath(url.pathname)) {
    return openApiResponse(env);
  }

  if (request.method === "GET" && isHealthPath(url.pathname)) {
    return healthResponse(env);
  }

  if (request.method === "GET" && isPaidPath(url.pathname)) {
    if (isDryRun(url)) {
      const targetUrl = url.searchParams.get("url");
      return json(200, {
        ok: true,
        dry_run: true,
        charged: false,
        path: url.pathname,
        ...(targetUrl ? { url: targetUrl } : {}),
        network: "eip155:8453",
        currency: "USDC",
        note: "Dry run only. No payment was requested or settled. Use POST with dry_run=true for full tier validation and pricing.",
      });
    }
    const proofHeader = readPaymentProofHeader(name =>
      request.headers.get(name)
    );
    if (proofHeader && parsePaymentHeader(proofHeader)) {
      return agentVerify(request, env, verifyApp, opts);
    }
    return unpaidQuote(request, env);
  }

  if (request.method === "POST" && isPaidPath(url.pathname)) {
    if (isDryRun(url)) return dryRunVerify(request, env, opts);
    const idempotencyKey = request.headers.get(IDEMPOTENCY_HEADER);
    if (idempotencyKey !== null) {
      const store =
        opts && "idempotencyStore" in opts
          ? (opts.idempotencyStore ?? null)
          : scopedReplayStore(env?.X402_REPLAY_KV, "authichain-com");
      return withIdempotency(
        request,
        idempotencyKey,
        store,
        readPaymentProofHeader(name => request.headers.get(name)),
        () => agentVerify(request, env, verifyApp, opts)
      );
    }
    return agentVerify(request, env, verifyApp, opts);
  }

  return json(405, { error: "method not allowed" });
}

/** Brand app host root — no SPA index.html, so / must not 404. */
export function isBrandAppHostname(host: string): boolean {
  return host.split(":")[0].toLowerCase() === "app.authichain.com";
}

export function tryHandleAppHost(request: Request): Response | null {
  const url = new URL(request.url);
  const host = (request.headers.get("host") || url.hostname || "").split(
    ":"
  )[0];
  if (!isBrandAppHostname(host)) return null;
  const p = url.pathname;
  if (p !== "/" && p !== "") return null;
  return new Response(null, {
    status: 302,
    headers: {
      Location: "/dashboard",
      "Cache-Control": "private, no-store",
    },
  });
}
