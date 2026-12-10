/**
 * Checkout entitlement adapter. Buyer-visible offer IDs and prices are defined
 * only in src/lib/plans.ts; this file carries Stripe product/price metadata required
 * by webhook, granting and public checkout paths. Legacy Stripe products are not
 * added here merely because they remain active in Stripe.
 *
 * Live Stripe acct_1SXIyEGqTruSqV8T. Price IDs must match src/lib/plans.ts.
 *
 * 2026-10-19: added qron_launch_annual to LIVE_PRICE_MAP.
 */
import {
  PLAN_CREDITS,
  PUBLIC_PLAN_IDS,
  planByAmountCents,
  planById,
  planByStripePriceId,
  type PlanId,
} from "../plans";

export const FIRST_STRANGER_SKU: PlanId = "starter";

/**
 * Exact founder inboxes, plus "@domain" entries that cover every alias on an
 * owned domain (same contract as scripts/autonomy/revenue-watch.mjs isFounder
 * and .github/autonomy.json founder_emails).
 */
export const FOUNDER_EMAILS = [
  "undone.k@gmail.com",
  "authichain@gmail.com",
  "@authichain.com",
] as const;

export type PublicPlanId = (typeof PUBLIC_PLAN_IDS)[number];

type LivePriceRow = {
  priceId: string;
  productId: string;
  mode: "payment" | "subscription";
  grant: number;
  stripeLink?: string;
};

/**
 * Price-id-only rows that carry a tier but are not a PlanId. Matched by
 * price id BEFORE the $29.00 Starter amount fallback, so they never
 * resolve to Starter.
 */
type LiveTierRow = {
  priceId: string;
  productId: string;
  tier: "pro";
  catalogLimit: number;
  grant: 0;
};

export const LIVE_PRICE_MAP: Record<
  Exclude<PublicPlanId, "free">,
  LivePriceRow
> & {
  storepilot_pro: LiveTierRow;
} = {
  /** StorePilot Pro (prod_VIMWy4q5ImqEkm): tier=pro, catalog_limit=200. Never Starter. */
  storepilot_pro: {
    priceId: "price_1UYrxSGqTruSqV8TKZDxvSiL",
    productId: "prod_VIMWy4q5ImqEkm",
    tier: "pro",
    catalogLimit: 200,
    grant: 0,
  },
  qron_launch: {
    priceId: "price_1UJjzPGqTruSqV8TmhFSc8vh",
    productId: "prod_UVdvzB03BvV4CU",
    mode: "subscription",
    grant: 100,
  },
  qron_launch_annual: {
    priceId: "price_1USNoSGqTruSqV8ThTIW7Ej8",
    productId: "prod_UVdvzB03BvV4CU",
    mode: "subscription",
    grant: 1200,
  },
  starter: {
    priceId: "price_1UIoEVGqTruSqV8T61lp48wB",
    productId: "prod_VJR6xofjGFoP1j",
    mode: "payment",
    grant: 100,
    stripeLink: "https://buy.stripe.com/eVq3cv2N3bVA8umazy1ND3E",
  },
  creator: {
    priceId: "price_1UIoEYGqTruSqV8TCXTNipvh",
    productId: "prod_VJR6imfy3FRa7z",
    mode: "payment",
    grant: 500,
    stripeLink: "https://buy.stripe.com/aFa8wP0EV2l08um8rq1ND3F",
  },
  dpp_readiness: {
    priceId: "price_1Ul7M5GqTruSqV8TSVIH089s",
    productId: "prod_UwfYVM0TYpdg4J",
    mode: "payment",
    grant: 50,
  },
  battery_intake_report: {
    priceId: "price_1Ul7MvGqTruSqV8TVraeuii2",
    productId: "prod_Vmgj4E6GYGkGTG",
    mode: "payment",
    grant: 0,
    stripeLink: "https://buy.stripe.com/cNi3cv3R73p43a2dLK1NE0g",
  },
  battery_gap_report: {
    priceId: "price_1UREvgGqTruSqV8TMMYXVF69",
    productId: "prod_VS9E9RxtedbaWt",
    mode: "payment",
    grant: 0,
    stripeLink: "https://buy.stripe.com/3cIeVddrH9NsaCubDC1NE0h",
  },
  mcp_sandbox: {
    priceId: "price_1UWyJRGqTruSqV8TPC2Md6Dg",
    productId: "prod_VY4SiXyuPWfEPm",
    mode: "payment",
    grant: 0,
    stripeLink: "https://buy.stripe.com/28E6oHfzP7Fk25YePO1NE0i",
  },
  mcp_standard: {
    priceId: "price_1Ul7M8GqTruSqV8TnbYfUacQ",
    productId: "prod_VY4SiXyuPWfEPm",
    mode: "payment",
    grant: 0,
    stripeLink: "https://buy.stripe.com/3cIeVd2N31gWh0S5fe1NE0j",
  },
  strainchain_passport: {
    priceId: "price_1UHjCZGqTruSqV8T35M6AmoJ",
    productId: "prod_VIJqbTJOoGT1I3",
    mode: "payment",
    grant: 0,
    stripeLink: "https://buy.stripe.com/cNi9ATdrH4t811U4ba1ND3y",
  },
  strainchain_farm: {
    priceId: "price_1ULPgrGqTruSqV8TyD6x6D0X",
    productId: "prod_VM7wfFZ4DCE3yf",
    mode: "subscription",
    grant: 0,
    stripeLink: "https://buy.stripe.com/dRmeVd1IZ0cS8umcHG1ND3X",
  },
  strainchain_farm: {
    priceId: "price_1ULPgrGqTruSqV8TyD6x6D0X",
    productId: "prod_VM7wfFZ4DCE3yf",
    mode: "subscription",
    grant: 0,
    stripeLink: "https://buy.stripe.com/dRmeVd1IZ0cS8umcHG1ND3X",
  },
  musa_claim_file: {
    priceId: "price_1UL0vVGqTruSqV8T5WYjrq6i",
    productId: "prod_VLiM8xIrFVFa1M",
    mode: "payment",
    grant: 0,
    stripeLink: "https://buy.stripe.com/9B68wPgDTcZE8umgXW1ND3H",
  },
  musa_audit_bundle: {
    priceId: "price_1UL15AGqTruSqV8TQHP3yNiR",
    productId: "prod_VLiWxjx4pEDfmP",
    mode: "payment",
    grant: 0,
    stripeLink: "https://buy.stripe.com/fZucN52N35xcaCufTS1ND3I",
  },
};

