// Canonical human-facing commercial catalog: one record per buyer offer.
// Stripe IDs below are live. Legacy/duplicate Stripe objects are tracked separately
// in docs/sales/2026-12-10-CANONICAL-PRICING-MAP.md; never archive by age alone.
// generations: 0 = no grant. 999999 = unlimited sentinel (see business-tier.ts).

export type PlanId =
  | "free"
  | "starter"
  | "creator"
  | "qron_launch"
  | "qron_launch_annual"
  | "studio"
  | "business"
  | "theater_1"
  | "theater_3"
  | "dpp_readiness"
  | "strainchain_passport"
  | "strainchain_farm"
  | "musa_claim_file"
  | "musa_audit_bundle"
  | "enterprise_compliance"
  | "battery_gap_report"
  | "battery_gap_report_extra"
  | "gov_provenance_pilot"
  | "battery_intake_report"
  | "mcp_sandbox"
  | "mcp_standard"
  | "contract_setup";

export interface Plan {
  id: PlanId;
  name: string;
  price: number;
  price_suffix?: string;
  description: string;
  generations: number;
  stripe_price_id: string | null;
  stripe_product_id?: string;
  stripe_payment_link?: string;
  stripe_mode: "payment" | "subscription" | null;
  tier: "free" | "pro" | "enterprise";
  features: string[];
  cta: string;
  highlighted?: boolean;
  brand?: "qron" | "strainchain" | "musa" | "authichain";
  listed?: boolean;
  /** Stripe Checkout adjustable quantity range (line_items[0][adjustable_quantity]). */
  adjustable_quantity?: { minimum: number; maximum: number };
  /** Where the gated checkout returns the buyer (path on GATED_CHECKOUT_ORIGIN). */
  return_path?: string;
}

