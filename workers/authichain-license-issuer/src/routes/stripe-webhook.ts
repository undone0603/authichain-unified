import { verifyStripeSignature } from "../utils/crypto";
import { DB } from "../services/db";
import {
  issueLicenseKey,
  hashKey,
  licenseTierForPriceId,
  seatsForTier,
} from "../services/license";
import {
  notifyAdminNewLicense,
  deliverKeyViaTelegram,
} from "../services/telegram";
import { deliverKeyViaEmail } from "../services/email";
import { describeLicenseBindings } from "./health";
import type { Env } from "../index";

// Live generation plans from src/lib/plans.ts — fulfill into users.generations_limit
const LIVE_GENERATION_PRICES: Record<string, { planId: string; generations: number }> = {
  "price_1UIoEVGqTruSqV8T61lp48wB": { planId: "starter", generations: 100 },
  "price_1UJjzPGqTruSqV8TmhFSc8vh": { planId: "qron_launch", generations: 100 },
  "price_1USNoSGqTruSqV8ThTIW7Ej8": { planId: "qron_launch_annual", generations: 1200 },
  "price_1UIoEYGqTruSqV8TCXTNipvh": { planId: "creator", generations: 500 },
  "price_1Ul7M5GqTruSqV8TSVIH089s": { planId: "dpp_readiness", generations: 50 },
  "price_1TwmD8GqTruSqV8TpAF8dfyA": { planId: "dpp_readiness", generations: 50 },
  "price_1ULPgrGqTruSqV8TyD6x6D0X": { planId: "strainchain_farm", generations: 0 },
  "price_1UHjCZGqTruSqV8T35M6AmoJ": { planId: "strainchain_passport", generations: 0 },
};

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

