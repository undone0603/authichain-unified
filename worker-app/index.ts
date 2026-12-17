import { Hono } from "hono";
import { reportGrowthEvent } from "./growth-record";
import { trpcServer } from "@hono/trpc-server";
import { appRouter } from "../server/routers";
import { createWorkersContext } from "../server/_core/context.workers";
import { resolveBrand, BRANDS, type BrandId } from "../shared/brands";
import { getHyperdriveDb } from "../server/db";
import { timingSafeEqual as cryptoTimingSafeEqual } from "node:crypto";
import { COOKIE_NAME, ONE_YEAR_MS } from "../shared/const";
import { getSessionCookieOptions } from "../server/_core/cookies";
import { products, certificates } from "../drizzle/schema";
import { registryLookupDecision } from "../packages/verifier/src/registry-decision";
import { eq } from "drizzle-orm";
import { checkRateLimit, refundRateLimit } from "./rate-limiter";
import { resolveOwner } from "./route-manifest";
import { renderDynamicPage } from "./dynamic-pages";
import { registerJwksRoute } from "./jwks";
import { registerIssuerRoutes } from "./issuer";
import { registerAttestationApi } from "./attestation-api";
import { registerComplianceEvaluate } from "./compliance-evaluate";
import { registerX402Routes } from "./x402-routes";
import { registerNotaryRoutes } from "./notary-routes";
import { registerUnsubscribeRoutes } from "./unsubscribe-routes";
import { registerInboundRoutes } from "./inbound-routes";
import { registerGuardrailApi } from "./guardrail-api";
import {
  estateLeadCaptureCorsMiddleware,
  registerLeadRoutes,
} from "./lead-routes";
import { registerResendInbound } from "./resend-inbound";
import { registerNurtureReplies } from "./nurture-replies";
import type { WorkersAIBinding } from "../src/lib/sentiment-classifier";
import { scheduled } from "./cron-dispatch";
import {
  CHECKOUT_REDIRECT_HEADERS,
  checkoutRedirectResponse,
} from "../src/lib/checkout-email";
import {
  isRetryableFulfillment,
  markRetryableFulfillment,
} from "../src/lib/retryable-fulfillment";
import { proxyRuntimeDbAttestation } from "./runtime-db-attestation-proxy";

type Env = {
  HYPERDRIVE: Hyperdrive;
  ASSETS: Fetcher;
  SESSIONS: KVNamespace;
  RATE_LIMITER: DurableObjectNamespace;
  /** Workers AI: free inbound-reply classifier (worker-app/resend-inbound.ts). */
  AI?: WorkersAIBinding;
  AUTHICHAIN_ATTESTATION_PRIVATE_KEY_B64?: string;
  AUTHICHAIN_ATTESTATION_KEY_ID?: string;
  AUTHICHAIN_ATTESTATION_PUBLIC_JWK?: string;
  STRIPE_SECRET_KEY?: string;
  COFFEE_RECEIPT_PRIVATE_JWK?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_WEBHOOK_AUTHICHAIN_SECRET?: string;
  INSTANTLY_WEBHOOK_SECRET?: string;
  NEXT_PUBLIC_SUPABASE_URL?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  CRON_SECRET?: string;
  INTERNAL_API_SECRET?: string;
  /** Signs and verifies cold-email opt-out links (worker-app/unsubscribe-routes.ts). */
  OUTREACH_UNSUBSCRIBE_SECRET?: string;
  /** Resend inbound webhook signing secret (whsec_…) for /api/outreach/inbound. */
  RESEND_INBOUND_WEBHOOK_SECRET?: string;
  /** Key of the Resend account that owns the receiving domain; falls back to RESEND_API_KEY. */
  RESEND_INBOUND_API_KEY?: string;
  RESEND_API_KEY?: string;
  /** Optional send-only key for DPP activation mail (src/lib/email.ts onlyProvider=resend). */
  RESEND_ACTIVATION_API_KEY?: string;
  /** Header x-dpp-smoke-secret. Unset or shorter than 16 fails closed. */
  DPP_SMOKE_SECRET?: string;
  X402_PAY_TO?: string;
  X402_FACILITATOR_URL?: string;
  X402_NETWORK?: string;
  X402_CHAIN_ID?: string;
  X402_USDC_ASSET?: string;
  X402_PRICE_USD?: string;
  X402_DAILY_CAP_USD?: string;
  /** Next app worker (authichain-app): paid x402 verify is forwarded here. */
  VERIFY_APP?: Fetcher;
  QRON_WORKER_URL?: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
  SUPABASE_ANON_KEY?: string;
};