export const PLANS: Plan[] = [
  {
    id: "free",
    name: "Free",
    price: 0,
    description:
      "5 free sample generations on /generate. No account, no card. Limit 5 per visitor every 30 days, while the daily sample limit lasts. Lookup verify only.",
    generations: 5,
    stripe_price_id: null,
    stripe_mode: null,
    tier: "free",
    features: [
      "5 free sample generations",
      "Limit 5 per visitor every 30 days, while the daily sample limit lasts",
      "No account, no card",
      "Lookup verify only (no GPT-4V)",
      "Then Starter: $29 once, no subscription",
    ],
    cta: "Start free, no card",
  },
  {
    id: "starter",
    name: "Starter Pack",
    price: 29,
    description: "100 AI QR generations for $29, paid once. No subscription.",
    generations: 100,
    stripe_price_id: "price_1UIoEVGqTruSqV8T61lp48wB",
    stripe_payment_link: "https://buy.stripe.com/eVq3cv2N3bVA8umazy1ND3E",
    stripe_mode: "payment",
    tier: "pro",
    features: [
      "100 generations for $29, paid once",
      "No subscription, no renewal",
      "Starter and Creator include one-time pack credits.",
    ],
    cta: "Get 100 generations for $29",
    listed: true,
  },
  {
    id: "qron_launch",
    name: "QRON Launch",
    price: 19,
    price_suffix: "/mo",
    description: "100 AI QR generations each month. Cancel any time.",
    generations: 100,
    stripe_price_id: "price_1UJjzPGqTruSqV8TmhFSc8vh",
    stripe_mode: "subscription",
    tier: "pro",
    brand: "qron",
    listed: false,
    features: [
      "100 generations / month",
      "Designed for AuthiChain signed verification (in development)",
      "Cancel any time",
    ],
    cta: "See pricing",
  },
  {
    id: "qron_launch_annual",
    name: "QRON Launch Annual",
    price: 190,
    price_suffix: "/yr",
    description:
      "1,200 AI QR generations (100/mo equivalent). Two months free vs monthly. Cancel any time.",
    generations: 1200,
    stripe_price_id: "price_1USNoSGqTruSqV8ThTIW7Ej8",
    stripe_mode: "subscription",
    tier: "pro",
    brand: "qron",
    listed: false,
    features: [
      "1,200 generations per year",
      "Two months free vs $19/mo",
      "Designed for AuthiChain signed verification (in development)",
      "Cancel any time",
    ],
    cta: "See pricing",
  },
  {
    id: "creator",
    name: "Creator Pack",
    price: 99,
    description: "500 AI QR generations — best value",
    generations: 500,
    stripe_price_id: "price_1UIoEYGqTruSqV8TCXTNipvh",
    stripe_payment_link: "https://buy.stripe.com/aFa8wP0EV2l08um8rq1ND3F",
    stripe_mode: "payment",
    tier: "pro",
    features: [
      "500 generations (one-time)",
      "Lowest one-time price per generation: 500 for $99 (about 20¢ each, vs 29¢ on Starter)",
      "Every style and preset, the same ones as the free sample",
      "Designed for AuthiChain signed verification (in development)",
    ],
    cta: "Buy Creator Pack",
    highlighted: true,
  },
  {
    id: "theater_1",
    name: "Theater 1: AgTech",
    price: 499,
    price_suffix: "/month",
    description: "Industrial AgTech & StrainChain Provenance",
    generations: 5000,
    stripe_price_id: "price_1TmDKJGqTruSqV8TGwxK8oc5",
    stripe_payment_link: "https://buy.stripe.com/00w4gzgDT6Bg5iagXW1ND3A",
    stripe_mode: "subscription",
    tier: "enterprise",
    listed: false,
    features: [
      "5,000 Industrial generations / mo",
      "Full DPP Data Integration",
      "StrainChain Genetic Mapping",
      "On our roadmap: supply-chain watchdog alerts",
      "On our roadmap: geo-fencing alerts for unexpected scan locations",
    ],
    cta: "Initialize Theater 1",
  },
  {
    id: "theater_3",
    name: "Theater 3: Elite",
    price: 1499,
    price_suffix: "/month",
    description: "The Ultimate Industrial & Luxury Security",
    generations: 999999,
    stripe_price_id: "price_1TmDKQGqTruSqV8TvSILgzXM",
    stripe_payment_link: "https://buy.stripe.com/7sYdR95ZfcZEcKCfTS1ND3B",
    stripe_mode: "subscription",
    tier: "enterprise",
    listed: false,
    features: [
      "Unlimited Industrial Artifacts",
      "Custom AI Model Training",
      "Real-time Security Webhooks",
      "24/7 AuthiChain Core Support",
    ],
    cta: "Contact for Theater 3",
    highlighted: true,
  },
  {
    id: "dpp_readiness",
    brand: "authichain",
    name: "EU DPP Workspace",
    price: 99,
    description:
      "A $99 one-time entry workspace for organizing EU Digital Product Passport evidence and next steps. Not a passport issuance, audit, certification, legal opinion, or EUDAMED registration.",
    generations: 50,
    stripe_price_id: "price_1Ul7M5GqTruSqV8TSVIH089s",
    stripe_product_id: "prod_UwfYVM0TYpdg4J",
    stripe_payment_link: "https://buy.stripe.com/7sY00j1IZ6BgbGydLK1NE0f",
    stripe_mode: "payment",
    tier: "pro",
    listed: true,
    features: [
      "AuthiChain workspace",
      "Self-serve activation",
      "Not an audit and not a legal opinion",
      "Does not register a product in EUDAMED",
    ],
    cta: "Open DPP workspace — $99",
  },
  {
    id: "strainchain_passport",
    name: "Passport — Per Cultivar",
    price: 49,
    description:
      "One published genetics passport, built from your existing CoAs",
    generations: 0,
    stripe_price_id: "price_1UHjCZGqTruSqV8T35M6AmoJ",
    stripe_product_id: "prod_VIJqbTJOoGT1I3",
    stripe_payment_link: "https://buy.stripe.com/cNi9ATdrH4t811U4ba1ND3y",
    stripe_mode: "payment",
    tier: "pro",
    brand: "strainchain",
    features: [
      "One passport, one cultivar",
      "Full cannabinoid and terpene panel from your certificates",
      "Every total recomputed from the source panel, not transcribed",
      "QR code and shareable link",
    ],
    cta: "Publish one passport",
  },
  {
    id: "strainchain_farm",
    name: "Farm Plan",
    price: 149,
    price_suffix: "/month",
    description: "Unlimited cultivars, updated on every new certificate",
    generations: 0,
    stripe_price_id: "price_1ULPgrGqTruSqV8TyD6x6D0X",
    stripe_product_id: "prod_VM7wfFZ4DCE3yf",
    stripe_payment_link: "https://buy.stripe.com/dRmeVd1IZ0cS8umcHG1ND3X",
    stripe_mode: "subscription",
    tier: "pro",
    brand: "strainchain",
    features: [
      "Unlimited cultivars and passports",
      "Auto-updates on every new CoA",
      "Lineage and batch history across the full library",
      "Discrepancies surfaced rather than smoothed over",
      "Export or withdraw your record at any time",
    ],
    cta: "Start a Farm Plan",
  },
  {
    // Created by Z in Stripe 2026-09-29 (prod_VLiM8xIrFVFa1M). Priced per SKU;
    // the Payment Link allows 1–25 SKUs, the gated checkout sells one.
    // Listed 2026-09-29: also on the pricing grid and in PUBLIC_PLAN_IDS, not
    // only /made-in-usa-claim-file. Own "musa" brand since 2026-09-30 (Z's
    // choice): the pricing page shows it in its own section, not under QRON.
    id: "musa_claim_file",
    brand: "musa",
    name: "Made in USA Claim File",
    price: 299,
    price_suffix: " per SKU",
    description:
      "Substantiation support for one product's Made in USA claim. Not legal advice.",
    generations: 0,
    stripe_price_id: "price_1UL0vVGqTruSqV8T5WYjrq6i",
    stripe_payment_link: "https://buy.stripe.com/9B68wPgDTcZE8umgXW1ND3H",
    stripe_mode: "payment",
    tier: "pro",
    listed: true,
    features: [
      "Origin records for one SKU",
      "Bill-of-materials origin attestations from your suppliers",
      "A signed attestation anyone can verify",
      "Substantiation support, not legal advice",
    ],
    cta: "Start my claim file",
  },
  {
    // Created by Z in Stripe 2026-09-29. One engagement, base scope 10 SKUs;
    // larger scopes are quoted. The Payment Link collects company name, SKU
    // count, address and tax ID for the invoice; listed 2026-09-29, so the
    // gated checkout and the pricing grid sell it too.
    id: "musa_audit_bundle",
    brand: "musa",
    name: "Made in USA Claim File — Audit Bundle",
    price: 2500,
    price_suffix: " per engagement",
    description:
      "Claim files for up to 10 SKUs in one engagement. Larger scopes quoted separately. Not legal advice.",
    generations: 0,
    stripe_price_id: "price_1UL15AGqTruSqV8TQHP3yNiR",
    stripe_payment_link: "https://buy.stripe.com/fZucN52N35xcaCufTS1ND3I",
    stripe_mode: "payment",
    tier: "pro",
    listed: true,
    features: [
      "Claim files for up to 10 SKUs",
      "One engagement, invoiced to your company",
      "Larger scopes quoted separately",
      "Substantiation support, not legal advice",
    ],
    cta: "Buy the audit bundle",
  },
  // Battery Passport offers are separated by the work actually performed.
  {
    id: "battery_intake_report",
    brand: "authichain",
    name: "EU Battery Passport intake-based readiness snapshot",
    price: 495,
    price_suffix: " first model",
    description:
      "Intake-based readiness snapshot for one battery model using customer-submitted answers and declared records. No document-by-document review, battery testing, conformity assessment, legal opinion, or issued passport.",
    generations: 0,
    stripe_price_id: "price_1Ul7MvGqTruSqV8TVraeuii2",
    stripe_product_id: "prod_Vmgj4E6GYGkGTG",
    stripe_payment_link: "https://buy.stripe.com/cNi3cv3R73p43a2dLK1NE0g",
    stripe_mode: "payment",
    tier: "pro",
    listed: true,
    return_path: "/battery-passport",
    features: [
      "One model intake and readiness snapshot",
      "Uses customer-submitted answers and declared records",
      "No document-by-document review or conformity assessment",
    ],
    cta: "Start intake — $495",
  },
  {
    id: "battery_gap_report",
    brand: "authichain",
    name: "EU Battery Passport document-reviewed gap report",
    price: 950,
    price_suffix: " first model",
    description:
      "Written readiness assessment of one battery model against Annex XIII. It arrives by email as a written document. No call. Readiness only: not a conformity assessment, not legal advice, not an issued passport.",
    generations: 0,
    stripe_price_id: "price_1UREvgGqTruSqV8TMMYXVF69",
    stripe_product_id: "prod_VS9E9RxtedbaWt",
    stripe_mode: "payment",
    tier: "pro",
    listed: true,
    stripe_payment_link: "https://buy.stripe.com/3cIeVddrH9NsaCubDC1NE0h",
    return_path: "/battery-passport",
    features: [
      "Document-reviewed written gap report for one battery model",
      "It arrives by email as a written document. No call.",
      "Readiness only, not legal advice",
    ],
    cta: "Order the gap report — $950",
  },
  {
    id: "battery_gap_report_extra",
    name: "EU Battery Passport gap report — extra model",
    price: 350,
    price_suffix: " per extra model",
    description:
      "Each additional battery model in the written gap report. Readiness only: not a conformity assessment, not legal advice, not an issued passport.",
    generations: 0,
    stripe_price_id: "price_1UREviGqTruSqV8T04Pr9DR1",
    stripe_mode: "payment",
    tier: "pro",
    listed: false,
    adjustable_quantity: { minimum: 1, maximum: 20 },
    return_path: "/battery-passport",
    features: [
      "One extra battery model per unit",
      "Choose 1 to 20 at checkout",
    ],
    cta: "Add a model — $350",
  },
  {
    id: "mcp_sandbox",
    brand: "authichain",
    name: "MCP + A2A Integration — Sandbox",
    price: 1500,
    description:
      "Bounded proof-of-concept sandbox for one MCP server and A2A agent card. Scope is limited to the signed statement of work; deployment, production support, custom workflows, and x402 payment rails are separately scoped unless expressly included.",
    generations: 0,
    stripe_price_id: "price_1UWyJRGqTruSqV8TPC2Md6Dg",
    stripe_product_id: "prod_VY4SiXyuPWfEPm",
    stripe_payment_link: "https://buy.stripe.com/28E6oHfzP7Fk25YePO1NE0i",
    stripe_mode: "payment",
    tier: "pro",
    listed: true,
    return_path: "/pricing",
    features: [
      "One bounded MCP/A2A proof of concept",
      "Acceptance criteria fixed before work begins",
      "No implied production deployment or ongoing support",
    ],
    cta: "Start sandbox — $1,500",
  },
  {
    id: "mcp_standard",
    brand: "authichain",
    name: "MCP + A2A Integration — Standard",
    price: 2500,
    description:
      "One MCP server, A2A agent card, deployment to the agreed domain, documentation, and a passing acceptance smoke test. Scope and acceptance criteria are fixed in a signed statement of work. Optional x402 is separately scoped.",
    generations: 0,
    stripe_price_id: "price_1Ul7M8GqTruSqV8TnbYfUacQ",
    stripe_product_id: "prod_VY4SiXyuPWfEPm",
    stripe_payment_link: "https://buy.stripe.com/3cIeVd2N31gWh0S5fe1NE0j",
    stripe_mode: "payment",
    tier: "pro",
    listed: true,
    return_path: "/pricing",
    features: [
      "One MCP server and A2A agent card",
      "Deployment to one agreed domain",
      "Documentation and acceptance smoke test",
      "Signed scope; optional x402 quoted separately",
    ],
    cta: "Order standard integration — $2,500",
  },
  {
    id: "contract_setup",
    brand: "authichain",
    name: "AuthiChain Contract Pilot — Setup",
    price: 2500,
    price_suffix: " fixed",
    description:
      "Fixed one-time setup for a signed Contract Pilot agreement: agreed compliance reporting configuration, one scoped API integration, onboarding, and verification smoke test. Any recurring plan, data migrations, or expanded integration scope is separately agreed.",
    generations: 0,
    stripe_price_id: "price_1ULPgpGqTruSqV8Tk4ng9rb0",
    stripe_product_id: "prod_VM7wqebrMs88gB",
    stripe_payment_link: "https://buy.stripe.com/28EdR93R7bVA25Y6ji1ND3N",
    stripe_mode: "payment",
    tier: "pro",
    listed: false,
    return_path: "/services",
    features: [
      "One scoped setup engagement",
      "Integration and onboarding as agreed in a signed service agreement",
      "No implied recurring subscription or unlimited support",
    ],
    cta: "Start Contract Pilot setup — $2,500",
  },
  {
    id: "gov_provenance_pilot",
    name: "Federal provenance pilot (60 days)",
    price: 7500,
    price_suffix: " fixed",
    description:
      "60-day fixed-price provenance pilot for federal buyers. Not legal advice.",
    generations: 0,
    stripe_price_id: "price_1UREvjGqTruSqV8TzUZ4fxya",
    stripe_mode: "payment",
    tier: "enterprise",
    listed: false,
    return_path: "/made-in-america",
    features: ["60-day pilot", "Fixed price"],
    cta: "Start the pilot — $7,500",
  },
];