/** Exist in Stripe. Never put on /pricing, /onboard, or LOOP-03 copy. */
export const UNLISTED_SMOKE = {
  first_dollar_human: "price_1UIRF6GqTruSqV8TRjDYCkpi",
  first_dollar_agent: "price_1UIRF7GqTruSqV8THhlI3zxp",
  seal_monthly: "price_1UJbwzGqTruSqV8TJlaINJyW",
} as const;

const PUBLIC_SET = new Set<string>(PUBLIC_PLAN_IDS);
const UNLISTED_PRICE_SET = new Set<string>(Object.values(UNLISTED_SMOKE));

export function isFounderEmail(
  email?: string | null,
  founderEmails: readonly string[] = FOUNDER_EMAILS
): boolean {
  const e = (email || "").toLowerCase().trim();
  if (!e) return false;
  if (founderEmails.some(item => item.trim().toLowerCase() === e)) return true;
  const at = e.lastIndexOf("@");
  if (at < 0) return false;
  const domainEntry = e.slice(at);
  return founderEmails.some(item => item.trim().toLowerCase() === domainEntry);
}

export function isPublicPlanId(id: string): id is PublicPlanId {
  return PUBLIC_SET.has(id);
}

export function publicPlanOrNull(id: string): PlanId | null {
  return isPublicPlanId(id) ? id : null;
}

/** Tier for a price-id-only LIVE_PRICE_MAP row (StorePilot Pro), else null. */
export function liveTierForPriceId(
  priceId: string | null | undefined
): "pro" | null {
  if (!priceId) return null;
  return priceId === LIVE_PRICE_MAP.storepilot_pro.priceId
    ? LIVE_PRICE_MAP.storepilot_pro.tier
    : null;
}

/**
 * Entitlement for a tier-only price, keyed to the normalized checkout email
 * (same key as other plan grants). Null without a known price or an email.
 */