function generateServiceKey(env?: Env): string | undefined {
  return (
    env?.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

export function hydrateProcessEnv(env?: Env) {
  if (!env) return;
  const copy: Array<[string, string | undefined]> = [
    ["STRIPE_SECRET_KEY", env.STRIPE_SECRET_KEY],
    ["COFFEE_RECEIPT_PRIVATE_JWK", env.COFFEE_RECEIPT_PRIVATE_JWK],
    ["STRIPE_WEBHOOK_SECRET", env.STRIPE_WEBHOOK_SECRET],
    ["STRIPE_WEBHOOK_AUTHICHAIN_SECRET", env.STRIPE_WEBHOOK_AUTHICHAIN_SECRET],
    // The canonical DPP webhook sends its activation mail through src/lib/email.ts.
    // That module reads process.env; a bound-but-unhydrated key silently fails.
    ["RESEND_API_KEY", env.RESEND_API_KEY],
    ["RESEND_ACTIVATION_API_KEY", env.RESEND_ACTIVATION_API_KEY],
    [
      "NEXT_PUBLIC_SUPABASE_URL",
      env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL,
    ],
    ["SUPABASE_URL", env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL],
    ["SUPABASE_SERVICE_ROLE_KEY", env.SUPABASE_SERVICE_ROLE_KEY],
    ["DPP_SMOKE_SECRET", env.DPP_SMOKE_SECRET],
    ["CRON_SECRET", env.CRON_SECRET],
    ["INTERNAL_API_SECRET", env.INTERNAL_API_SECRET],
    [
      "AUTHICHAIN_ATTESTATION_PRIVATE_KEY_B64",
      env.AUTHICHAIN_ATTESTATION_PRIVATE_KEY_B64,
    ],
    ["AUTHICHAIN_ATTESTATION_KEY_ID", env.AUTHICHAIN_ATTESTATION_KEY_ID],
    [
      "AUTHICHAIN_ATTESTATION_PUBLIC_JWK",
      env.AUTHICHAIN_ATTESTATION_PUBLIC_JWK,
    ],
    ["X402_PAY_TO", env.X402_PAY_TO],
    ["X402_FACILITATOR_URL", env.X402_FACILITATOR_URL],
    ["X402_NETWORK", env.X402_NETWORK],
    ["X402_CHAIN_ID", env.X402_CHAIN_ID],
    ["X402_USDC_ASSET", env.X402_USDC_ASSET],
    ["X402_PRICE_USD", env.X402_PRICE_USD],
    ["X402_DAILY_CAP_USD", env.X402_DAILY_CAP_USD],
    ["QRON_WORKER_URL", env.QRON_WORKER_URL],
    ["NEXT_PUBLIC_SUPABASE_ANON_KEY", env.NEXT_PUBLIC_SUPABASE_ANON_KEY],
    [
      "SUPABASE_ANON_KEY",
      env.SUPABASE_ANON_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    ],
  ];
  for (const [name, value] of copy) {
    // Worker bindings win over any leftover process.env (nodejs_compat
    // snapshot, prior isolate hydration, or a test placeholder). Skip
    // empty bindings so we do not wipe a value that is only in process.env.
    if (value) process.env[name] = value;
  }
}

type Variables = {
  brand: BrandId;
};

// Shared timing-safe string comparison for webhook secret headers (mirrors
// the local helper in server/_core/app.ts and server/internal-api.ts).
function timingSafeEqualStrings(a: string, b: string): boolean {
  try {
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    if (ba.length !== bb.length) return false;
    return cryptoTimingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

export const app = new Hono<{ Bindings: Env; Variables: Variables }>();
// Named export above lets tests (routes.test.ts) exercise the Hono app's
// own .request() test helper directly; the default export below is the
// { fetch, scheduled } object shape Workers actually invokes.

// Brand resolution — same logic as src/middleware.ts and the old
// server/_core/brand-middleware.ts, ported to Hono context instead of
// Express res.locals.
app.use("*", async (c, next) => {
  const host = c.req.header("x-forwarded-host") ?? c.req.header("host") ?? "";
  const brand = resolveBrand(host);
  c.set("brand", brand);
  c.header("X-Brand", brand);
  await next();
});

// ─── Rate limiting (Durable Object–backed) ─────────────────────────────────
// Replaces the Express oauthRateLimit/contactRateLimit/gptRateLimit/
// globalApiRateLimit/adminRateLimit middlewares (server/_core/rate-limit.ts)
// on the Workers path. Same exact per-route limits, backed by the
// RATE_LIMITER Durable Object instead of a process-local in-memory Map.
//
// tRPC per-procedure rate limiting (rateLimitedPublicProcedure in
// server/_core/trpc.ts, used by 2 procedures in server/sales/router.ts) is
// intentionally OUT OF SCOPE here — that middleware already no-ops on the
// Workers path (guarded in an earlier migration task). Those 2 procedures
// still fall under the global /api/* 300/min limit below (a coarser bound
// than their specific 30/min Express limit); threading the Durable Object
// into the tRPC context is a larger change left as a follow-up.
function rateLimitMiddleware(
  namePrefix: string,
  limit: number,
  windowMs: number
) {
  return async (c: any, next: () => Promise<void>) => {
    // Fail open if the RATE_LIMITER Durable Object binding isn't present
    // (e.g. the Node-based vitest suite in routes.test.ts, which runs
    // worker-app/index.ts outside workerd with no c.env at all — see
    // vitest.config.ts's "worker-app/**/*.test.ts" include). In a real
    // deployment the binding is always present per wrangler.toml, so this
    // only matters for tests / a misconfigured environment, where skipping
    // the check is safer than 500ing every request.
    const namespace = c.env?.RATE_LIMITER;
    if (namespace) {
      const ip = c.req.header("cf-connecting-ip") ?? "unknown";
      const allowed = await checkRateLimit(
        namespace,
        `${namePrefix}:${ip}`,
        limit,
        windowMs
      );
      if (!allowed) {
        return c.json({ error: "Too many requests. Please slow down." }, 429);
      }
    }
    await next();
  };
}

// OAuth callback: 20 attempts per 15 min per IP
app.use("/api/oauth/*", rateLimitMiddleware("oauth", 20, 15 * 60_000));
// Contact form: 5 submissions per hour per IP
app.use("/api/contact/*", rateLimitMiddleware("contact", 5, 60 * 60_000));
// GPT plugin endpoints: 60 requests per minute per IP
app.use("/api/gpt/*", rateLimitMiddleware("gpt", 60, 60_000));
// Admin ops: 30 requests per 15 min per IP
app.use("/api/admin/*", rateLimitMiddleware("admin", 30, 15 * 60_000));
// Public lead forms (/book, /contact, lead-capture popups): 10 per hour per IP
app.use("/api/book", rateLimitMiddleware("book", 10, 60 * 60_000));
app.use("/api/lead-capture", estateLeadCaptureCorsMiddleware);
app.use("/api/leads/capture", estateLeadCaptureCorsMiddleware);
app.use(
  "/api/lead-capture",
  rateLimitMiddleware("lead-capture", 10, 60 * 60_000)
);
app.use(
  "/api/leads/capture",
  rateLimitMiddleware("lead-capture", 10, 60 * 60_000)
);
// Unsubscribe-link mint (internal-secret gated): 10 per minute per IP, which
// also bounds guessing of the bearer. Each call is capped at 50 addresses.
app.use(
  "/api/outreach/unsubscribe/mint",
  rateLimitMiddleware("unsub-mint", 10, 60_000)
);
// Catch-all API guard: 300 requests per minute per IP (also covers
// /api/trpc/* — see tRPC note above)
app.use("/api/*", rateLimitMiddleware("global", 300, 60_000));

app.use(
  "/api/trpc/*",
  trpcServer({
    router: appRouter,
    createContext: (opts, c) => createWorkersContext(opts, c.env),
  })
);

app.get("/api/health", c => c.json({ status: "ok" }));

function isAppHostname(host: string): boolean {
  const h = host.split(":")[0].toLowerCase();
  return h.startsWith("app.");
}

// Paths the app host links to but only the apex serves; see the catch-all.
const APEX_ONLY_PATHS = new Set(["/pricing", "/protocol", "/api/verify"]);

// ─── DPP $299 + catalogue plan checkout (GET = click-to-confirm) ────────────
// A GET never opens a Stripe session: link scanners, email security gateways
// and chat previews were creating ~28 unpaid sessions/day. Every GET 303s to
// https://authichain.com/checkout/<plan> (authichain-com), whose confirm form
// POSTs to create the session. DPP-SMOKE-E2E still creates a $0 session on
// GET only when x-dpp-smoke-secret matches DPP_SMOKE_SECRET. A public promo
// 303s to the confirm page and does not open a session.
app.get("/api/checkout/dpp", async c => {
  if (c.req.method === "HEAD") {
    for (const [key, value] of Object.entries(CHECKOUT_REDIRECT_HEADERS)) {
      c.header(key, value);
    }
    return c.body(null, 204);
  }
  const search = new URL(c.req.url).searchParams;
  const { gatedConfirmUrl } = await import("../src/lib/checkout-gate");
  const { dppSmokeRequestAuthorized, isDppSmokePromo } =
    await import("../src/lib/dpp-loop");
  const smokeAuthorized =
    isDppSmokePromo(search.get("promo")) &&
    dppSmokeRequestAuthorized(
      c.req.header("x-dpp-smoke-secret"),
      c.env?.DPP_SMOKE_SECRET || process.env.DPP_SMOKE_SECRET
    );
  if (!smokeAuthorized) {
    return checkoutRedirectResponse(gatedConfirmUrl("dpp_readiness", search));
  }
  try {
    hydrateProcessEnv(c.env);
    const { createDppCheckoutSession } =
      await import("../src/lib/dpp-checkout");
    const stripeSecretKey =
      c.env?.STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY || "";
    let supabase = null;
    const supabaseUrl =
      c.env?.NEXT_PUBLIC_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey =
      c.env?.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (supabaseUrl && serviceKey) {
      const { createClient } = await import("@supabase/supabase-js");
      supabase = createClient(supabaseUrl, serviceKey);
    }
    const result = await createDppCheckoutSession({
      searchParams: search,
      stripeSecretKey,
      supabase,
      smokeAuthorized: true,
    });
    if (!result.ok) {
      if (result.status === 303 && result.url) {
        return checkoutRedirectResponse(result.url);
      }
      c.header("Cache-Control", "private, no-store");
      return c.json(
        {
          error: result.error,
          ...(result.detail ? { detail: result.detail } : {}),
        },
        result.status
      );
    }
    return checkoutRedirectResponse(result.url);
  } catch (err: any) {
    console.error("[checkout/dpp] Error:", err?.message || err);
    return c.json(
      { error: "Failed to start DPP checkout", detail: err?.message },
      500
    );
  }
});

// Catalogue plan checkout (GET) → click-to-confirm page. Never Stripe.
app.get("/api/checkout/plan/:planId", async c => {
  if (c.req.method === "HEAD") {
    for (const [key, value] of Object.entries(CHECKOUT_REDIRECT_HEADERS)) {
      c.header(key, value);
    }
    return c.body(null, 204);
  }
  const search = new URL(c.req.url).searchParams;
  const { gatedConfirmUrl, planFromGatedPath, GATED_CHECKOUT_ORIGIN } =
    await import("../src/lib/checkout-gate");
  const plan = planFromGatedPath(`/checkout/${c.req.param("planId")}`);
  if (!plan) {
    return checkoutRedirectResponse(`${GATED_CHECKOUT_ORIGIN}/checkout`);
  }
  return checkoutRedirectResponse(gatedConfirmUrl(plan.id, search));
});

// Generic plan checkout (POST). GET is route-health only — never creates a
// Stripe session, so CI/probes cannot start a live charge.
app.get("/api/checkout", c => {
  c.header("Cache-Control", "private, no-store");
  return c.json({
    ok: true,
    methods: ["POST"],
    smoke:
      "GET /api/checkout/dpp?promo=DPP-SMOKE-E2E requires x-dpp-smoke-secret",
    confirm:
      "GET https://authichain.com/checkout/<plan> (POST form creates the session)",
    webhook: "POST /api/stripe/webhook",
    thanks: "/dpp/thanks",
    activate: "/dpp/activate",
  });
});

// Existing Durable Object rate limiter; keep the support form protected from card testing.
app.use("/api/coffee/checkout", rateLimitMiddleware("coffee-support", 8, 60_000));

// The return route verifies Stripe directly and stores one deterministic
// receipt in the existing SQLite-backed RATE_LIMITER Durable Object before redirecting to the page.
app.use("/api/coffee/return", rateLimitMiddleware("coffee-return", 20, 60_000));
app.get("/api/coffee/return", async c => {
  const { coffeeReturnResponse } = await import("../src/lib/support-coffee");
  return coffeeReturnResponse(c.req.raw, {
    STRIPE_SECRET_KEY:
      c.env?.STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY,
    COFFEE_RECEIPT_PRIVATE_JWK:
      c.env?.COFFEE_RECEIPT_PRIVATE_JWK ||
      process.env.COFFEE_RECEIPT_PRIVATE_JWK,
    COFFEE_RECEIPTS: c.env?.RATE_LIMITER,
  });
});

// Receipt lookup returns only the stored, independently re-verified signed record.
app.use("/api/coffee/receipt", rateLimitMiddleware("coffee-receipt", 60, 60_000));
app.get("/api/coffee/receipt", async c => {
  const { coffeeReceiptResponse } = await import("../src/lib/support-coffee");
  return coffeeReceiptResponse(c.req.raw, {
    COFFEE_RECEIPTS: c.env?.RATE_LIMITER,
  });
});

app.get("/api/coffee/checkout", async c => {
  const { coffeeCheckoutResponse } = await import("../src/lib/support-coffee");
  return coffeeCheckoutResponse(c.req.raw, {
    STRIPE_SECRET_KEY:
      c.env?.STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY,
  });
});

app.post("/api/coffee/checkout", async c => {
  hydrateProcessEnv(c.env);
  const { coffeeCheckoutResponse } = await import("../src/lib/support-coffee");
  return coffeeCheckoutResponse(c.req.raw, {
    STRIPE_SECRET_KEY:
      c.env?.STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY,
    COFFEE_RECEIPT_PRIVATE_JWK:
      c.env?.COFFEE_RECEIPT_PRIVATE_JWK ||
      process.env.COFFEE_RECEIPT_PRIVATE_JWK,
  });
});

app.post("/api/checkout", async c => {
  const { isAutomatedCheckoutRequest } =
    await import("../src/lib/checkout-gate");
  if (isAutomatedCheckoutRequest(c.req.raw)) {
    c.header("Cache-Control", "private, no-store");
    return c.json({ error: "automated_request_blocked" }, 403);
  }
  try {
    hydrateProcessEnv(c.env);
    let body: Record<string, string> = {};
    try {
      body = (await c.req.json()) as Record<string, string>;
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    const { createPlanCheckoutSession } =
      await import("../src/lib/plan-checkout");
    const result = await createPlanCheckoutSession({
      request: c.req.raw,
      body,
      stripeSecretKey:
        c.env?.STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY || "",
    });
    if (!result.ok) {
      return c.json(
        {
          error: result.error,
          ...(result.detail ? { detail: result.detail } : {}),
        },
        result.status
      );
    }
    return c.json({ url: result.url, planId: result.planId });
  } catch (err: any) {
    console.error("[checkout] Error:", err?.message || err);
    return c.json(
      { error: "Failed to start checkout", detail: err?.message },
      500
    );
  }
});

// ─── Living QR generate (credits + qron-image-gen) ──────────────────────────
// Next src/app/api/generate/route.ts is not mounted on this worker. Unregistered
// POST /api/generate used to fall through to ASSETS ("404 Not Found" text/plain)
// while GET hit the catch-all JSON 404. Register both methods here so the
// public /generate surface and studio fetch can call paid credits.
app.get("/api/generate", async c => {
  hydrateProcessEnv(c.env);
  c.header("Cache-Control", "private, no-store");
  const { generateHealthBody } = await import("../src/lib/generate-api");
  const supabaseUrl =
    c.env?.NEXT_PUBLIC_SUPABASE_URL ||
    c.env?.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL;
  const supabaseKey = generateServiceKey(c.env);
  return c.json(
    generateHealthBody(c.env?.QRON_WORKER_URL || process.env.QRON_WORKER_URL, {
      authConfigured: Boolean(supabaseUrl && supabaseKey),
    })
  );
});

app.post("/api/generate", async c => {
  try {
    hydrateProcessEnv(c.env);
    let body: Record<string, unknown> = {};
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ message: "Invalid JSON." }, 400);
    }
    const { handleGeneratePost, proxyQronImageGen, resolveGenerateUserId } =
      await import("../src/lib/generate-api");
    const { checkCredit, deductCredit } =
      await import("../src/lib/business-tier");
    const supabaseUrl =
      c.env?.NEXT_PUBLIC_SUPABASE_URL ||
      c.env?.SUPABASE_URL ||
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      process.env.SUPABASE_URL;
    const supabaseKey =
      c.env?.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      c.env?.SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      c.env?.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_SERVICE_ROLE_KEY;
    const userId = await resolveGenerateUserId({
      request: c.req.raw,
      supabaseUrl,
      supabaseKey,
    });
    const { bindQronGenerateAttestation } =
      await import("./qron-generate-bind");
    const { qronPresentationKvKey } = await import("../src/lib/qron-resolve");
    const sessions = c.env?.SESSIONS;
    const result = await handleGeneratePost({
      body,
      userId,
      checkCredit,
      deductCredit,
      generateImage: args =>
        proxyQronImageGen({
          targetUrl: args.targetUrl,
          prompt: args.prompt,
          style: args.style,
          workerUrl: c.env?.QRON_WORKER_URL || process.env.QRON_WORKER_URL,
        }),
      bindAttestation: args => bindQronGenerateAttestation(c.env, args),
      claimFreeSample: async () => {
        // Fail closed: no limiter binding or no client IP = no free sample.
        const ns = c.env?.RATE_LIMITER;
        const ip = c.req.header("cf-connecting-ip");
        if (!ns || !ip) return { ok: false, reason: "paused" as const };
        const {
          FREE_SAMPLE_GENERATIONS,
          FREE_SAMPLE_WINDOW_MS,
          FREE_SAMPLE_GLOBAL_DAILY_CAP,
        } = await import("../src/lib/generate-api");
        const { claimFreeSampleSlot } = await import("../src/lib/generate-api");
        const ipKey = `free-sample:${ip}`;
        return claimFreeSampleSlot({
          claimIp: () =>
            checkRateLimit(
              ns,
              ipKey,
              FREE_SAMPLE_GENERATIONS,
              FREE_SAMPLE_WINDOW_MS
            ),
          claimDaily: () =>
            checkRateLimit(
              ns,
              "free-sample:global",
              FREE_SAMPLE_GLOBAL_DAILY_CAP,
              24 * 60 * 60_000
            ),
          refundIp: () => refundRateLimit(ns, ipKey),
        });
      },
      rememberPresentation: async record => {
        if (!sessions) return;
        await sessions.put(
          qronPresentationKvKey(record.object_id),
          JSON.stringify(record)
        );
      },
    });
    // LOOP-03: a 401 here is a stranger whose free sample is used up (or the
    // limiter was unavailable), sent on to the Starter checkout.
    if (result.status === 200 && (result.body as any).free_sample) {
      reportGrowthEvent(c, { event: "free_gen_granted", sku: "starter" });
    }
    if (result.status === 401) {
      reportGrowthEvent(c, { event: "generate_submit_anon", sku: "starter" });
    }
    c.header("Cache-Control", "private, no-store");
    return c.json(result.body, result.status as 200 | 400 | 401 | 403 | 502);
  } catch (err: any) {
    console.error("[generate] Error:", err?.message || err);
    return c.json({ message: "Generation failed", detail: err?.message }, 500);
  }
});

// Living QR scan target. The image encodes https://authichain.com/qron/r/{object_id}.
// GET loads the stored JWS and returns AuthiChain Verification Decision v1.
app.all("/qron/r/*", async c => {
  const {
    handleQronResolve,
    qronPresentationKvKey,
    QronPresentationMalformed,
    QronStoreUnavailable,
  } = await import("../src/lib/qron-resolve");
  const kv = c.env?.SESSIONS;
  const response = await handleQronResolve(c.req.raw, {
    // Same-worker HTTP to the public verify URL fails across zones
    // (authichain.govchain.us → authichain.com) with verify_unreachable.
    // Dispatch the route in-process instead.
    verify: async (jws, objectId) => {
      const url = new URL(c.req.url);
      url.pathname = "/api/v1/attestation/verify";
      url.search = "";
      const res = await app.fetch(
        new Request(url.toString(), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            jws,
            expected_object_id: objectId,
          }),
        }),
        c.env
      );
      const parsed = await res.json().catch(() => null);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {
          status: 502,
          body: {
            valid: false,
            decision: "indeterminate",
            decision_contract: "AuthiChain Verification Decision v1",
            error: "verify_unreachable",
          },
        };
      }
      return {
        status: res.status,
        body: parsed as Record<string, unknown>,
      };
    },
    load: async objectId => {
      if (!kv) throw new QronStoreUnavailable();
      const raw = await kv.get(qronPresentationKvKey(objectId));
      if (!raw) return null;
      let parsed: {
        object_id?: string;
        destination_url?: string;
        resolve_url?: string;
        jws?: string;
        kid?: string;
        jwks_url?: string;
      };
      try {
        parsed = JSON.parse(raw) as typeof parsed;
      } catch {
        throw new QronPresentationMalformed();
      }
      if (
        parsed.object_id !== objectId ||
        typeof parsed.destination_url !== "string" ||
        typeof parsed.resolve_url !== "string" ||
        typeof parsed.jws !== "string" ||
        !parsed.jws ||
        typeof parsed.kid !== "string" ||
        typeof parsed.jwks_url !== "string"
      ) {
        throw new QronPresentationMalformed();
      }
      return {
        object_id: parsed.object_id,
        destination_url: parsed.destination_url,
        resolve_url: parsed.resolve_url,
        jws: parsed.jws,
        kid: parsed.kid,
        jwks_url: parsed.jwks_url,
      };
    },
  });
  if (!response) {
    return c.json(
      {
        valid: false,
        decision: "indeterminate",
        decision_contract: "AuthiChain Verification Decision v1",
        error: "presentation_not_found",
      },
      404
    );
  }
  return response;
});