export const PUBLIC_PLAN_IDS = [
  "free",
  "qron_launch",
  "qron_launch_annual",
  "starter",
  "creator",
  "dpp_readiness",
  "strainchain_passport",
  "strainchain_farm",
  "musa_claim_file",
  "musa_audit_bundle",
  "battery_intake_report",
  "battery_gap_report",
  "mcp_sandbox",
  "mcp_standard",
] as const;

export function isPurchasable(plan: Plan): boolean {
  return (
    plan.price === 0 ||
    Boolean(plan.stripe_price_id || plan.stripe_payment_link)
  );
}

export function listedPlans(
  brand: "qron" | "strainchain" | "musa" | "authichain" = "qron"
): Plan[] {
  const pub = new Set<string>(PUBLIC_PLAN_IDS);
  return PLANS.filter(
    p =>
      pub.has(p.id) &&
      (p.brand ?? "qron") === brand &&
      isPurchasable(p) &&
      p.listed !== false
  );
}

export const DPP_OFFER_KEY = "dpp_readiness_2026";

export function planById(id: PlanId): Plan | undefined {
  return PLANS.find(p => p.id === id);
}

export const GATED_CHECKOUT_ORIGIN = "https://authichain.com";

export function gatedCheckoutUrl(id: PlanId): string {
  return `${GATED_CHECKOUT_ORIGIN}/checkout/${id}`;
}