export async function stripeWebhook(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  void ctx;
  if (
    !env.STRIPE_WEBHOOK_SECRET?.trim() ||
    !env.LICENSE_PRIVATE_KEY_PEM?.trim()
  ) {
    return json(503, {
      error: "license issuer is not fully bound",
      bindings: describeLicenseBindings(env),
    });
  }

  const body = await request.text();
  const header = request.headers.get("Stripe-Signature");

  if (!(await verifyStripeSignature(body, header, env.STRIPE_WEBHOOK_SECRET))) {
    return new Response("Unauthorized", { status: 401 });
  }

  let event: { id?: string; type?: string; data?: { object?: unknown } };
  try {
    event = JSON.parse(body);
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  if (!event.id || !event.type) {
    return new Response("Bad request", { status: 400 });
  }

  // Advisor ruling 2026-10-24: only authichain.com/api/stripe/webhook unlocks
  // the DPP report. Ack a DPP session with 200: no write, no license.
  if (isDppReportCheckout(env, event)) {
    return json(200, { received: true, skipped: "dpp_report" });
  }

  if (await DB.isEventProcessed(env, event.id)) {
    return json(200, { status: "already_processed" });
  }

  // Process before answering Stripe. Returning 2xx from waitUntil used to
  // ack events that never wrote a D1 license (missing customer id, missing
  // signing key, line_items not expanded). Stripe will not retry a 200.
  let outcome: EventOutcome;
  try {
    outcome = await handleEvent(env, {
      ...event,
      id: event.id,
      type: event.type,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    await DB.logEvent(env, event.id, event.type, "error", message);
    return json(500, { status: "error", error: message });
  }

  if (outcome.ignored) {
    // Signature is already verified. Ack with 200 so Stripe stops retrying an
    // event this Worker will never be able to process.
    return json(200, { received: true, ignored: outcome.ignored });
  }

  return json(200, { status: "processed" });
}

type Meta = Record<string, unknown> | null | undefined;
const marksDpp = (m: Meta) => m?.product_line === "dpp_report";

/** DPP report session: configured DPP_REPORT_PRICE_ID, or metadata product_line=dpp_report. */
export function isDppReportCheckout(
  env: { DPP_REPORT_PRICE_ID?: string },
  event: { type?: string; data?: { object?: unknown } }
): boolean {
  if (!event.type?.startsWith("checkout.session.")) return false;
  const s = (event.data?.object ?? {}) as {
    metadata?: Meta;
    line_items?: { data?: Array<{ price?: { id?: string; metadata?: Meta; product?: unknown } }> };
  };
  const dppPrice = env.DPP_REPORT_PRICE_ID?.trim() || "";
  if (marksDpp(s.metadata)) return true;
  if (dppPrice && s.metadata?.stripe_price_id === dppPrice) return true;
  for (const li of s.line_items?.data ?? []) {
    const p = li?.price;
    if (!p) continue;
    if (dppPrice && p.id === dppPrice) return true;
    if (marksDpp(p.metadata)) return true;
    if (p.product && typeof p.product === "object" && marksDpp((p.product as { metadata?: Meta }).metadata)) return true;
  }
  return false;
}

type EventOutcome = { ignored?: "unknown_price" };

async function handleEvent(
  env: Env,
  event: { id: string; type: string; data?: { object?: unknown } }
): Promise<EventOutcome> {
  switch (event.type) {
    case "checkout.session.completed": {
      const result = await handleCheckout(
        env,
        event.data?.object as CheckoutSession
      );
      if (result?.ignored === "unknown_price") {
        const detail = `unknown license price id: ${result.priceId}`;
        console.warn(
          `[license-issuer] ignoring ${event.id} (${event.type}): ${detail}`
        );
        await DB.logEvent(env, event.id, event.type, "ignored", detail);
        return { ignored: "unknown_price" };
      }
      break;
    }
    case "customer.subscription.deleted":
      await handleCancellation(
        env,
        event.data?.object as { customer?: string }
      );
      break;
    default:
      break;
  }
  await DB.logEvent(env, event.id, event.type, "success", "");
  return {};
}

type CheckoutSession = {
  id?: string;
  customer?: string | null;
  customer_email?: string | null;
  customer_details?: { email?: string | null } | null;
  subscription?: string | null;
  metadata?: Record<string, string> | null;
  line_items?: { data?: Array<{ price?: { id?: string } }> };
};

export async function resolveCheckoutPriceId(
  env: Env,
  session: CheckoutSession,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const fromSession =
    session.line_items?.data?.[0]?.price?.id ||
    session.metadata?.priceId ||
    session.metadata?.stripe_price_id ||
    session.metadata?.price_id ||
    "";
  if (fromSession) return fromSession;
  if (!env.STRIPE_SECRET_KEY?.trim() || !session.id) return "";

  // Read-only retrieve + expand. Does not create a charge.
  const url =
    "https://api.stripe.com/v1/checkout/sessions/" +
    encodeURIComponent(session.id) +
    "?expand[]=line_items";
  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
  });
  if (!res.ok) return "";
  const expanded = (await res.json()) as CheckoutSession;
  return expanded.line_items?.data?.[0]?.price?.id || "";
}

export type CheckoutResult = {
  ignored: "unknown_price";
  priceId: string;
} | void;

async function fulfillGenerations(env: Env, session: CheckoutSession, priceId: string): Promise<void> {
  const mapping = LIVE_GENERATION_PRICES[priceId];
  if (!mapping || mapping.generations === 0) return;

  const email = (session.customer_details?.email ?? session.customer_email ?? "").trim();
  if (!email) throw new Error("missing email for generations fulfillment");

  // Current entitlement model: users.generations_limit
  await env.DATABASE.prepare(`
    UPDATE users
    SET generations_limit = COALESCE(generations_limit, 0) + ?,
        updatedAt = now()
    WHERE email = ?
  `).bind(mapping.generations, email).run();

  console.log(JSON.stringify({
    event: "generations_fulfilled",
    planId: mapping.planId,
    generations: mapping.generations,
    email,
  }));
}

export async function handleCheckout(
  env: Env,
  session: CheckoutSession
): Promise<CheckoutResult> {
  const email = (
    session.customer_details?.email ??
    session.customer_email ??
    ""
  ).trim();
  if (!email) {
    throw new Error("checkout.session.completed missing customer email");
  }

  const customerId = (session.customer ?? "").trim() || `email:${email}`;
  const subscriptionId = (session.subscription ?? "").trim();
  const existing = await DB.getByStripeCustomer(env, customerId);
  if (existing?.status === "active") {
    return;
  }

  const priceId = await resolveCheckoutPriceId(env, session);
  if (!priceId) {
    // Could be a transient Stripe API failure while expanding line_items, so
    // keep this a 5xx and let Stripe retry.
    throw new Error("checkout.session.completed missing price id");
  }

  // Fulfill generations for live plans that grant them (additive, independent of license path)
  await fulfillGenerations(env, session, priceId);

  // A price that is not a license SKU (another product on the same Stripe
  // account) will never succeed on retry. Skip it instead of throwing.
  const tier = licenseTierForPriceId(env, priceId);
  if (!tier) {
    return { ignored: "unknown_price", priceId };
  }
  const seats = seatsForTier(tier);
  const jti = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const oneYear = now + 365 * 24 * 3600;

  const key = await issueLicenseKey(env, {
    sub: email,
    tier,
    seats,
    exp: oneYear,
    iat: now,
    jti,
  });

  const keyHash = await hashKey(key);

  await DB.createLicense(env, {
    id: jti,
    email,
    tier,
    seats,
    stripe_customer_id: customerId,
    stripe_subscription_id: subscriptionId,
    key_hash: keyHash,
    status: "active",
    expires_at: new Date(oneYear * 1000).toISOString(),
  });

  const deliveredViaTelegram = await deliverKeyViaTelegram(
    env,
    email,
    tier,
    key
  );
  if (deliveredViaTelegram) {
    await DB.markDelivered(env, jti);
  } else if (env.RESEND_API_KEY) {
    const deliveredViaEmail = await deliverKeyViaEmail(env, email, tier, key);
    if (deliveredViaEmail) {
      await DB.markDelivered(env, jti);
    }
  }
  await notifyAdminNewLicense(env, email, tier, key);
}

async function handleCancellation(
  env: Env,
  subscription: { customer?: string }
): Promise<void> {
  const customerId: string = subscription.customer ?? "";
  if (!customerId) return;

  const record = await DB.getByStripeCustomer(env, customerId);
  if (record) {
    await DB.revoke(env, record.id);
  }
}