// ─── Funnel events (DPP attributed_visit + outreach) ────────────────────────
// Landing JS on /dpp POSTs here. The framework-agnostic funnel recorder is
// mounted directly on this worker so the first loop stage cannot fall through to ASSETS.
app.post("/api/funnel", async c => {
  try {
    hydrateProcessEnv(c.env);
    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    let supabase = null;
    const supabaseUrl =
      c.env?.NEXT_PUBLIC_SUPABASE_URL ||
      c.env?.SUPABASE_URL ||
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      process.env.SUPABASE_URL;
    const serviceKey =
      c.env?.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (supabaseUrl && serviceKey) {
      const { createClient } = await import("@supabase/supabase-js");
      supabase = createClient(supabaseUrl, serviceKey);
    }
    const { recordFunnelEvent } = await import("../src/lib/funnel-record");
    const result = await recordFunnelEvent(supabase, body);
    c.header("Cache-Control", "private, no-store");
    if (!result.ok) {
      return c.json(
        {
          error: result.error,
          ...(result.detail ? { detail: result.detail } : {}),
        },
        result.status
      );
    }
    return c.json(
      {
        success: true,
        message: "Funnel event recorded",
        prospect_id: result.prospect_id,
        stage: result.stage,
        source: result.source,
      },
      201
    );
  } catch (err: any) {
    console.error("[funnel] Error:", err?.message || err);
    return c.json(
      { error: "Failed to record funnel event", detail: err?.message },
      500
    );
  }
});

