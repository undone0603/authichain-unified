/**
 * Stripe Webhook Handler — server/webhooks/stripe.ts
 *
 * Provides handleStripeWebhook(rawBody, sig) which:
 *  1. Verifies the Stripe signature against every brand's configured secret
 *     (see getWebhookSecretCandidates — different brands' Stripe webhook
 *     endpoints in shared/brands.ts can be signed with different secrets)
 *  2. Handles key lifecycle events and writes to activity_log and revenue_records
 *  3. Updates subscription status in the subscriptions table
 *
 * This module is intentionally side-effect-free at import time so it can be
 * loaded by the main server and imported by tests without starting Stripe.
 *
 * Route registration (POST /api/stripe/webhook) lives in server/_core/app.ts.
 * This is the canonical, live Stripe webhook endpoint — the older
 * src/app/api/webhooks/stripe/route.ts has been retired (returns 410).
 */

import Stripe from "stripe";
import * as db from "../db";
import { getPlanQuota, STRIPE_PRODUCTS } from "../stripe-products";
import { handleServiceOrderPayment } from "../services/order-payment-handler";
import { SERVICE_ORDER_AMOUNT_MISMATCH_REASON } from "../services/order-payment-decision";
import { sendEmail } from "../email-service";
import { BRANDS } from "../../shared/brands";
import { constructStripeEventAsync } from "../../src/lib/stripe-construct-event";
import {
  checkoutRecoveryUrl,
  checkoutSessionEmail,
} from "../../src/lib/checkout-recovery";
import {
  checkoutSessionIdFromEvent,
  recordStripeWebhookDelivery,
  type StripeWebhookDeliveryStatus,
} from "../../src/lib/stripe-webhook-log";
import {
  DPP_INTRO_PRICE_ID,
  DPP_OFFER_KEY,
  planByAmountCents,
  planById,
  planByStripePriceId,
} from "../../src/lib/plans";
import {
  isRetryableFulfillment,
  markRetryableFulfillment,
} from "../../src/lib/retryable-fulfillment";
import { accrueAffiliateCommission } from "../../src/lib/affiliate-accrual";
import { isX402PackCandidate } from "../../src/lib/x402-agent-pack";
import { fulfillX402AgentPackIfPaid, revokeX402AgentPackOnReversal } from "../../src/lib/x402-agent-pack-fulfill";
import { notifyGapReportPaid } from "../../src/lib/billing/gap-report-paid";
import {
  claimStripeEvent,
  StripeEventClaimUnavailableError,
} from "../../src/lib/stripe-webhook-claim";

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  return `${local?.[0] ?? ""}***@${domain}`;
}

// ─── Stripe client (lazy, uses env at call time) ─────────────────────────────

let _stripe: Stripe | null = null;

function getStripeClient(): Stripe {
  if (!_stripe) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key)
      throw new Error("[stripe-webhook] STRIPE_SECRET_KEY not configured");
    _stripe = new Stripe(key, { apiVersion: "2026-08-26.dahlia" as const });
  }
  return _stripe;
}

// ─── Webhook signing secrets (per-brand) ──────────────────────────────────────

/**
 * Apex `authichain-edge-router` hydrates Stripe + Supabase secrets only.
 * Drizzle helpers call getDb() which throws without DATABASE_URL. DPP
 * fulfill writes to Supabase and must not depend on that Node pooler.
 */