export function liveTierGrantForPriceId(
  priceId: string | null | undefined,
  email: string | null | undefined
): { email: string; tier: "pro"; catalog_limit: number } | null {
  const tier = liveTierForPriceId(priceId);
  const key = email?.toLowerCase().trim() || "";
  if (!tier || !key) return null;
  return {
    email: key,
    tier,
    catalog_limit: LIVE_PRICE_MAP.storepilot_pro.catalogLimit,
  };
}

export function isUnlistedSmokePrice(
  priceId: string | null | undefined
): boolean {
  return Boolean(priceId && UNLISTED_PRICE_SET.has(priceId));
}

/**
 * Grant table for both webhook rails. Farm is live Stripe but not public;
 * still grant so a paid Farm session is not lost. Unlisted smoke = ignore.
 */
export function grantForPriceId(
  priceId: string | null | undefined
): { planId: PlanId; grant: number } | null {
  if (!priceId || isUnlistedSmokePrice(priceId)) return null;
  const plan = planByStripePriceId(priceId);
  if (!plan) return null;
  if (!isPublicPlanId(plan.id) && plan.id !== "strainchain_farm") return null;
  return { planId: plan.id, grant: PLAN_CREDITS[plan.id] };
}

/** Starter is $29.00 USD; the only amount the fallback may grant. */
export const STARTER_FALLBACK_AMOUNT_CENTS = 2900;

export type AmountFallbackSession = {
  payment_status?: string | null;
  currency?: string | null;
  amount_total?: number | null;
  amount_subtotal?: number | null;
  total_details?: { amount_discount?: number | null } | null;
};

/**
 * Why the amount-only Starter fallback is refused for this session, or an
 * empty list when it is allowed. Requires a paid, live, USD, undiscounted
 * $29.00 session. Reasons carry no customer data or secrets.
 */
export function starterAmountFallbackRefusals(
  session: AmountFallbackSession,
  livemode: boolean | null | undefined
): string[] {
  const reasons: string[] = [];
  if (session.payment_status !== "paid") reasons.push("not_paid");
  if (livemode !== true) reasons.push("not_livemode");
  if ((session.currency || "").toLowerCase() !== "usd") reasons.push("not_usd");
  if (session.amount_total !== STARTER_FALLBACK_AMOUNT_CENTS)
    reasons.push("amount_not_2900");
  if (
    session.amount_subtotal != null &&
    session.amount_subtotal !== STARTER_FALLBACK_AMOUNT_CENTS
  )
    reasons.push("subtotal_not_2900");
  if ((session.total_details?.amount_discount ?? 0) !== 0)
    reasons.push("discounted");
  return reasons;
}

/**
 * Payment Links omit metadata.plan. Prefer an explicit public plan, then a
 * known price id. The amount fallback (Starter only) runs only when the caller
 * passes allowAmountFallback after starterAmountFallbackRefusals() is empty.
 * Unlisted smoke prices never resolve.
 */
export function resolveCheckoutPlanId(input: {
  plan?: string | null;
  priceId?: string | null;
  amountTotal?: number | null;
  allowAmountFallback?: boolean;
}): PlanId | null {
  if (input.plan && isPublicPlanId(input.plan)) return input.plan;
  if (input.plan === "strainchain_farm") return "strainchain_farm";
  const granted = grantForPriceId(input.priceId);
  if (granted) return granted.planId;
  // Known tier-only price (StorePilot Pro, tier=pro): matched before the
  // $29.00 Starter fallback so it can never resolve to Starter.
  if (liveTierForPriceId(input.priceId)) return null;
  if (!input.allowAmountFallback) return null;
  if (input.amountTotal !== STARTER_FALLBACK_AMOUNT_CENTS) return null;
  const byAmount = planByAmountCents(input.amountTotal);
  if (byAmount && byAmount.id === "starter" && isPublicPlanId(byAmount.id))
    return byAmount.id;
  return null;
}

export function liveBypassLink(id: PlanId): string | undefined {
  const row = LIVE_PRICE_MAP[id as keyof typeof LIVE_PRICE_MAP];
  const link = row && "stripeLink" in row ? row.stripeLink : undefined;
  return link ?? planById(id)?.stripe_payment_link;
}

export function publicCheckoutHref(id: PublicPlanId): string {
  if (id === "free") return "https://qron.space/generate";
  return `https://authichain.com/checkout/${id}`;
}