export function planPaymentLink(id: PlanId): string | undefined {
  const plan = planById(id);
  if (!plan || !(plan.stripe_price_id || plan.stripe_payment_link))
    return undefined;
  return gatedCheckoutUrl(id);
}

export type CatalogOffer = {
  id: PlanId;
  name: string;
  usd: number;
  priceSuffix: string | null;
  checkout: string;
};

/** Every paid plan that has a gated checkout. Free is not an offer. */
export function catalogOffers(): CatalogOffer[] {
  return PLANS.flatMap(plan => {
    if (plan.price <= 0) return [];
    const checkout = planPaymentLink(plan.id);
    if (!checkout) return [];
    return [
      {
        id: plan.id,
        name: plan.name,
        usd: plan.price,
        priceSuffix: plan.price_suffix ?? null,
        checkout,
      },
    ];
  });
}

export function planStripePaymentLink(id: PlanId): string | undefined {
  return planById(id)?.stripe_payment_link;
}

export function planUsd(id: PlanId): number {
  const plan = planById(id);
  if (!plan) throw new Error(`plans.ts has no ${id}`);
  return plan.price;
}

export function planByStripePriceId(
  priceId: string | null | undefined
): Plan | undefined {
  if (!priceId) return undefined;
  return PLANS.find(p => p.stripe_price_id === priceId);
}