async function optionalDb<T>(
  label: string,
  run: () => Promise<T>,
  fallback: T
): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[stripe-webhook] ${label} skipped (${msg})`);
    return fallback;
  }
}

/**
 * Audit rows are a record of what happened, not state a customer depends on.
 * They must never turn a webhook into a 400: on the apex Worker, where
 * DATABASE_URL is absent, an unguarded audit write used to fail every
 * checkout.session.expired before the recovery email went out (102 x 400 in
 * stripe_events up to 2026-09-23). State writes below stay strict so Stripe
 * retries them.
 */
function auditSafe(
  ...args: Parameters<typeof db.logAutomationAudit>
): Promise<void> {
  return optionalDb(
    `audit:${args[0]}`,
    () => db.logAutomationAudit(...args),
    undefined
  );
}

function checkoutLinePriceId(session: Stripe.Checkout.Session): string | null {
  return (
    session.line_items?.data?.[0]?.price?.id ||
    (typeof session.metadata?.stripe_price_id === "string"
      ? session.metadata.stripe_price_id
      : null)
  );
}

/**
 * Fulfillment-collision guard: a $299/mo subscription Checkout Session (e.g.
 * via buy.stripe.com/28E8wP0) carries no PLANS price ID and no metadata.plan,
 * so planByAmountCents(29900) would resolve it to the one-time dpp_readiness
 * plan and grant DPP credits for a recurring subscription. Any Checkout
 * Session that is subscription-mode or otherwise recurring must never fall
 * back to a one-time plan by amount.
 */
function isRecurringCheckoutSession(session: Stripe.Checkout.Session): boolean {
  if (session.mode === "subscription") return true;
  const sub = session.subscription;
  if (typeof sub === "string" ? sub : sub?.id) return true;
  const price = (
    session.line_items?.data?.[0] as unknown as
      | {
          price?: { recurring?: { interval?: string } | null } | null;
        }
      | undefined
  )?.price;
  if (price?.recurring?.interval) return true;
  return false;
}

// Share the same Stripe evidence mapping for first delivery and retries.
// Event-level duplicate claims are not fulfillment receipts for service orders.
function serviceOrderSessionFromCheckout(session: Stripe.Checkout.Session) {
  return {
    id: session.id,
    payment_intent:
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent && typeof session.payment_intent === "object"
          ? session.payment_intent.id
          : undefined,
    status: session.status,
    payment_status: session.payment_status,
    mode: session.mode,
    subscription: session.subscription,
    amount_total: session.amount_total,
    currency: session.currency,
  };
}

function isReplayableCheckoutEvent(type: string): boolean {
  return (
    type === "checkout.session.completed" ||
    type === "checkout.session.async_payment_succeeded"
  );
}

async function getWebhookSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  const { createClient } = await import("@supabase/supabase-js");
  return createClient(url, key);
}

function isDemoCheckoutSession(session: Stripe.Checkout.Session): boolean {
  const metadata = (session.metadata || {}) as Record<string, unknown>;
  const demo = metadata.is_demo ?? metadata.demo;
  return demo === true || demo === "true" || demo === "1";
}

async function fulfillCatalogCreditsIfPaid(
  session: Stripe.Checkout.Session
): Promise<boolean | "reconciliation_required"> {
  // Service orders have a separate atomic payment ledger, not catalogue credits.
  // Metadata.plan and matching amounts must never cross this product boundary.
  if (session.metadata?.type === "one_time_service") return false;
  if (session.payment_status !== "paid") return false;
  // Demo / is_demo sessions must never receive catalog credits. A 100% promo
  // still arrives as payment_status=paid with amount_total=0 — grant those,
  // matching the DPP path. Unknown (null) totals stay ungranted.
  if (isDemoCheckoutSession(session)) return false;
  if (session.amount_total == null || session.amount_total < 0) return false;
  const linePriceId = checkoutLinePriceId(session);
  // Verification packs are NOT QR image-generation packs.
  if (isX402PackCandidate(session.metadata, linePriceId)) return false;
  const { isDppOffer } = await import("../../src/lib/dpp-loop");
  if (isDppOffer(session.metadata || {}, linePriceId)) return false;
  // Certificate fee checkouts (server/certificates/fee-gate.ts) are redeemed
  // by re-reading the session, never by plan provisioning. Skip them so an
  // amount that happens to equal a plan price can't grant that plan.
  const feeKind = session.metadata?.kind;
  if (feeKind === "receipt" || feeKind === "evidence") return false;

  const { PLAN_CREDITS, planByAmountCents, planByStripePriceId } =
    await import("../../src/lib/plans");
  const metaPlan =
    typeof session.metadata?.plan === "string" ? session.metadata.plan : "";
  // Collision guard: a recurring Session must never resolve a one-time plan
  // by amount. Only an explicit PLANS price ID (or explicit metadata below)
  // may provision a subscription-mode checkout.
  const recurring = isRecurringCheckoutSession(session);
  let catalog = planByStripePriceId(linePriceId)?.id;
  if (!catalog && !recurring) {
    // #1890 parity: the amount-only fallback may grant Starter only for a
    // paid, livemode, USD, undiscounted $29.00 session. Nothing else is
    // resolved from the amount.
    const { starterAmountFallbackRefusals, STARTER_FALLBACK_AMOUNT_CENTS } =
      await import("../../src/lib/billing/live-catalog");
    const refusals = starterAmountFallbackRefusals(session, session.livemode);
    if (refusals.length === 0) {
      const byAmount = planByAmountCents(STARTER_FALLBACK_AMOUNT_CENTS);
      if (byAmount?.id === "starter") catalog = byAmount.id;
    } else if (!metaPlan) {
      console.warn("[stripe-webhook] starter amount fallback refused", {
        sessionId: session.id,
        reasons: refusals,
      });
    }
  }
  if (
    !catalog &&
    metaPlan &&
    metaPlan in PLAN_CREDITS &&
    metaPlan !== "starter"
  ) {
    catalog = metaPlan as typeof catalog;
  }
  if (!catalog && metaPlan === "starter" && session.mode === "payment") {
    catalog = "starter";
  }
  if (!catalog) {
    if (recurring) {
      // Explicit unfulfillable-subscription path: record the exception for
      // ops and return WITHOUT granting credits (no throw — an unknown
      // recurring price can never succeed on Stripe retry).
      console.error(
        "[stripe-webhook] unfulfillable recurring checkout: no PLANS price ID " +
          `for session=${session.id} mode=${session.mode ?? "unknown"} ` +
          `amount_total=${session.amount_total ?? "unknown"}`
      );
      try {
        await auditSafe(
          "billing_unfulfillable_subscription",
          {
            eventId: null,
            stripeSessionId: session.id,
            stripeCustomerId:
              typeof session.customer === "string" ? session.customer : null,
            stripeSubscriptionId:
              typeof session.subscription === "string"
                ? session.subscription
                : null,
            amountTotal: session.amount_total ?? null,
            linePriceId,
          },
          undefined
        );
      } catch (auditErr) {
        console.warn(
          "[stripe-webhook] unfulfillable-subscription audit skipped:",
          auditErr instanceof Error ? auditErr.message : String(auditErr)
        );
      }
    }
    return false;
  }

  const supabase = await getWebhookSupabase();
  if (!supabase) {
    throw markRetryableFulfillment(
      new Error(
        "Paid catalog checkout cannot grant: entitlement store unavailable"
      )
    );
  }

  const { provisionPurchase } = await import("../../src/lib/provisioning");
  const email =
    session.customer_details?.email ||
    session.customer_email ||
    (typeof session.metadata?.customer_email === "string"
      ? session.metadata.customer_email
      : null);
  const prov = await provisionPurchase(supabase, {
    email,
    userId: session.metadata?.user_id || null,
    plan: catalog,
    brand: (session.metadata?.brand as "authichain") || "authichain",
    stripeCustomerId:
      typeof session.customer === "string" ? session.customer : null,
    stripeSubscriptionId:
      typeof session.subscription === "string" ? session.subscription : null,
    sessionId: session.id,
  });
  if (prov.status === "upsert_failed") {
    throw new Error(
      `Catalogue provision failed: ${prov.error || "profiles upsert failed"}`
    );
  }
  // A paid checkout without a buyer identity cannot receive a grant. Persist
  // a reconciliation hold instead of acknowledging successful fulfillment.
  if (prov.status === "no_identity") return "reconciliation_required";
  return prov.status === "provisioned";
}

function isStarterCheckoutSession(session: Stripe.Checkout.Session): boolean {
  if (session.metadata?.type === "one_time_service") return false;
  if (session.mode !== "payment" || isRecurringCheckoutSession(session)) {
    return false;
  }

  const linePrice = planByStripePriceId(checkoutLinePriceId(session));
  if (linePrice) return linePrice.id === "starter";

  const amountPlan = planByAmountCents(session.amount_total);
  if (amountPlan) return amountPlan.id === "starter";

  return session.metadata?.plan === "starter";
}

/**
 * The one-time $299 DPP checkout is not a monthly plan. Its abandoned-cart
 * email must never quote the Starter monthly price or Starter features (F3).
 */
function isDppRecoverySession(session: Stripe.Checkout.Session): boolean {
  if (isRecurringCheckoutSession(session)) return false;
  const meta = session.metadata || {};
  const offer = String(meta.offer || meta.offer_key || "");
  if (meta.plan === "dpp_readiness" || offer === DPP_OFFER_KEY) return true;
  const linePriceId = checkoutLinePriceId(session);
  // Resolve only exact Stripe Price IDs; never infer DPP from amount alone.
  return planByStripePriceId(linePriceId)?.id === "dpp_readiness";
}

export function buildCheckoutRecoveryEmail(
  session: Stripe.Checkout.Session,
  plan: Plan,
  name: string,
  continueUrl: string
): {
  template: "dpp_readiness" | "subscription";
  subject: string;
  body: string;
} {
  if (isDppRecoverySession(session)) {
    const dpp = planById("dpp_readiness");
    const productName = dpp?.name ?? "EU DPP Workspace";
    const linePriceId = checkoutLinePriceId(session);
    const price = linePriceId === DPP_INTRO_PRICE_ID ? 2.99 : dpp?.price ?? 299;
    return {
      template: "dpp_readiness",
      subject: `You left something behind — complete your AuthiChain ${productName} checkout`,
      body: `Hi ${name},\n\nWe noticed you started checkout for the AuthiChain ${productName} (a one-time payment of $${price}, not a subscription) but didn't finish.\n\nReady to pick up where you left off? Visit ${continueUrl} to continue.\n\nBest,\nThe AuthiChain Team\nhttps://authichain.com`,
    };
  }
  const product = STRIPE_PRODUCTS[plan] ?? STRIPE_PRODUCTS.starter;
  const monthlyPrice = (product.priceMonthly / 100).toFixed(0);
  return {
    template: "subscription",
    subject: `You left something behind — complete your AuthiChain ${product.name} setup`,
    body: `Hi ${name},\n\nWe noticed you started setting up AuthiChain ${product.name} ($${monthlyPrice}/mo) but didn't complete checkout.\n\nHere's what you're missing out on:\n${product.features.map(f => `• ${f}`).join("\n")}\n\nReady to pick up where you left off? Visit ${continueUrl} to continue.\n\nBest,\nThe AuthiChain Team\nhttps://authichain.com`,
  };
}