// ─── Stripe Webhook ─────────────────────────────────────────────────────────
// The signed Stripe handler accepts a service-order callback so only that
// economic path opens a request-scoped Hyperdrive connection.
app.get("/api/stripe/webhook", c => {
  c.header("Cache-Control", "private, no-store");
  return c.json({
    ok: true,
    handler: "present",
    methods: ["POST"],
    canonical: "/api/stripe/webhook",
  });
});

async function stripeWebhookPost(c: {
  env?: Env;
  req: {
    header: (name: string) => string | undefined;
    arrayBuffer: () => Promise<ArrayBuffer>;
  };
  json: (body: unknown, status?: number) => Response;
}) {
  const sig = c.req.header("stripe-signature");
  if (!sig) {
    return c.json({ error: "Missing stripe-signature header" }, 400);
  }
  try {
    hydrateProcessEnv(c.env);
    const { handleStripeWebhook } = await import("../server/webhooks/stripe");
    const rawBody = Buffer.from(await c.req.arrayBuffer());
    const serviceOrderHandler = async (
      session: Parameters<
        typeof import("../server/services/order-payment-handler").handleServiceOrderPayment
      >[0]
    ) => {
      if (!c.env?.HYPERDRIVE) {
        throw markRetryableFulfillment(
          new Error("Service-order Hyperdrive binding unavailable")
        );
      }
      const { createHyperdriveRequestDb } = await import("../server/db");
      const { handleServiceOrderPayment } =
        await import("../server/services/order-payment-handler");
      const requestDb = createHyperdriveRequestDb(c.env);
      try {
        await requestDb.connect();
        return await handleServiceOrderPayment(session, requestDb.db);
      } catch (error) {
        // A missing connection or failed SQL transaction must trigger a
        // Stripe retry, never an HTTP 400 or a false fulfillment receipt.
        throw markRetryableFulfillment(error);
      } finally {
        try {
          await requestDb.close();
        } catch (closeError) {
          console.warn(
            "[Stripe Webhook] Hyperdrive cleanup failed",
            closeError
          );
        }
      }
    };
    const coffeeSupportHandler = async (session: Parameters<
      typeof import("../src/lib/support-coffee").persistCoffeeReceiptForPaidSession
    >[0]) => {
      const {
        isCoffeePaidSession,
        persistCoffeeReceiptForPaidSession,
      } = await import("../src/lib/support-coffee");
      if (!isCoffeePaidSession(session)) return;
      try {
        await persistCoffeeReceiptForPaidSession(session, {
          COFFEE_RECEIPT_PRIVATE_JWK:
            c.env?.COFFEE_RECEIPT_PRIVATE_JWK ||
            process.env.COFFEE_RECEIPT_PRIVATE_JWK,
          COFFEE_RECEIPTS: c.env?.RATE_LIMITER,
        });
      } catch (error) {
        throw markRetryableFulfillment(error);
      }
    };
    const result = await handleStripeWebhook(
      rawBody,
      sig,
      serviceOrderHandler,
      coffeeSupportHandler
    );
    return c.json(result);
  } catch (err: any) {
    console.error(`[Stripe Webhook] Error: ${err.message}`);
    // PM-338: a down duplicate guard, or a paid fulfillment failure, must be
    // 500 so Stripe retries. A bad signature stays 400.
    if (
      err?.name === "StripeEventClaimUnavailableError" ||
      isRetryableFulfillment(err)
    ) {
      return c.json({ error: "Temporarily unavailable; retry" }, 500);
    }
    return c.json({ error: err.message }, 400);
  }
}

app.post("/api/stripe/webhook", c => stripeWebhookPost(c));

// Retired alias (#1406). Answer 410 rather than falling through to ASSETS'
// 404, so a Stripe endpoint still pointed here reads as retired, not missing.
app.post("/api/webhooks/stripe", c => {
  c.header("Cache-Control", "private, no-store");
  return c.json(
    {
      error: "Retired. Stripe webhooks go to /api/stripe/webhook.",
      deprecated: true,
    },
    410
  );
});

app.post("/api/dpp/activate", async c => {
  try {
    hydrateProcessEnv(c.env);
    let body: Record<string, string>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    const stripeSecretKey =
      c.env?.STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY || "";
    let supabase = null;
    const supabaseUrl =
      c.env?.NEXT_PUBLIC_SUPABASE_URL ||
      c.env?.SUPABASE_URL ||
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      process.env.SUPABASE_URL;
    const serviceKey =
      c.env?.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (supabaseUrl && serviceKey) {
      const { createClient } = await import("@supabase/supabase-js");
      supabase = createClient(supabaseUrl, serviceKey);
    }
    const { activateDppMerchant } = await import("../src/lib/dpp-activate");
    const result = await activateDppMerchant({
      body,
      stripeSecretKey,
      supabase,
    });
    c.header("Cache-Control", "private, no-store");
    if (!result.ok) {
      return c.json(
        {
          error: result.error,
          ...(result.detail ? { detail: result.detail } : {}),
        },
        result.status as 400 | 402 | 500
      );
    }
    return c.json(result);
  } catch (err: any) {
    console.error("[dpp/activate] Error:", err?.message || err);
    return c.json({ error: "Activation failed", detail: err?.message }, 500);
  }
});

function edgeSupabase(env?: Env) {
  const supabaseUrl =
    env?.NEXT_PUBLIC_SUPABASE_URL ||
    env?.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL;
  const serviceKey =
    env?.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) return null;
  return import("@supabase/supabase-js").then(({ createClient }) =>
    createClient(supabaseUrl, serviceKey)
  );
}

// DPP publish/verify share the framework-agnostic logic in src/lib so the
// apex checkout origin can complete the publish → verify loop on this worker.
app.post("/api/dpp/publish", async c => {
  try {
    hydrateProcessEnv(c.env);
    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    const supabase = await edgeSupabase(c.env);
    const { publishDpp } = await import("../src/lib/dpp-publish");
    const result = await publishDpp({ body, supabase });
    c.header("Cache-Control", "private, no-store");
    if (!result.ok) {
      return c.json(
        {
          error: result.error,
          ...(result.detail ? { detail: result.detail } : {}),
        },
        result.status
      );
    }
    return c.json(result);
  } catch (err: any) {
    console.error("[dpp/publish] Error:", err?.message || err);
    return c.json({ error: "publish_failed", detail: err?.message }, 500);
  }
});

async function dppVerify(
  c: {
    env?: Env;
    req: {
      json: () => Promise<unknown>;
      query: (name: string) => string | undefined;
    };
    header: (name: string, value: string) => void;
    json: (body: unknown, status?: number) => Response;
  },
  params: { dppId: string; visitId: string | null; source: string }
) {
  hydrateProcessEnv(c.env);
  const supabase = await edgeSupabase(c.env);
  const { verifyDpp } = await import("../src/lib/dpp-verify");
  const result = await verifyDpp({ ...params, supabase });
  c.header("Cache-Control", "private, no-store");
  if (!result.ok) {
    if (result.error === "not_found") {
      return c.json(
        {
          ok: false,
          status: "not_found",
          dpp_id: result.dpp_id,
          proves: result.proves,
          doesNotProve: result.doesNotProve,
          event_recorded: false,
        },
        404
      );
    }
    return c.json(
      {
        error: result.error,
        ...(result.detail ? { detail: result.detail } : {}),
      },
      result.status
    );
  }
  return c.json(result);
}

app.get("/api/dpp/verify", async c => {
  try {
    return await dppVerify(c, {
      dppId: (c.req.query("dpp_id") || "").trim(),
      visitId: (c.req.query("visit_id") || "").trim() || null,
      source: (c.req.query("source") || "direct").trim() || "direct",
    });
  } catch (err: any) {
    console.error("[dpp/verify] Error:", err?.message || err);
    return c.json({ error: "verify_failed", detail: err?.message }, 500);
  }
});

app.post("/api/dpp/verify", async c => {
  try {
    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    return await dppVerify(c, {
      dppId: String(body.dpp_id || "").trim(),
      visitId: String(body.visit_id || "").trim() || null,
      source: String(body.source || "direct"),
    });
  } catch (err: any) {
    console.error("[dpp/verify] Error:", err?.message || err);
    return c.json({ error: "verify_failed", detail: err?.message }, 500);
  }
});

app.get("/api/automation/cron", async c => {
  hydrateProcessEnv(c.env);
  c.header("Cache-Control", "private, no-store");
  c.header("CDN-Cache-Control", "no-store");
  const { authorizeGenesis, genesisJson, runGenesisCycle } =
    await import("../src/lib/genesis-cycle");
  if (!authorizeGenesis(c.req.raw)) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  try {
    const results = await runGenesisCycle();
    return c.json(genesisJson(results));
  } catch (err: any) {
    console.error("[automation/cron] failed:", err);
    return c.json(
      {
        error: "Genesis cron failed",
        details: err instanceof Error ? err.message : String(err),
      },
      500
    );
  }
});

app.get("/api/cron/dpp-exceptions", async c => {
  hydrateProcessEnv(c.env);
  c.header("Cache-Control", "private, no-store");
  c.header("CDN-Cache-Control", "no-store");
  const { isCronAuthorized } = await import("../src/lib/cron-auth");
  if (!isCronAuthorized(c.req.raw)) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  try {
    const { runDppExceptionsReport } = await import("../src/lib/dpp-loop");
    const { supabaseAdmin } = await import("../src/lib/supabase-admin");
    return c.json(await runDppExceptionsReport(supabaseAdmin));
  } catch (err: any) {
    console.error("[cron/dpp-exceptions] failed:", err);
    return c.json(
      {
        error: "DPP exception cron failed",
        details: err instanceof Error ? err.message : String(err),
      },
      500
    );
  }
});