/**
 * Amount-only plan lookup, used when a Checkout has no plan metadata or price
 * id. Allow-listed to Starter ($29) only: an arbitrary amount (discounts,
 * other currencies, unlisted prices) must never map to a plan.
 */
const AMOUNT_FALLBACK_PLAN_IDS: readonly PlanId[] = ["starter"];

export function planByAmountCents(
  amountCents: number | null | undefined
): Plan | undefined {
  if (amountCents == null || !Number.isFinite(amountCents)) return undefined;
  const dollars = amountCents / 100;
  const matches = PLANS.filter(
    p =>
      AMOUNT_FALLBACK_PLAN_IDS.includes(p.id) &&
      p.stripe_price_id &&
      p.price === dollars
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export const PLAN_CREDITS: Record<PlanId, number> = {
  free: 5,
  starter: 100,
  creator: 500,
  qron_launch: 100,
  qron_launch_annual: 1200,
  studio: 2000,
  business: 999999,
  theater_1: 5000,
  theater_3: 999999,
  dpp_readiness: 50,
  strainchain_passport: 0,
  strainchain_farm: 0,
  musa_claim_file: 0,
  musa_audit_bundle: 0,
  enterprise_compliance: 0,
  battery_gap_report: 0,
  battery_gap_report_extra: 0,
  gov_provenance_pilot: 0,
  battery_intake_report: 0,
  mcp_sandbox: 0,
  mcp_standard: 0,
  contract_setup: 0,
};

export const PLAN_TIER: Record<PlanId, "free" | "pro" | "enterprise"> = {
  free: "free",
  starter: "pro",
  creator: "pro",
  qron_launch: "pro",
  qron_launch_annual: "pro",
  studio: "pro",
  business: "enterprise",
  theater_1: "enterprise",
  theater_3: "enterprise",
  dpp_readiness: "pro",
  strainchain_passport: "pro",
  strainchain_farm: "pro",
  musa_claim_file: "pro",
  musa_audit_bundle: "pro",
  enterprise_compliance: "enterprise",
  battery_gap_report: "pro",
  battery_gap_report_extra: "pro",
  gov_provenance_pilot: "enterprise",
  battery_intake_report: "pro",
  mcp_sandbox: "pro",
  mcp_standard: "pro",
  contract_setup: "pro",
};

/**
 * Entitlement for /dashboard/compliance (src/lib/compliance-access.ts): a
 * profile whose subscription_plan is this id and whose subscription_status is
 * active or trialing.
 *
 * Deliberately NOT in PLANS yet: it has no price. isPurchasable() treats a
 * price of 0 as free, so a placeholder entry would make the tier claimable
 * for nothing. To sell it, create the Stripe price, then add a PLANS entry
 * with the real price, stripe_price_id and stripe_mode: "subscription".
 * Until then planById() returns undefined and /checkout refuses it.
 */
export const COMPLIANCE_PLAN_ID: PlanId = "enterprise_compliance";