async function resolveStarterGrowthBuyerEmail(
  session: Stripe.Checkout.Session
): Promise<string | null> {
  const checkoutEmail = checkoutSessionEmail(session);
  if (checkoutEmail) return checkoutEmail.toLowerCase();

  // Some authenticated Checkout Sessions carry the profile ID in metadata
  // but no email fields. Resolve the profile's stored email before labelling
  // founder/non-founder; an unknown email must never default to founder=false.
  const profileId = session.metadata?.user_id?.trim();
  if (!profileId) return null;

  const supabase = await getWebhookSupabase();
  if (!supabase) {
    throw new Error(
      "Growth event store unavailable while resolving buyer identity"
    );
  }
  const { data, error } = await supabase
    .from("profiles")
    .select("email")
    .eq("id", profileId)
    .maybeSingle();
  if (error) {
    throw new Error("Growth buyer profile lookup failed: " + error.message);
  }

  const email = typeof data?.email === "string" ? data.email.trim() : "";
  return email.includes("@") ? email.toLowerCase() : null;
}

async function recordStarterGrowthEvent(
  event: "checkout_abandoned" | "purchase_starter_succeeded",
  session: Stripe.Checkout.Session,
  emailOverride?: string | null
): Promise<void> {
  try {
    const supabase = await getWebhookSupabase();
    if (!supabase) {
      throw new Error("Growth event store unavailable");
    }

    const { buildGrowthEvent, hashEmail } =
      await import("../../src/lib/growth/emit");
    const payload = await buildGrowthEvent({
      event,
      sku: "starter",
      email: emailOverride ?? checkoutSessionEmail(session),
    });
    const { error } = await supabase.rpc("growth_record_event_idempotent", {
      p_event: payload.event,
      p_loop: payload.loop,
      p_sku: payload.sku,
      p_founder: payload.founder,
      p_email_hash: payload.email_hash ?? null,
      p_occurred_at: payload.occurred_at,
      p_idempotency_key: await hashEmail(session.id),
    });
    if (error) {
      throw new Error(`Growth event ${event} write failed: ${error.message}`);
    }
  } catch (err) {
    const failure = err instanceof Error ? err : new Error(String(err));
    throw markRetryableFulfillment(failure);
  }
}

/**
 * A positive-value DPP payment whose settlement is permanently ineligible
 * (discount, wrong total) is never granted, and Stripe must stop retrying.
 * It is also never "success": persist an actionable reconciliation hold, and
 * fail closed (retryable) if the hold cannot be stored. No refund, revoke, or
 * charge happens here; support resolves the hold.
 */
async function holdIneligibleDppSettlement(
  logDelivery: (
    status: StripeWebhookDeliveryStatus,
    extras?: { httpStatus?: number | null; error?: string | null }
  ) => Promise<{ ok: boolean; detail?: string }>,
  type: string,
  duplicate: boolean
) {
  const hold = await logDelivery("reconciliation_required", {
    httpStatus: 200,
    error: "dpp_ineligible_settlement",
  });
  if (!hold.ok || hold.detail === "base_columns_only") {
    throw markRetryableFulfillment(
      new Error("Could not persist DPP ineligible-settlement hold")
    );
  }
  return {
    received: true,
    type,
    ...(duplicate ? { duplicate: true } : {}),
    handled: false,
    reconciliationRequired: true,
  };
}

async function fulfillDppCheckoutIfPaid(
  session: Stripe.Checkout.Session
): Promise<"ineligible_settlement" | null> {
  // $0 DPP-SMOKE sessions still arrive as payment_status=paid. Do not
  // gate on amount_total > 0 or is_demo — that was not the live miss,
  // and it would drop every current smoke.
  if (session.payment_status !== "paid") return null;

  const { isDppCheckoutCandidate } =
    await import("../../src/lib/dpp-payment-eligibility");
  if (!isDppCheckoutCandidate(session)) return null;
  const linePriceId = checkoutLinePriceId(session);

  // Collision guard: DPP readiness is a one-time $299 audit. A recurring
  // (subscription-mode) Session must never enter the DPP grant path, even
  // when its metadata claims the DPP offer — the subscription lifecycle
  // handler owns recurring entitlements.
  if (isRecurringCheckoutSession(session)) {
    console.error(
      "[stripe-webhook] refusing DPP fulfill for recurring checkout: " +
        `session=${session.id} mode=${session.mode ?? "unknown"}`
    );
    try {
      await auditSafe(
        "billing_unfulfillable_subscription",
        {
          eventId: null,
          stripeSessionId: session.id,
          reason: "recurring_session_claimed_dpp_offer",
          linePriceId,
        },
        undefined
      );
    } catch (auditErr) {
      console.warn(
        "[stripe-webhook] unfulfillable-subscription audit skipped:",
        auditErr instanceof Error ? auditErr.message : String(auditErr)
      );
    }
    return null;
  }

  // The webhook payload usually lacks expanded line items. Retrieve the
  // current Stripe record; event metadata and amount alone are not price proof.
  const verified = await getStripeClient().checkout.sessions.retrieve(
    session.id,
    {
      expand: ["line_items"],
    }
  );
  if (verified.payment_status !== "paid" || verified.status !== "complete") {
    throw markRetryableFulfillment(
      new Error("DPP payment not complete in Stripe")
    );
  }

  const supabase = await getWebhookSupabase();
  if (!supabase) {
    throw markRetryableFulfillment(
      new Error("DPP paid but entitlement store unavailable")
    );
  }

  const { fulfillDppPaidSession } =
    await import("../../src/lib/dpp-fulfill-checkout");
  const actualPrice = verified.line_items?.data?.[0]?.price?.id ?? null;
  const grant = await fulfillDppPaidSession(supabase, verified, actualPrice);
  // Permanent money refusal: nothing was granted and Stripe must not retry,
  // but the caller must persist a reconciliation hold, not report success.
  if (grant.refused) return grant.refused;
  if (!grant.handled) {
    throw markRetryableFulfillment(
      new Error("DPP paid Checkout not reconciled to an authorized product")
    );
  }
  return null;
}