// ─── Paddle Webhook ─────────────────────────────────────────────────────────
// handlePaddleWebhook(db, req, res) takes Express-shaped req/res objects
// directly (not a framework-agnostic signature like the other webhook
// handlers) — this is a minimal req/res shim rather than a rewrite of
// server/paddle/webhook.ts, which only touches req.headers, req.body, and
// res.status()/res.json().
app.post("/api/paddle/webhook", async c => {
  const sig = c.req.header("paddle-signature");
  if (!sig) {
    return c.json({ error: "Missing paddle-signature header" }, 400);
  }
  try {
    const { handlePaddleWebhook } = await import("../server/paddle/webhook");
    const bodyText = await c.req.text();
    const db = getHyperdriveDb(c.env);
    let statusCode = 200;
    let responseBody: unknown = null;
    const fakeReq = {
      headers: { "paddle-signature": sig },
      body: { toString: () => bodyText },
    } as any;
    const fakeRes = {
      status(code: number) {
        statusCode = code;
        return fakeRes;
      },
      json(body: unknown) {
        responseBody = body;
        return fakeRes;
      },
    } as any;
    await handlePaddleWebhook(db, fakeReq, fakeRes);
    return c.json(responseBody as any, statusCode as any);
  } catch (err: any) {
    console.error(`[Paddle Webhook] Error: ${err.message}`);
    return c.json({ error: err.message }, 400);
  }
});

// ─── Instantly.ai Webhook ───────────────────────────────────────────────────
app.post("/api/webhooks/instantly", async c => {
  const secret =
    c.env?.INSTANTLY_WEBHOOK_SECRET || process.env.INSTANTLY_WEBHOOK_SECRET;
  if (!secret)
    return c.json({ error: "Instantly webhook secret not configured" }, 503);
  const provided = c.req.header("x-webhook-secret");
  if (!provided || !timingSafeEqualStrings(provided, secret)) {
    return c.json({ error: "Invalid webhook secret" }, 401);
  }
  try {
    const { handleInstantlyWebhook } =
      await import("../server/webhooks/instantly");
    const payload = await c.req.json();
    const result = await handleInstantlyWebhook(payload);
    return c.json(result);
  } catch (err: any) {
    console.error(`[Instantly Webhook] Error: ${err.message}`);
    return c.json({ error: err.message }, 500);
  }
});

// ─── DocuSign Webhook ───────────────────────────────────────────────────────
app.post("/api/webhooks/docusign", async c => {
  const secret = process.env.DOCUSIGN_WEBHOOK_SECRET;
  if (secret) {
    const provided = c.req.header("x-docusign-secret");
    if (!provided || !timingSafeEqualStrings(provided, secret)) {
      return c.json({ error: "Invalid webhook secret" }, 401);
    }
  }
  try {
    const { handleDocuSignWebhook } =
      await import("../server/webhooks/docusign");
    const payload = await c.req.json();
    const db = getHyperdriveDb(c.env);
    const result = await handleDocuSignWebhook(db, payload);
    return c.json(result);
  } catch (err: any) {
    console.error(`[DocuSign Webhook] Error: ${err.message}`);
    return c.json({ error: err.message }, 500);
  }
});

// ─── AgentZ orchestration webhook + status ──────────────────────────────────
// Ported from src/app/api/agentz/{webhook,status}/route.ts (Next.js/Vercel,
// now dead — see workers/authichain-com/src/index.ts). Same behavior: Supabase
// service-role writes to lead_captures / automation_logs. Logic unchanged,
// only the request/response plumbing moved from Next's NextRequest/
// NextResponse to Hono's Context, and the secret check now uses this file's
// existing timing-safe comparison (the Next.js route used plain `===`).
// Called by .github/workflows/agentz-orchestration.yml's "Notify AgentZ
// Webhook" step, which was 404ing on every run because it hit dead Vercel.
app.post("/api/agentz/webhook", async c => {
  const secret = process.env.AGENTZ_WEBHOOK_SECRET;
  const provided = c.req.header("x-agentz-secret");
  if (!secret || !provided || !timingSafeEqualStrings(provided, secret)) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  let body: { event?: string; payload?: Record<string, unknown> };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }

  const { event, payload = {} } = body;
  if (!event) return c.json({ error: "Missing event" }, 400);

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    return c.json({ error: "Supabase not configured" }, 503);
  }

  const { createClient } = await import("@supabase/supabase-js");
  const admin = createClient(supabaseUrl, serviceKey);

  if (event === "lead.qualified") {
    const email = payload.email as string | undefined;
    if (email) {
      await admin.from("lead_captures").upsert(
        {
          email,
          name: payload.name as string | undefined,
          source: "agentz",
          product_interest: (payload.product as string) || "authichain",
          metadata: JSON.stringify(payload),
          status: "qualified",
        },
        { onConflict: "email", ignoreDuplicates: false }
      );
    }
  }

  await admin.from("automation_logs").insert({
    workflow_name: `agentz_${event.replace(".", "_")}`,
    trigger_type: "webhook",
    status: payload.status === "failure" ? "failure" : "success",
    payload: JSON.stringify({ event, ...payload }),
  });

  return c.json({ ok: true, event });
});

app.get("/api/agentz/status", async c => {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    return c.json({ error: "Supabase not configured" }, 503);
  }

  const { createClient } = await import("@supabase/supabase-js");
  const admin = createClient(supabaseUrl, serviceKey);

  const limit = Number(c.req.query("limit") ?? "50");
  const { data, error } = await admin
    .from("automation_logs")
    .select("id, workflow_name, trigger_type, status, payload, created_at")
    .ilike("workflow_name", "agentz_%")
    .order("created_at", { ascending: false })
    .limit(Math.min(Number.isFinite(limit) ? limit : 50, 200));

  if (error) {
    return c.json({ error: error.message }, 500);
  }

  const summary = {
    total: data?.length ?? 0,
    byWorkflow: {} as Record<
      string,
      { count: number; lastRun: string; lastStatus: string }
    >,
  };

  for (const row of data ?? []) {
    const name = row.workflow_name as string;
    const existing = summary.byWorkflow[name];
    if (!existing) {
      summary.byWorkflow[name] = {
        count: 1,
        lastRun: row.created_at as string,
        lastStatus: row.status as string,
      };
    } else {
      existing.count += 1;
    }
  }

  return c.json({ ok: true, summary, logs: data });
});

// ─── Admin ops console (client/src/pages/OpsDashboard.tsx) ─────────────────
app.get("/api/admin/ops", async c => {
  const { sdk } = await import("../server/_core/sdk");
  const user = await sdk.authenticateRequest(c.req.raw).catch(() => null);
  if (!user) {
    return c.json({ error: "Not signed in" }, 401);
  }
  if (user.role !== "admin") {
    return c.json({ error: "Admin only" }, 403);
  }
  try {
    const { getOpsSummary } = await import("../server/_core/db-helpers");
    const db = getHyperdriveDb(c.env);
    const summary = await getOpsSummary(db);
    return c.json(summary);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : "ops query failed" },
      500
    );
  }
});

// ─── OAuth callback ─────────────────────────────────────────────────────────
app.get("/api/oauth/callback", async c => {
  const code = c.req.query("code");
  const state = c.req.query("state");

  if (!code || !state) {
    return c.json({ error: "code and state are required" }, 400);
  }

  try {
    const { sdk } = await import("../server/_core/sdk");
    const tokenResponse = await sdk.exchangeCodeForToken(code, state);
    const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);

    if (!userInfo.openId) {
      return c.json({ error: "openId missing from user info" }, 400);
    }

    const { upsertUser } = await import("../server/_core/db-helpers");
    const db = getHyperdriveDb(c.env);
    await upsertUser(db, {
      openId: userInfo.openId,
      name: userInfo.name || null,
      email: userInfo.email ?? null,
      loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
      lastSignedIn: new Date(),
    });

    const sessionToken = await sdk.createSessionToken(userInfo.openId, {
      name: userInfo.name || "",
      expiresInMs: ONE_YEAR_MS,
    });

    // isSecureRequest() (server/_core/cookies.ts) takes an Express Request;
    // the Workers equivalent is context.workers.ts's own protocol check,
    // mirrored here since it isn't exported as a standalone helper.
    const url = new URL(c.req.url);
    const forwardedProto = c.req.header("x-forwarded-proto");
    const secure =
      url.protocol === "https:" ||
      (forwardedProto
        ?.split(",")
        .some(p => p.trim().toLowerCase() === "https") ??
        false);

    const cookieOptions = getSessionCookieOptions(secure);
    const cookieParts = [
      `${COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
      `Path=${cookieOptions.path}`,
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${Math.floor(ONE_YEAR_MS / 1000)}`,
    ];
    if (cookieOptions.secure) cookieParts.push("Secure");
    c.header("Set-Cookie", cookieParts.join("; "));

    return c.redirect("/", 302);
  } catch (error) {
    console.error("[OAuth] Callback failed", error);
    return c.json({ error: "OAuth callback failed" }, 500);
  }
});

function escapeContactHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ─── Contact form (server/contact/index.ts's router body, ported directly —
// it's a single POST / handler with no Express-specific internals beyond
// req.body/res.json) ─────────────────────────────────────────────────────
app.post("/api/contact", async c => {
  try {
    const body = await c.req.json().catch(() => ({}) as any);
    const { name, email, company, message, subject } = body ?? {};

    if (!name || !email || !message) {
      return c.json(
        { success: false, error: "Name, email, and message are required" },
        400
      );
    }

    const emailRegex = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
    if (!emailRegex.test(email)) {
      return c.json({ success: false, error: "Invalid email address" }, 400);
    }

    const safeName = escapeContactHtml(name);
    const safeEmail = escapeContactHtml(email);
    const safeCompany = escapeContactHtml(company || "N/A");
    const safeMessage = escapeContactHtml(message);
    const safeSubject = subject
      ? escapeContactHtml(subject)
      : `Contact form: ${safeName}`;

    const smtpHost = process.env.SMTP_HOST;
    const smtpUser = process.env.SMTP_USER;
    const smtpPass = process.env.SMTP_PASS;
    const toEmail = process.env.CONTACT_EMAIL || "hello@authichain.com";

    if (smtpHost && smtpUser && smtpPass) {
      // nodemailer needs Node net/tls; loaded lazily so requests that never
      // hit this SMTP-configured branch don't pay the Workers nodejs_compat
      // module cost (same lazy-load rationale as server/email-service.ts).
      const nodemailer = (await import("nodemailer")).default;
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port: Number(process.env.SMTP_PORT || 587),
        secure: false,
        auth: { user: smtpUser, pass: smtpPass },
      });

      await transporter.sendMail({
        from: `"${safeName}" <${smtpUser}>`,
        replyTo: safeEmail,
        to: toEmail,
        subject: safeSubject,
        text: `Name: ${name}\nEmail: ${email}\nCompany: ${company || "N/A"}\nMessage:\n${message}`,
        html: `<p><strong>Name:</strong> ${safeName}</p><p><strong>Email:</strong> ${safeEmail}</p><p><strong>Company:</strong> ${safeCompany}</p><p><strong>Message:</strong></p><p>${safeMessage}</p>`,
      });
    }

    return c.json({
      success: true,
      message: "Thank you for your message. We will be in touch shortly.",
    });
  } catch (error) {
    console.error("Contact form error:", error);
    return c.json(
      {
        success: false,
        error: "Failed to process your request. Please try again.",
      },
      500
    );
  }
});

// ─── GPT plugin REST endpoints (server/gpt/router.ts's Express Router,
// ported route-by-route — each handler only touched req.body/req.query and
// a getDb() bridge, replaced here with c.req.json()/c.req.query() and
// getHyperdriveDb(c.env)) ────────────────────────────────────────────────

// POST /api/gpt/verify - Verify product authenticity
app.post("/api/gpt/verify", async c => {
  try {
    const body = await c.req.json().catch(() => ({}) as any);
    const productId = body?.productId;
    if (!productId) return c.json({ error: "productId required" }, 400);
    const db = getHyperdriveDb(c.env);
    const [product] = await db
      .select()
      .from(products)
      .where(eq(products.id, Number(productId)))
      .limit(1);
    // A registry lookup never verifies (docs/attestation/verification-decision.md):
    // not found is not counterfeit, and a matching row is not authentic.
    if (!product) {
      return c.json({
        verified: false,
        trustScore: null,
        ...registryLookupDecision(null),
      });
    }
    const [cert] = await db
      .select()
      .from(certificates)
      .where(eq(certificates.productId, product.id))
      .limit(1);
    const decision = registryLookupDecision(cert ?? { status: "uncertified" });
    return c.json({
      verified: decision.valid,
      trustScore: null,
      productName: product.name,
      brand: product.brand ?? null,
      certificateId: cert?.id ?? null,
      ...decision,
    });
  } catch (err) {
    console.error("[GPT /verify]", err);
    return c.json({ error: "Internal error during verification" }, 500);
  }
});

// POST /api/gpt/qr/generate - Generate a QR code
app.post("/api/gpt/qr/generate", async c => {
  try {
    const body = await c.req.json().catch(() => ({}) as any);
    const { productId, style, size } = body ?? {};
    if (!productId) return c.json({ error: "productId required" }, 400);
    const verifyUrl = `https://authichain.govchain.us/verify/${productId}`;
    return c.json({
      qrUrl: verifyUrl,
      embedUrl: `https://authichain.govchain.us/api/qr/${productId}?style=${style || "default"}&size=${size || 256}`,
      message: `QR code generated for product ${productId}`,
    });
  } catch (err) {
    console.error("[GPT /qr/generate]", err);
    return c.json({ error: "QR generation failed" }, 500);
  }
});

// GET /api/gpt/certificates/verify - Check certificate by number
app.get("/api/gpt/certificates/verify", async c => {
  try {
    const certNumber = c.req.query("certNumber");
    if (!certNumber) return c.json({ error: "certNumber required" }, 400);
    if (certNumber.length > 64)
      return c.json({ error: "certNumber too long" }, 400);
    const db = getHyperdriveDb(c.env);
    const [cert] = await db
      .select()
      .from(certificates)
      .where(eq(certificates.certificateNumber, certNumber))
      .limit(1);
    if (!cert) return c.json(registryLookupDecision(null));
    return c.json({
      certificateId: cert.id,
      issuedAt: cert.issuedAt,
      ...registryLookupDecision(cert),
    });
  } catch (err) {
    console.error("[GPT /certificates/verify]", err);
    return c.json({ error: "Certificate check failed" }, 500);
  }
});

// POST /api/gpt/cannabis/verify - Verify cannabis strain (by product name)
app.post("/api/gpt/cannabis/verify", async c => {
  try {
    const body = await c.req.json().catch(() => ({}) as any);
    const { strainName, batchId } = body ?? {};
    if (!batchId && !strainName) {
      return c.json({ error: "strainName or batchId required" }, 400);
    }
    const db = getHyperdriveDb(c.env);
    const [product] = strainName
      ? await db
          .select()
          .from(products)
          .where(eq(products.name, strainName))
          .limit(1)
      : [];
    // A name match is not a lab result and says nothing about METRC.
    const decision = registryLookupDecision(
      product ? { status: "name_match" } : null
    );
    return c.json({
      verified: decision.valid,
      strainName: strainName || null,
      batchId: batchId || null,
      metrc_compliance: "not_assessed",
      ...decision,
    });
  } catch (err) {
    console.error("[GPT /cannabis/verify]", err);
    return c.json({ error: "Cannabis verification failed" }, 500);
  }
});

// POST /api/gpt/trust-score - Compute trust score
app.post("/api/gpt/trust-score", async c => {
  try {
    const body = await c.req.json().catch(() => ({}) as any);
    const productId = body?.productId;
    if (!productId) return c.json({ error: "productId required" }, 400);
    const db = getHyperdriveDb(c.env);
    const [product] = await db
      .select()
      .from(products)
      .where(eq(products.id, Number(productId)))
      .limit(1);
    if (!product)
      return c.json({ trustScore: null, ...registryLookupDecision(null) });
    const [cert] = await db
      .select()
      .from(certificates)
      .where(eq(certificates.productId, product.id))
      .limit(1);
    // The old 85/15 score was a constant keyed on "a certificate row exists"
    // and labelled products without one SUSPICIOUS. No score is computed here.
    return c.json({
      trustScore: null,
      productName: product.name,
      ...registryLookupDecision(cert ?? { status: "uncertified" }),
    });
  } catch (err) {
    console.error("[GPT /trust-score]", err);
    return c.json({ error: "Trust score computation failed" }, 500);
  }
});

// Exact authenticated DB attestation must precede generic internal-key middleware.
// It forwards only this route to authichain-app's independently authenticated
// Next endpoint; all other /api/internal routes retain x-internal-secret.
app.all("/api/internal/runtime-db-attestation", c =>
  proxyRuntimeDbAttestation(c.req.raw, c.env?.VERIFY_APP),
);

// ─── Internal API for the authichain-gateway Cloudflare Worker
// (server/internal-api.ts's Express Router, ported route-by-route).
// Protected by X-Internal-Secret header. ────────────────────────────────
app.use("/api/internal/*", async (c, next) => {
  const secret = c.req.header("x-internal-secret");
  const { ENV } = await import("../server/_core/env");
  if (!secret || !timingSafeEqualStrings(secret, ENV.internalApiSecret)) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  await next();
});