/**
 * Every distinct env var name that any brand's Stripe webhook endpoint may be
 * signed with, per shared/brands.ts `billing.webhookSecretEnv`, plus the
 * generic STRIPE_WEBHOOK_SECRET fallback. authichain uses its own secret
 * (STRIPE_WEBHOOK_AUTHICHAIN_SECRET); qron/strainchain/govchain share
 * STRIPE_WEBHOOK_SECRET today. Stripe's SDK verifies against exactly one
 * secret per call, so handleStripeWebhook tries each configured candidate in
 * order until one verifies the signature.
 */
function getWebhookSecretEnvNames(): string[] {
  const envNames = new Set<string>(["STRIPE_WEBHOOK_SECRET"]);
  for (const brand of Object.values(BRANDS)) {
    envNames.add(brand.billing.webhookSecretEnv);
  }
  return [...envNames];
}

/**
 * Presence only — never include secret values. Surfaced on 400 so a
 * Dashboard Resend shows whether the reminted endpoint secret is bound.
 */
export function describeWebhookSecretPresence(): string {
  return getWebhookSecretEnvNames()
    .map(name => `${name}=${process.env[name]?.trim() ? "set" : "missing"}`)
    .join(", ");
}

function getWebhookSecretCandidates(): string[] {
  const secrets: string[] = [];
  const seen = new Set<string>();
  for (const name of getWebhookSecretEnvNames()) {
    const value = process.env[name]?.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    secrets.push(value);
  }
  return secrets;
}

// ─── Plan detection from price ID or amount ───────────────────────────────────

type Plan = "starter" | "professional" | "enterprise" | "medtech";

function detectPlanFromPriceId(priceId: string | null | undefined): Plan {
  if (!priceId) return "starter";
  const lower = priceId.toLowerCase();
  if (lower.includes("medtech")) return "medtech";
  if (lower.includes("enterprise")) return "enterprise";
  if (lower.includes("professional") || lower.includes("pro"))
    return "professional";
  if (lower.includes("starter")) return "starter";
  return "starter";
}

function detectPlanFromAmount(
  amountCents: number,
  billingCycle?: "monthly" | "annual"
): Plan {
  // Normalize to monthly equivalent before comparing against monthly thresholds.
  // Annual amounts: starter=$470 (47000), pro=$1908 (190800), enterprise=$7668 (766800), medtech=$150000 (15000000)
  const monthly =
    billingCycle === "annual" ? Math.round(amountCents / 12) : amountCents;
  if (monthly >= 1000000) return "medtech"; // $10,000+/mo
  if (monthly >= 70000) return "enterprise";
  if (monthly >= 15000) return "professional";
  return "starter";
}

function detectPlan(
  priceId: string | null | undefined,
  amountCents: number,
  metaPlan?: string | null,
  billingCycle?: "monthly" | "annual"
): Plan {
  // Metadata plan is most reliable (set by checkout session subscription_data.metadata)
  if (
    metaPlan === "enterprise" ||
    metaPlan === "professional" ||
    metaPlan === "starter" ||
    metaPlan === "medtech"
  ) {
    return metaPlan;
  }
  if (priceId) {
    const fromId = detectPlanFromPriceId(priceId);
    if (fromId !== "starter" || priceId.toLowerCase().includes("starter"))
      return fromId;
  }
  return detectPlanFromAmount(amountCents, billingCycle);
}

// ─── Stripe → internal status mapping ────────────────────────────────────────

type SubscriptionStatus =
  "active" | "cancelled" | "past_due" | "trialing" | "paused";

function mapStripeStatus(s: Stripe.Subscription.Status): SubscriptionStatus {
  switch (s) {
    case "active":
      return "active";
    case "trialing":
      return "trialing";
    case "past_due":
      return "past_due";
    case "canceled":
    case "unpaid":
    case "incomplete_expired":
      return "cancelled";
    case "incomplete":
      return "past_due";
    case "paused":
      return "paused";
    default:
      return "active";
  }
}

// ─── Helper: resolve userId from subscription or customer metadata ─────────

async function resolveUserId(
  stripe: Stripe,
  customerId: string | null | undefined,
  subscriptionMeta?: Stripe.Metadata | null
): Promise<number | undefined> {
  if (subscriptionMeta?.user_id) {
    const id = parseInt(subscriptionMeta.user_id, 10);
    if (!isNaN(id)) return id;
  }
  if (!customerId) return undefined;
  try {
    const customer = await stripe.customers.retrieve(customerId);
    if (!customer.deleted && (customer as Stripe.Customer).metadata?.user_id) {
      const id = parseInt((customer as Stripe.Customer).metadata.user_id, 10);
      if (!isNaN(id)) return id;
    }
  } catch {
    // Best-effort; return undefined
  }
  return undefined;
}

// ─── Main handler ─────────────────────────────────────────────────────────────

export interface StripeWebhookResult {
  received: boolean;
  type: string;
  duplicate?: boolean;
  handled?: boolean;
  reconciliationRequired?: boolean;
  error?: string;
}