// POST /api/internal/verify
app.post("/api/internal/verify", async c => {
  try {
    const body = await c.req.json().catch(() => ({}) as any);
    const { identifier, productId, barcode } = body ?? {};
    const lookupId = identifier || productId || barcode;
    if (!lookupId)
      return c.json(
        { error: "identifier, productId, or barcode required" },
        400
      );

    // This used to ask an LLM whether an unknown identifier was authentic and
    // return its guess as `verified`, with a fixed trustScore of 95 and five
    // agents listed for any certificate. A guess is not evidence: an unknown
    // identifier is not_found, and a known one is a registry record only.
    const db = getHyperdriveDb(c.env);
    const { getCertificateByNumber } =
      await import("../server/content-db-helpers");
    const cert = await getCertificateByNumber(db, String(lookupId));
    const decision = registryLookupDecision(cert ?? null);
    return c.json({
      verified: decision.valid,
      type: cert ? "certificate" : "not_found",
      ...(cert ? { certificate: cert } : {}),
      trustScore: null,
      ...decision,
    });
  } catch (err: any) {
    console.error("[Internal API] verify error:", err.message);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// POST /api/internal/qr/generate
app.post("/api/internal/qr/generate", async c => {
  try {
    const body = await c.req.json().catch(() => ({}) as any);
    const { url, data, style, productName, brand, productId } = body ?? {};
    const qrData = url || data;
    if (!qrData) return c.json({ error: "url or data required" }, 400);

    const { generateProductQRON } = await import("../server/qron-service");
    const result = await generateProductQRON({
      productId: productId || 0,
      productName: productName || "Product",
      brand: brand || undefined,
      tier: style === "premium" ? "premium" : "standard",
      verifyUrl: qrData,
    });

    return c.json(result);
  } catch (err: any) {
    console.error("[Internal API] qr/generate error:", err.message);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// POST /api/internal/certificates/verify
app.post("/api/internal/certificates/verify", async c => {
  try {
    const body = await c.req.json().catch(() => ({}) as any);
    const raw = body?.certNumber ?? body?.number;
    const number = typeof raw === "string" ? raw : undefined;
    if (!number)
      return c.json({ error: "certNumber body field required" }, 400);
    if (number.length > 64)
      return c.json({ error: "certNumber too long" }, 400);

    const db = getHyperdriveDb(c.env);
    const { getCertificateByNumber } =
      await import("../server/content-db-helpers");
    const cert = await getCertificateByNumber(db, number);
    if (!cert)
      return c.json({ error: "Certificate not found", valid: false }, 404);

    return c.json({
      valid: cert.status === "active",
      certificate: cert,
      issuedAt: cert.issuedAt,
      expiresAt: cert.expiresAt,
      blockchainVerified: !!cert.blockchainTxHash,
    });
  } catch (err: any) {
    console.error("[Internal API] certificates/verify error:", err.message);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// POST /api/internal/cannabis/verify
app.post("/api/internal/cannabis/verify", async c => {
  try {
    const body = await c.req.json().catch(() => ({}) as any);
    const {
      strainId,
      strainName,
      dispensaryId,
      batchId,
      thcPercent,
      cbdPercent,
    } = body ?? {};
    const strain = strainName || strainId;
    if (!strain)
      return c.json({ error: "strainName or strainId required" }, 400);

    // This returned verified:true for any strain name, filled a missing
    // panel with THC 25 / CBD 1, and called any request with a dispensaryId
    // "compliant". Nothing here reads a lab result, so nothing is verified,
    // and a rarity score is only computed from numbers the caller supplied.
    const thc = typeof thcPercent === "number" ? thcPercent : null;
    const cbd = typeof cbdPercent === "number" ? cbdPercent : null;
    let rarityScore: number | null = null;
    let truthLayer: unknown = null;
    if (thc !== null && cbd !== null) {
      const metadata = {
        name: strain,
        type: "HYBRID" as const,
        genetics: ["Unknown"],
        thcContent: thc,
        cbdContent: cbd,
        harvestDate: new Date().toISOString(),
      };
      const profile = {
        thc,
        thca: thc * 1.12,
        cbd,
        cbda: cbd * 1.2,
        total: thc + cbd + 5,
      };
      const { calculateStrainRarity, formatTruthLayerMetadata } =
        await import("../server/cannabis-service");
      rarityScore = calculateStrainRarity(metadata, profile);
      truthLayer = formatTruthLayerMetadata(metadata, profile);
    }

    return c.json({
      verified: false,
      decision: "indeterminate",
      decision_contract: "AuthiChain Verification Decision v1",
      reasons: ["no_lab_evidence", "no_signed_attestation_presented"],
      strainName: strain,
      batchId: batchId || null,
      dispensaryId: dispensaryId || null,
      complianceStatus: "not_assessed",
      rarityScore,
      rarity_basis:
        rarityScore === null ? "not_computed" : "caller_supplied_panel",
      truthLayer,
    });
  } catch (err: any) {
    console.error("[Internal API] cannabis/verify error:", err.message);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// POST /api/internal/trust-score
app.post("/api/internal/trust-score", async c => {
  try {
    const body = await c.req.json().catch(() => ({}) as any);
    const {
      qrDecodePass,
      blockchainCertExists,
      nfcMatch,
      visualMatch,
      geoFenceOk,
    } = body ?? {};

    const { computeTrustScore } = await import("../server/qron-service");
    const score = computeTrustScore({
      qrDecodePass: qrDecodePass === true,
      blockchainCertExists: blockchainCertExists === true,
      communityVerified: visualMatch ? Math.round(visualMatch / 20) : 0,
      communityFlagged: 0,
      openArtRegistered: nfcMatch === true,
    });

    // Every input here is asserted by the caller, so the score is advisory.
    // It never becomes an authenticity verdict.
    const { verdict: _heuristicVerdict, ...advisory } = score;
    return c.json({
      ...advisory,
      advisory: true,
      verified: false,
      decision: "indeterminate",
      decision_contract: "AuthiChain Verification Decision v1",
      reasons: ["caller_asserted_signals_only"],
      inputs: {
        qrDecodePass,
        blockchainCertExists,
        nfcMatch,
        visualMatch,
        geoFenceOk,
      },
    });
  } catch (err: any) {
    console.error("[Internal API] trust-score error:", err.message);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// GET /api/internal/analytics
app.get("/api/internal/analytics", async c => {
  try {
    const period = c.req.query("period") || "30d";
    // Not used for querying below (this endpoint returns static stub
    // metrics), but kept so a misconfigured Hyperdrive binding still
    // surfaces here as a 500 rather than silently returning stub data.
    getHyperdriveDb(c.env);

    return c.json({
      period,
      // Nothing is metered yet. Nulls, not zeros: a zero reads as a
      // measurement. The old activeAgents: 5 was a constant, not a count.
      metered: false,
      verifications: null,
      qrCodesGenerated: null,
      certificatesIssued: null,
      message:
        "Usage metering is not active, so there are no counts to report.",
    });
  } catch (err: any) {
    console.error("[Internal API] analytics error:", err.message);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// POST /api/internal/products/register
app.post("/api/internal/products/register", async c => {
  try {
    const body = await c.req.json().catch(() => ({}) as any);
    const { name, brand, category, serialNumber, description, userId } =
      body ?? {};
    if (!name) return c.json({ error: "name required" }, 400);
    const parsedUserId = parseInt(userId, 10);
    if (!userId || !Number.isFinite(parsedUserId) || parsedUserId <= 0) {
      return c.json({ error: "valid userId required" }, 400);
    }

    const db = getHyperdriveDb(c.env);
    const { createProduct } = await import("../server/content-db-helpers");
    const product = await createProduct(db, {
      name,
      brand,
      category,
      serialNumber,
      description,
      userId: parsedUserId,
      status: "active",
    });

    return c.json({ success: true, product });
  } catch (err: any) {
    console.error("[Internal API] products/register error:", err.message);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// POST /api/internal/usage/report
app.post("/api/internal/usage/report", async c => {
  try {
    const body = await c.req.json().catch(() => ({}) as any);
    const { records } = body ?? {};
    if (!Array.isArray(records) || records.length === 0) {
      return c.json({ error: "records array required" }, 400);
    }

    const usageDb = getHyperdriveDb(c.env);
    const { reportUsageToStripe } = await import("../server/tenant-billing");
    await Promise.all(
      records.map((r: { tenantId: number; endpoint: string; count: number }) =>
        reportUsageToStripe(usageDb, r.tenantId, r.endpoint, r.count)
      )
    );

    return c.json({ success: true, processed: records.length });
  } catch (err: any) {
    console.error("[Internal API] usage/report error:", err.message);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// GET /api/internal/tenant
app.get("/api/internal/tenant", async c => {
  try {
    const authHeader = c.req.header("authorization");
    const apiKey = authHeader?.startsWith("Bearer ")
      ? authHeader.slice(7)
      : null;
    if (!apiKey)
      return c.json({ error: "Authorization: Bearer <apiKey> required" }, 400);

    const db = getHyperdriveDb(c.env);
    const { getWhiteLabelByApiKey } =
      await import("../server/content-db-helpers");
    const tenant = await getWhiteLabelByApiKey(db, apiKey);
    if (!tenant) return c.json({ error: "Tenant not found" }, 404);

    return c.json({
      id: tenant.id,
      companyName: tenant.companyName,
      status: tenant.status,
      apiCallLimit: tenant.apiCallLimit,
      monthlyApiCalls: tenant.monthlyApiCalls,
      features: tenant.features,
    });
  } catch (err: any) {
    console.error("[Internal API] tenant error:", err.message);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// ─── Manifest-driven static + SPA routing (Task 3.2) ───────────────────────
// The Worker is the SINGLE routing authority (worker-first, see
// wrangler.toml [assets].run_worker_first). resolveOwner() in route-manifest.ts
// decides the owner of every non-asset navigation request, OVERRIDING what a
// naive static-asset layer would do (e.g. dist/site/admin.html exists because
// Next prerendered /admin, but D1 says /admin -> SPA shell; pricing.html exists
// and D1 says /pricing -> marketing). Static asset dirs (/_next/*, /assets/*)
// are served directly by the Asset Worker and never reach here.

// Cached marketing route set, loaded once from the merged assets dir via the
// ASSETS binding. Module-level cache so we fetch+parse the manifest a single
// time per isolate. Fail-open to an empty set so a missing manifest (or the
// Node vitest suite with a partial env) never 500s — an empty set just means
// resolveOwner treats every unknown path as "spa-fallback".
let _marketingRoutesCache: Promise<Set<string>> | null = null;

async function getMarketingRoutes(env: Env): Promise<Set<string>> {
  if (_marketingRoutesCache) return _marketingRoutesCache;
  _marketingRoutesCache = (async () => {
    try {
      const res = await env.ASSETS.fetch(
        new Request("https://internal/marketing-manifest.json")
      );
      if (!res || res.status !== 200) return new Set<string>();
      const data = (await res.json()) as { routes?: string[] };
      return new Set<string>(Array.isArray(data.routes) ? data.routes : []);
    } catch {
      return new Set<string>();
    }
  })();
  return _marketingRoutesCache;
}

// Test-only: reset the module-level manifest cache between cases so a fresh
// mock env is re-read (see routes.test.ts).
export function __resetMarketingRoutesCache(): void {
  _marketingRoutesCache = null;
}

// Serve the Vite/wouter SPA shell (index.html). wouter resolves the route
// client-side (or renders its own 404).
async function serveSpaShell(c: any): Promise<Response> {
  const res = await c.env.ASSETS.fetch(
    new Request(new URL("/index.html", c.req.url), c.req.raw)
  );
  // Inject per-brand SEO/meta into the otherwise brand-agnostic SPA shell so
  // crawlers and social unfurlers see the correct title/description/OG image
  // per domain, and the SPA reads window.__BRAND__ (no hostname flash). The
  // page BODY is still client-rendered (D2: "SPA picks brand").
  const brand = BRANDS[c.get("brand") as BrandId];
  if (!brand || !res.ok) return res;
  const html = await res.text();
  const path = new URL(c.req.url).pathname;
  const origin = `https://${brand.domain}`;
  const title = `${brand.displayName} — ${brand.tagline}`;
  const desc = brand.description;
  const ogImage = `${origin}/apple-touch-icon-${brand.id}.png`;
  const canonical = `${origin}${path}`;
  const meta =
    `<meta property="og:title" content="${escapeContactHtml(title)}" />` +
    `<meta property="og:description" content="${escapeContactHtml(desc)}" />` +
    `<meta property="og:image" content="${ogImage}" />` +
    `<meta property="og:url" content="${canonical}" />` +
    `<meta property="og:type" content="website" />` +
    `<meta name="twitter:card" content="summary_large_image" />` +
    `<link rel="canonical" href="${canonical}" />` +
    `<script>window.__BRAND__=${JSON.stringify(brand.id)}</script>`;
  const out = html
    .replace(
      /<title>[\s\S]*?<\/title>/,
      `<title>${escapeContactHtml(title)}</title>`
    )
    .replace(
      /<meta\s+name="description"[^>]*>/,
      `<meta name="description" content="${escapeContactHtml(desc)}" />`
    )
    .replace("</head>", `${meta}</head>`);
  return c.html(out, res.status);
}

// Root-level static files the SPA ships alongside index.html (favicons,
// touch icons, robots.txt, sitemap.xml, web manifests, hashed/immutable
// assets, etc.) — these must be raw-fetched from ASSETS instead of getting
// the SPA shell. Deliberately an ALLOWLIST (not a bare "has a dot"
// heuristic): a naive dot-check also matches "*.html" paths like
// /admin.html, which would raw-serve the real prerendered admin.html and
// defeat the CRITICAL D1 invariant that /admin (and its .html twin) must
// always be the SPA shell. Extensions are matched case-insensitively
// against the final path segment.
const STATIC_ASSET_EXTENSIONS = new Set([
  "svg",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "ico",
  "txt",
  "xml",
  "json",
  "webmanifest",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "css",
  "js",
  "map",
  "mp4",
  "webm",
  "avif",
]);

// Per-brand robots.txt / sitemap.xml. These override the single brand-agnostic
// files the SPA ships (otherwise served raw via the extension allowlist), so
// each domain advertises its OWN sitemap and canonical origin.
app.use(
  "/protocol/launch-proof",
  rateLimitMiddleware("launch-proof", 20, 60_000)
);
app.use("/onboard", rateLimitMiddleware("onboard", 20, 60_000));
app.post("/onboard", c => renderDynamicPage(c));
app.post("/onboard/", c => renderDynamicPage(c));
app.use("/generate", rateLimitMiddleware("generate", 20, 60_000));
app.post("/generate", c => renderDynamicPage(c));
app.post("/generate/", c => renderDynamicPage(c));
registerJwksRoute(app);
registerIssuerRoutes(app);
registerAttestationApi(app);
registerComplianceEvaluate(app);
registerX402Routes(app);
registerNotaryRoutes(app);
registerUnsubscribeRoutes(app);
registerInboundRoutes(app);
registerGuardrailApi(app);
registerLeadRoutes(app);
registerResendInbound(app);
registerNurtureReplies(app);

app.get("/robots.txt", c => {
  const brand = BRANDS[c.get("brand") as BrandId];
  const body = `User-agent: *\nAllow: /\nSitemap: https://${brand.domain}/sitemap.xml\n`;
  return c.body(body, 200, { "Content-Type": "text/plain; charset=utf-8" });
});

app.get("/sitemap.xml", async c => {
  const brand = BRANDS[c.get("brand") as BrandId];
  const origin = `https://${brand.domain}`;
  const routes = await getMarketingRoutes(c.env);
  const paths = [
    "/",
    ...[...routes].filter(r => r !== "/" && !r.startsWith("/_")),
  ].sort();
  const urls = paths
    .map(p => `  <url><loc>${origin}${p}</loc></url>`)
    .join("\n");
  const body =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
  return c.body(body, 200, {
    "Content-Type": "application/xml; charset=utf-8",
  });
});

app.get("*", async c => {
  const { pathname: rawPathname } = new URL(c.req.url);
  const appHost =
    c.req.header("x-forwarded-host") ?? c.req.header("host") ?? "";
  if ((rawPathname === "/" || rawPathname === "") && isAppHostname(appHost)) {
    return c.redirect("/dashboard", 302);
  }
  // The dashboard SPA links to these with relative hrefs, but they are only
  // served on the apex (authichain-com worker), so on app.* they 404'd.
  if (isAppHostname(appHost) && APEX_ONLY_PATHS.has(rawPathname)) {
    const { search } = new URL(c.req.url);
    return c.redirect(`https://authichain.com${rawPathname}${search}`, 301);
  }
  // Normalize a trailing slash (except root "/") so /about/ resolves the same
  // as /about; otherwise the exact-match marketing lookup misses and the page
  // wrongly falls through to the SPA shell (an SEO regression for any
  // trailing-slash inbound link or crawler).
  const pathname =
    rawPathname !== "/" && rawPathname.endsWith("/")
      ? rawPathname.replace(/\/+$/, "")
      : rawPathname;

  // Static asset dirs: raw passthrough — the file path IS the URL path.
  // (Normally served directly by the Asset Worker; this is a safety net if a
  // /_next/* request is ever routed worker-first.)
  if (pathname.startsWith("/_next/")) {
    return c.env.ASSETS.fetch(c.req.raw);
  }

  const owner = resolveOwner(pathname, await getMarketingRoutes(c.env));

  // "api" should never reach here (real /api/* routes are registered above).
  // Return JSON 404 — ASSETS has no API files and used to emit an empty 404.
  if (owner === "api") {
    return c.json({ error: "Not found" }, 404);
  }

  // "dynamic": lean Hono-rendered pages (Task 3.3). /s, /p, /verify are real
  // handlers; /onboard and /story are live intake + StoryMode. /status,
  // /grants, /gallery, /reveal, /brand/qron/artwork stay SPA-stubbed.
  if (owner === "dynamic") {
    return renderDynamicPage(c);
  }

  // "marketing": serve the Next-prerendered static HTML for this route.
  if (owner === "marketing") {
    const base = pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
    const htmlUrl = new URL(base + ".html", c.req.url);
    const res = await c.env.ASSETS.fetch(new Request(htmlUrl, c.req.raw));
    if (res.status === 200) return res;
    // marketing-miss -> fall through to the SPA shell below.
  }

  // "spa" | "spa-fallback" | marketing-miss:
  // For spa-fallback, an unknown path whose last segment has a KNOWN STATIC
  // extension (STATIC_ASSET_EXTENSIONS, e.g. /favicon-qron.svg, /robots.txt)
  // is passed through raw so root-level static assets are served correctly.
  // ".html" is deliberately NOT in that allowlist -- e.g. /admin.html must
  // still fall through to the SPA shell below, not raw-serve the real
  // prerendered admin.html (see STATIC_ASSET_EXTENSIONS comment above).
  // Everything else (real SPA routes, unknown navigation) gets the shell.
  if (owner === "spa-fallback") {
    const lastSeg = pathname.split("/").pop() ?? "";
    const dotIdx = lastSeg.lastIndexOf(".");
    const ext = dotIdx >= 0 ? lastSeg.slice(dotIdx + 1).toLowerCase() : "";
    if (STATIC_ASSET_EXTENSIONS.has(ext)) {
      const assetRes = await c.env.ASSETS.fetch(c.req.raw);
      if (assetRes.status === 200) return assetRes;
    }
  }

  return serveSpaShell(c);
});

export { RateLimiter } from "./rate-limiter";
export { L402Claims } from "./l402-claims";

// A single hourly cron trigger fans out to the ten cleared GROUP A jobs — the
// account is capped at five cron triggers, so ten separate schedules were never
// registrable. See cron-dispatch.ts for the reasoning and the dispatch rules.
// NOTE: the trigger itself is still commented out in wrangler.toml; wiring the
// handler here does not by itself schedule anything.
export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    hydrateProcessEnv(env);
    return app.fetch(request, env, ctx);
  },
  scheduled,
};