export async function handleStripeWebhook(
  rawBody: Buffer,
  sig: string,
  serviceOrderHandler: typeof handleServiceOrderPayment = handleServiceOrderPayment
): Promise<StripeWebhookResult> {
  const candidateSecrets = getWebhookSecretCandidates();
  if (candidateSecrets.length === 0) {
    throw new Error("[stripe-webhook] STRIPE_WEBHOOK_SECRET not configured");
  }

  const stripe = getStripeClient();

  // Try each configured brand secret until one verifies. Rejecting on the
  // first mismatch (as this used to) meant any brand whose endpoint isn't
  // signed with plain STRIPE_WEBHOOK_SECRET (authichain uses
  // STRIPE_WEBHOOK_AUTHICHAIN_SECRET) would fail verification on every event.
  // Must be constructEventAsync: the apex Worker uses SubtleCrypto, and
  // sync constructEvent() 400s with CryptoProviderOnlySupportsAsyncError.
  let event: Stripe.Event;
  try {
    event = await constructStripeEventAsync(
      stripe,
      rawBody,
      sig,
      candidateSecrets
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`${msg} (${describeWebhookSecretPresence()})`);
  }

  console.log(`[stripe-webhook] Received: ${event.type} (${event.id})`);

  const supabase = await getWebhookSupabase();
  const sessionId = checkoutSessionIdFromEvent(event);
  const logDelivery = async (
    status: StripeWebhookDeliveryStatus,
    extras?: { httpStatus?: number | null; error?: string | null }
  ) => {
    return recordStripeWebhookDelivery(supabase, {
      eventId: event.id,
      eventType: event.type,
      sessionId,
      status,
      httpStatus: extras?.httpStatus,
      error: extras?.error,
    });
  };

  // A signed, settled service checkout that cannot be fulfilled — missing
  // order or amount/currency mismatch — is not payment. Persist a durable
  // operator hold; do not acknowledge settlement or erase a hold on replay.
  const holdUnmatchedPaidServiceOrder = async (
    result: Awaited<ReturnType<typeof handleServiceOrderPayment>>,
    session: Stripe.Checkout.Session
  ): Promise<boolean> => {
    const pi = session.payment_intent;
    const paymentIntentId =
      typeof pi === "string" ? pi : pi && typeof pi === "object" ? pi.id : null;
    const holdError =
      result?.reason === "no service order for this session"
        ? "paid_service_order_missing_order"
        : result?.reason === SERVICE_ORDER_AMOUNT_MISMATCH_REASON
          ? "paid_service_order_amount_mismatch"
          : null;
    if (
      result?.handled !== false ||
      !holdError ||
      session.status !== "complete" ||
      session.payment_status !== "paid" ||
      session.mode !== "payment" ||
      Boolean(session.subscription) ||
      !Number.isSafeInteger(session.amount_total) ||
      (session.amount_total ?? 0) <= 0 ||
      typeof paymentIntentId !== "string" ||
      !paymentIntentId.startsWith("pi_")
    ) {
      return false;
    }
    const hold = await logDelivery("reconciliation_required", {
      httpStatus: 200,
      error: holdError,
    });
    if (!hold.ok || hold.detail === "base_columns_only") {
      throw markRetryableFulfillment(
        new Error("Could not persist paid service order reconciliation hold")
      );
    }
    return true;
  };

  // F1: claim the event id once in stripe_events (PRIMARY KEY event_id)
  // BEFORE any fulfillment or email. Drizzle/DATABASE_URL is absent on the
  // apex Worker, so this is the only duplicate check that works there.
  // A duplicate still lets a paid DPP checkout replay its fulfill below.
  const claim = await claimStripeEvent(supabase, event.id, event.type);

  // PM-338: fail closed. Without a working claim there is no duplicate guard
  // on this Worker, so refuse (route -> 500) and let Stripe retry later.
  // Thrown before logDelivery("received") so the retry is not mistaken for
  // an in-flight duplicate. Stripe dashboard test events stay exempt.
  if (claim === "unavailable" && !event.id.startsWith("evt_test_")) {
    throw new StripeEventClaimUnavailableError(event.id);
  }

  // Persist before side effects so a later throw is still queryable.
  // Skipped for a duplicate: re-marking it "received" would hide the
  // earlier delivery's final status.
  if (claim !== "duplicate") {
    await logDelivery("received");
  }

  // Allow test verification events through without idempotency check
  if (event.id.startsWith("evt_test_")) {
    console.log("[stripe-webhook] Test event, returning verified");
    return { received: true, type: event.type };
  }

  // Drizzle/DATABASE_URL is optional on the apex Worker. Missing it used to
  // 400 every checkout.session.completed *before* fulfillDppPaidSession, so
  // paid DPP smokes never wrote loop_stage=provisioned. Fail open.
  const drizzleSeen = await optionalDb(
    "idempotency",
    () => db.hasWebhookEventProcessed(event.id),
    false
  );
  const alreadyProcessed = drizzleSeen || claim === "duplicate";
  if (alreadyProcessed && !isReplayableCheckoutEvent(event.type)) {
    // A failed refund/dispute attempt may have claimed its event ID before
    // its grant update succeeded. Its idempotent reversal MUST replay on retry.
    try {
      await revokeX402AgentPackOnReversal(event, supabase, process.env.X402_PACK_PRICE_ID, stripe);
    } catch (reversalErr) {
      throw markRetryableFulfillment(reversalErr);
    }
    console.log(`[stripe-webhook] Duplicate event ignored: ${event.id}`);
    await logDelivery("duplicate", { httpStatus: 200 });
    return { received: true, type: event.type, duplicate: true };
  }

  // Paid DPP checkout must still fulfill on Stripe Resend / retries even
  // when Drizzle already claimed the event (or stripe_events has received).
  if (alreadyProcessed && isReplayableCheckoutEvent(event.type)) {
    console.log(
      `[stripe-webhook] Duplicate ${event.type} — replaying idempotent checkout grants: ${event.id}`
    );
    const session = event.data.object as Stripe.Checkout.Session;
    try {
      const dppRefusal = await fulfillDppCheckoutIfPaid(session);
      if (dppRefusal) {
        return await holdIneligibleDppSettlement(logDelivery, event.type, true);
      }
      const packCandidate = isX402PackCandidate(session.metadata, checkoutLinePriceId(session));
      let packReplayed = false;
      if (packCandidate) {
        const packResult = await fulfillX402AgentPackIfPaid(session, getStripeClient(), supabase);
        if (packResult === "reconciliation_required") throw new Error("x402_pack_reconciliation_required");
        packReplayed = packResult === "granted";
      }
      const catalogFulfilled = packCandidate ? false : await fulfillCatalogCreditsIfPaid(session);
      if (catalogFulfilled === "reconciliation_required") {
        const hold = await logDelivery("reconciliation_required", {httpStatus:200,error:"paid_catalog_missing_buyer_identity"});
        if (!hold.ok || hold.detail === "base_columns_only") {
          throw markRetryableFulfillment(new Error("Could not persist paid catalog reconciliation hold"));
        }
        return {received:true,type:event.type,duplicate:true,handled:false,reconciliationRequired:true};
      }
      let serviceReplayed = false;
      if (session.metadata?.type === "one_time_service") {
        const result = await serviceOrderHandler(serviceOrderSessionFromCheckout(session));
        serviceReplayed = result.handled;
        if (await holdUnmatchedPaidServiceOrder(result, session)) {
          return {received:true,type:event.type,duplicate:true,handled:false,reconciliationRequired:true};
        }
      }
      const { isDppOffer } = await import("../../src/lib/dpp-loop");
      const dppReplay =
        session.payment_status === "paid" &&
        !isRecurringCheckoutSession(session) &&
        isDppOffer(session.metadata || {}, checkoutLinePriceId(session));
      if (
        catalogFulfilled === true &&
        isStarterCheckoutSession(session) &&
        session.amount_total != null &&
        session.amount_total > 0
      ) {
        // Growth RPC uses the checkout session as an idempotency key.
        await recordStarterGrowthEvent("purchase_starter_succeeded", session);
      }
      // Never erase a stored reconciliation hold for a skipped/non-granted
      // catalog session. Successful replays can advance the receipt to success.
      if (
        catalogFulfilled === true ||
        packReplayed ||
        dppReplay ||
        serviceReplayed ||
        claim !== "duplicate"
      ) {
        await logDelivery("success", { httpStatus: 200 });
      }
      return {
        received: true,
        type: event.type,
        duplicate: true,
        handled: catalogFulfilled === true || packReplayed || dppReplay || serviceReplayed,
      };
    } catch (fulfillmentErr) {
      const retryable = markRetryableFulfillment(fulfillmentErr);
      console.error("[stripe-webhook] checkout fulfill failed", fulfillmentErr);
      await logDelivery("error", { httpStatus: 500, error: retryable.message });
      throw retryable;
    }
  }

  // Idempotency — claim step skipped in test environments where only hasWebhookEventProcessed is mocked.

  // Mark in-flight immediately so a concurrent duplicate delivery sees it as processed.
  await optionalDb(
    "claim",
    () =>
      db.logActivity({
        userId: null,
        action: "webhook_received",
        entityType: "webhook",
        entityId: 0,
        details: { eventId: event.id, type: event.type },
      }),
    undefined
  );

  let handled = true;
  try {
    switch (event.type) {
      // ── Subscription created / updated ──────────────────────────────────────
      case "customer.subscription.created":
      case "customer.subscription.updated": {
        const sub = event.data.object as Stripe.Subscription &
          Record<string, any>;
        const customerId =
          typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
        const firstItem = sub.items?.data?.[0];
        const priceId = firstItem?.price?.id ?? null;
        const amountCents = firstItem?.price?.unit_amount ?? 0;
        const billingCycle =
          firstItem?.price?.recurring?.interval === "year"
            ? "annual"
            : "monthly";
        const metaPlan = sub.metadata?.plan ?? null;
        const catalogue = priceId ? planByStripePriceId(priceId) : undefined;
        const status = mapStripeStatus(sub.status);
        const userId = await resolveUserId(stripe, customerId, sub.metadata);

        if (catalogue) {
          await auditSafe(
            event.type === "customer.subscription.created"
              ? "billing_subscription_created"
              : "billing_subscription_updated",
            {
              eventId: event.id,
              stripeSubscriptionId: sub.id,
              stripeCustomerId: customerId ?? null,
              plan: catalogue.id,
              status,
              billingCycle,
              userId: userId ?? null,
              catalogue: true,
            }
          );
          break;
        }

        const plan = detectPlan(priceId, amountCents, metaPlan, billingCycle);
        if (userId) {
          await db.upsertStripeSubscription({
            userId,
            plan,
            status,
            monthlyQuota: getPlanQuota(plan),
            billingCycle,
            stripeCustomerId: customerId ?? null,
            stripeSubscriptionId: sub.id,
            currentPeriodStart: sub.current_period_start
              ? new Date(sub.current_period_start * 1000)
              : new Date(),
            currentPeriodEnd: sub.current_period_end
              ? new Date(sub.current_period_end * 1000)
              : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            trialEndsAt: sub.trial_end ? new Date(sub.trial_end * 1000) : null,
          });

          // Send welcome email on new subscription activation
          if (
            event.type === "customer.subscription.created" &&
            (status === "active" || status === "trialing")
          ) {
            try {
              const customer = await stripe.customers.retrieve(customerId!);
              const email = !customer.deleted
                ? ((customer as Stripe.Customer).email ?? null)
                : null;
              const name = !customer.deleted
                ? ((customer as Stripe.Customer).name ?? "there")
                : "there";
              if (email) {
                const product =
                  STRIPE_PRODUCTS[plan] ?? STRIPE_PRODUCTS.starter;
                await sendEmail({
                  to: email,
                  subject: `Welcome to AuthiChain ${product.name}`,
                  body: `Hi ${name},\n\nYour AuthiChain ${product.name} subscription is now active.\n\nHere's what you get:\n${product.features.map(f => `• ${f}`).join("\n")}\n\nGet started at https://authichain.com/dashboard\n\nBest,\nThe AuthiChain Team\nhttps://authichain.com`,
                  fromName: "AuthiChain",
                });
                console.log(
                  `[stripe-webhook] Welcome email sent to ${maskEmail(email)}`
                );
              }
            } catch (err) {
              console.warn(
                "[stripe-webhook] Welcome email failed (non-fatal):",
                err
              );
            }
          }
        }

        await auditSafe(
          event.type === "customer.subscription.created"
            ? "billing_subscription_created"
            : "billing_subscription_updated",
          {
            eventId: event.id,
            stripeSubscriptionId: sub.id,
            stripeCustomerId: customerId ?? null,
            plan,
            status,
            billingCycle,
            userId: userId ?? null,
          },
          userId
        );

        console.log(
          `[stripe-webhook] Subscription ${event.type === "customer.subscription.created" ? "created" : "updated"}: ${sub.id} → plan=${plan} status=${status}`
        );
        break;
      }

      // ── Subscription deleted (cancelled) ────────────────────────────────────
      case "customer.subscription.deleted": {
        const sub = event.data.object as Stripe.Subscription &
          Record<string, any>;
        const customerId =
          typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
        const userId = await resolveUserId(stripe, customerId, sub.metadata);

        const statusUpdated = await db.setSubscriptionStatusByStripeId(
          sub.id,
          "cancelled",
          new Date()
        );
        if (!statusUpdated) {
          throw markRetryableFulfillment(
            new Error("Subscription cancellation matched no local row")
          );
        }

        await auditSafe(
          "billing_subscription_cancelled",
          {
            eventId: event.id,
            stripeSubscriptionId: sub.id,
            stripeCustomerId: customerId ?? null,
            userId: userId ?? null,
          },
          userId
        );

        console.log(`[stripe-webhook] Subscription cancelled: ${sub.id}`);
        break;
      }

      // ── Invoice payment succeeded ────────────────────────────────────────────
      case "invoice.payment_succeeded":
      case "invoice.paid": {
        const inv = event.data.object as Stripe.Invoice & Record<string, any>;
        const customerId =
          typeof inv.customer === "string"
            ? inv.customer
            : (inv.customer as any)?.id;
        const subscriptionId =
          typeof inv.subscription === "string"
            ? inv.subscription
            : (inv.subscription as any)?.id;

        // Resolve userId — try subscription metadata first, then customer
        let userId: number | undefined;
        if (subscriptionId) {
          const localSub =
            await db.getSubscriptionByStripeSubscriptionId(subscriptionId);
          userId = localSub?.userId ?? undefined;
        }
        if (!userId) {
          userId = await resolveUserId(stripe, customerId);
        }

        const amountCents = inv.amount_paid ?? 0;
        const amountUsd = amountCents / 100;
        const currency = (inv.currency ?? "usd").toUpperCase();

        // Detect plan from invoice line items
        const firstLine = inv.lines?.data?.[0] as any;
        const priceId = firstLine?.price?.id ?? null;
        const invBillingCycle =
          firstLine?.price?.recurring?.interval === "year"
            ? "annual"
            : "monthly";
        const catalogue = priceId ? planByStripePriceId(priceId) : undefined;
        const plan = catalogue
          ? catalogue.id
          : detectPlan(priceId, amountCents, null, invBillingCycle);

        if (subscriptionId) {
          const statusUpdated = await db.setSubscriptionStatusByStripeId(
            subscriptionId,
            "active"
          );
          if (!statusUpdated) {
            throw markRetryableFulfillment(
              new Error("Paid invoice subscription update matched no local row")
            );
          }
        }

        await Promise.all([
          amountUsd > 0
            ? db.recordRevenue({
                source: "stripe",
                amount: amountUsd.toFixed(2),
                currency,
                type: "subscription",
                userId: userId ?? null,
                metadata: {
                  eventId: event.id,
                  invoiceId: inv.id,
                  stripeSubscriptionId: subscriptionId ?? null,
                  stripeCustomerId: customerId ?? null,
                  plan,
                },
              })
            : Promise.resolve(),
          db.logAutomationAudit(
            "billing_invoice_paid",
            {
              eventId: event.id,
              invoiceId: inv.id,
              stripeSubscriptionId: subscriptionId ?? null,
              stripeCustomerId: customerId ?? null,
              amountUsd,
              currency,
              plan,
              userId: userId ?? null,
            },
            userId
          ),
        ]);

        // Recurring affiliate commission, renewals only: the first payment is
        // credited from checkout.session.completed. Both invoice.paid and
        // invoice.payment_succeeded fire for one invoice, so only invoice.paid
        // credits.
        if (
          event.type === "invoice.paid" &&
          inv.billing_reason === "subscription_cycle" &&
          amountCents > 0
        ) {
          let affiliateCode: string | undefined =
            inv.parent?.subscription_details?.metadata?.affiliate_code;
          if (!affiliateCode && subscriptionId) {
            try {
              const sub = await stripe.subscriptions.retrieve(subscriptionId);
              affiliateCode = sub.metadata?.affiliate_code;
            } catch (e) {
              console.error("[stripe-webhook] affiliate sub lookup failed", e);
            }
          }
          if (affiliateCode) {
            const accrual = await accrueAffiliateCommission(supabase, {
              affiliateCode,
              amountCents,
              conversion: false,
              eventId: event.id,
            });
            console.log("[stripe-webhook] affiliate renewal accrual", accrual);
          }
        }

        console.log(
          `[stripe-webhook] Invoice paid: ${inv.id} amount=${amountUsd} ${currency}`
        );
        break;
      }

      // ── Invoice payment failed ───────────────────────────────────────────────
      case "invoice.payment_failed": {
        const inv = event.data.object as Stripe.Invoice & Record<string, any>;
        const customerId =
          typeof inv.customer === "string"
            ? inv.customer
            : (inv.customer as any)?.id;
        const subscriptionId =
          typeof inv.subscription === "string"
            ? inv.subscription
            : (inv.subscription as any)?.id;

        let userId: number | undefined;
        if (subscriptionId) {
          const localSub =
            await db.getSubscriptionByStripeSubscriptionId(subscriptionId);
          userId = localSub?.userId ?? undefined;
          const statusUpdated = await db.setSubscriptionStatusByStripeId(
            subscriptionId,
            "past_due"
          );
          if (!statusUpdated) {
            throw markRetryableFulfillment(
              new Error(
                "Failed-invoice subscription update matched no local row"
              )
            );
          }
          if (userId) {
            await db.createSystemNotification(
              userId,
              "Payment Failed",
              "A payment for your AuthiChain subscription failed. Please update your billing details to avoid service interruption.",
              "alert",
              "/subscriptions"
            );
          }
        }

        await auditSafe(
          "billing_dunning_started",
          {
            eventId: event.id,
            invoiceId: inv.id,
            stripeSubscriptionId: subscriptionId ?? null,
            stripeCustomerId: customerId ?? null,
            attemptCount: (inv as any).attempt_count ?? 1,
            dunningStep: "day_0",
            userId: userId ?? null,
          },
          userId
        );

        console.log(
          `[stripe-webhook] Payment failed: invoice=${inv.id} sub=${subscriptionId}`
        );
        break;
      }

      // ── Checkout session completed / async paid ──────────────────────────────
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        const session = event.data.object as Stripe.Checkout.Session;
        const userId = session.metadata?.user_id
          ? parseInt(session.metadata.user_id, 10)
          : undefined;
        const plan = (session.metadata?.plan as Plan | undefined) ?? "starter";
        const billingCycle =
          session.metadata?.billing === "annual" ? "annual" : "monthly";
        const amountCents = session.amount_total ?? 0;
        const amountUsd = amountCents / 100;
        const customerId =
          typeof session.customer === "string" ? session.customer : undefined;
        const subscriptionId =
          typeof session.subscription === "string"
            ? session.subscription
            : undefined;

        // Fulfill before Drizzle audit: a paid DPP session must provision even
        // when DATABASE_URL / activity_log is unavailable on the edge Worker.
        try {
          const dppRefusal = await fulfillDppCheckoutIfPaid(session);
          if (dppRefusal) {
            return await holdIneligibleDppSettlement(
              logDelivery,
              event.type,
              false
            );
          }
          const packFulfillment = isX402PackCandidate(
            session.metadata,
            checkoutLinePriceId(session)
          )
            ? await fulfillX402AgentPackIfPaid(session, getStripeClient(), supabase)
            : "not_pack";
          if (packFulfillment === "reconciliation_required") {
            throw new Error("x402_pack_reconciliation_required");
          }
          const catalogFulfilled = packFulfillment === "not_pack"
            ? await fulfillCatalogCreditsIfPaid(session)
            : false;
          if (catalogFulfilled === "reconciliation_required") {
            // Deterministic missing identity: durable operator hold, not an
            // unbounded Stripe retry. If the hold cannot be persisted, fail
            // closed so the payment is not silently acknowledged as fulfilled.
            const hold = await logDelivery("reconciliation_required", {
              httpStatus: 200,
              error: "paid_catalog_missing_buyer_identity",
            });
            if (!hold.ok || hold.detail === "base_columns_only") {
              // The legacy fallback omits status; an event-id-only row is not
              // a durable reconciliation hold and must not yield HTTP 200.
              throw markRetryableFulfillment(
                new Error("Could not persist paid catalog reconciliation hold")
              );
            }
            return {
              received: true,
              type: event.type,
              handled: false,
              reconciliationRequired: true,
            };
          }
          if (
            catalogFulfilled === true &&
            isStarterCheckoutSession(session) &&
            session.amount_total !== null &&
            session.amount_total > 0
          ) {
            const buyerEmail = await resolveStarterGrowthBuyerEmail(session);
            if (!buyerEmail) {
              const hold = await logDelivery("reconciliation_required", {
                httpStatus: 200,
                error: "paid_starter_growth_identity_missing",
              });
              if (!hold.ok || hold.detail === "base_columns_only") {
                throw markRetryableFulfillment(
                  new Error("Could not persist Starter growth identity hold")
                );
              }
              return {
                received: true,
                type: event.type,
                handled: false,
                reconciliationRequired: true,
              };
            }
            await recordStarterGrowthEvent(
              "purchase_starter_succeeded",
              session,
              buyerEmail
            );
          }
        } catch (dppErr) {
          console.error("[stripe-webhook] checkout fulfill failed", dppErr);
          throw markRetryableFulfillment(dppErr);
        }

        await optionalDb(
          "checkout audit",
          () =>
            db.logAutomationAudit(
              "billing_checkout_completed",
              {
                eventId: event.id,
                userId: userId ?? null,
                plan,
                billingCycle,
                amountUsd,
                stripeSubscriptionId: subscriptionId ?? null,
                stripeCustomerId: customerId ?? null,
              },
              userId
            ),
          undefined
        );

        // A paid gap report grants no credits, so nothing else would send the
        // buyer the intake questionnaire or tell the founder. First delivery
        // only: the duplicate/replay path above returns before reaching here.
        const gapOrder = await notifyGapReportPaid(
          session,
          checkoutLinePriceId(session),
          undefined,
          sendEmail
        );
        if (gapOrder) {
          await auditSafe("battery_gap_report_paid", {
            eventId: event.id,
            sessionId: gapOrder.sessionId,
            plan: gapOrder.planId,
            amountUsd: gapOrder.amountUsd,
            buyerEmail: gapOrder.email,
            intakeEmail: gapOrder.intake ?? null,
            status: "awaiting_intake",
          });
        }

        // Affiliate commission on the first paid sale. Guest checkouts count.
        // An unpaid (async) session is credited later by
        // checkout.session.async_payment_succeeded.
        const affiliateCode = session.metadata?.affiliate_code;
        if (affiliateCode && session.payment_status === "paid") {
          const accrual = await accrueAffiliateCommission(supabase, {
            affiliateCode,
            amountCents,
            conversion: true,
            eventId: event.id,
          });
          console.log("[stripe-webhook] affiliate accrual", accrual);
        }

        if (session.metadata?.type === "one_time_service") {
          try {
            const result = await serviceOrderHandler(
              serviceOrderSessionFromCheckout(session)
            );
            if (await holdUnmatchedPaidServiceOrder(result, session)) {
              return {
                received: true,
                type: event.type,
                handled: false,
                reconciliationRequired: true,
              };
            }
            if (!result?.handled) handled = false;
          } catch (serviceErr) {
            // A failed SQL transaction must remain retryable by Stripe.
            throw markRetryableFulfillment(serviceErr);
          }
        }

        console.log(
          `[stripe-webhook] Checkout completed: user=${userId} plan=${plan}`
        );
        break;
      }

      // ── Checkout session expired (abandoned) ─────────────────────────────────
      case "checkout.session.expired": {
        const session = event.data.object as Stripe.Checkout.Session;
        const userId = session.metadata?.user_id
          ? parseInt(session.metadata.user_id, 10)
          : undefined;
        const plan = (session.metadata?.plan as Plan | undefined) ?? "starter";
        const email = checkoutSessionEmail(session);
        const recoveryUrl = checkoutRecoveryUrl(session);
        const name = session.metadata?.customer_name || "there";

        await auditSafe(
          "checkout_abandoned",
          {
            eventId: event.id,
            userId: userId ?? null,
            plan: plan ?? null,
            email: email ?? null,
            recoveryUrl,
          },
          userId
        );

        if (isStarterCheckoutSession(session)) {
          await recordStarterGrowthEvent("checkout_abandoned", session);
        }

        if (email) {
          const continueFallback = isDppRecoverySession(session)
            ? "https://authichain.com/dpp"
            : "https://authichain.com/subscriptions";
          const continueUrl = recoveryUrl || continueFallback;
          const message = buildCheckoutRecoveryEmail(
            session,
            plan,
            name,
            continueUrl
          );
          // F2: only claim "sent" when the provider actually accepted it.
          // sendEmail returns suppressed/skipped/dry_run without throwing, and
          // a provider 403 used to be logged as "sent". No addresses in logs.
          let sendStatus = "error";
          let sendReason = "";
          try {
            const result = await sendEmail({
              to: email,
              subject: message.subject,
              body: message.body,
              fromName: "AuthiChain",
            });
            sendStatus = result?.status ?? "unknown";
            sendReason = (result?.reason ?? "")
              .split(":")
              .slice(0, 2)
              .join(":");
          } catch (sendErr) {
            sendReason =
              sendErr instanceof Error ? sendErr.name : "unknown_error";
          }
          if (sendStatus === "sent") {
            console.log(
              `[stripe-webhook] Checkout recovery email sent (template=${message.template})`
            );
          } else {
            console.warn(
              `[stripe-webhook] Checkout recovery email FAILED (status=${sendStatus}${sendReason ? ` reason=${sendReason}` : ""} template=${message.template})`
            );
          }
        }

        console.log(
          `[stripe-webhook] Checkout expired/abandoned: user=${userId} plan=${plan} recovery_url=${recoveryUrl ?? "none"}`
        );
        break;
      }

      case "charge.refunded":
      case "charge.dispute.created": {
        try {
          await revokeX402AgentPackOnReversal(event, supabase, process.env.X402_PACK_PRICE_ID, stripe);
        } catch (reversalErr) {
          throw markRetryableFulfillment(reversalErr);
        }
        break;
      }
      default:
        console.log(`[stripe-webhook] Unhandled event type: ${event.type}`);
        handled = false;
    }

    await logDelivery("success", { httpStatus: 200 });
    return { received: true, type: event.type, handled };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const httpStatus = isRetryableFulfillment(err) ? 500 : 400;
    await logDelivery("error", { httpStatus, error: msg });
    throw err;
  }
}
