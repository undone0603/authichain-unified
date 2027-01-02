/**
 * AuthiChain agent-to-agent negotiation discovery.
 *
 * This is deliberately a quote-only, in-memory capability negotiation tool.
 * It never accepts a contract, starts a checkout, charges, settles,
 * writes data, sends messages, or calls another service.
 * MCP protocol-version negotiation in initialize is a separate concern.
 */
import {
  SIGNAL_TIER_NAMES,
  tierPriceUsd,
  type SignalTier,
} from "../../../src/lib/x402-tiers";

export const CANONICAL_AGENT_VERIFY_RESOURCE =
  "https://authichain.com/api/v1/agent-verify";
export const LEGACY_X402_RESOURCE = "https://authichain.com/api/x402";

export const NEGOTIABLE_SERVICES = [
  "get_pricing",
  "verify",
  "query_provenance",
  "verify_attestation",
  "verify_record",
  "dpp_readiness_check",
  "scan_living_qr",
  "seal.verify",
  "record.verify",
  "dpp.readiness",
  "qron.scan",
  "mcp.a2a.review.250",
  "dpp.workspace",
  "dpp.workspace.first_engagement",
  "qron.starter",
] as const;

const SERVICE_ALIASES: Readonly<Record<string, string>> = {
  "seal.verify": "verify",
  "record.verify": "verify_record",
  "dpp.readiness": "dpp_readiness_check",
  "qron.scan": "scan_living_qr",
};

const FREE_SERVICES: readonly string[] = [
  "get_pricing",
  "query_provenance",
  "verify_attestation",
  "verify_record",
  "dpp_readiness_check",
  "scan_living_qr",
];

type CommercialSkuInfo = {
  priceUsd: number;
  billing: string;
  paymentRail: "stripe";
  status: "manual_acceptance_required" | "human_checkout_available";
  checkout: string | null;
  note: string;
};

const COMMERCIAL_SKUS: Readonly<Record<string, CommercialSkuInfo>> = {
  "mcp.a2a.review.250": {
    priceUsd: 250,
    billing: "fixed_fee_bounded_pilot",
    paymentRail: "stripe",
    status: "manual_acceptance_required",
    checkout: "https://buy.stripe.com/28E8wP3R71gWaCubDC1NE0m",
    note: "Fixed-price, human-reviewed interoperability & evidence review. Written scope acceptance and settled payment required before work begins.",
  },
  "dpp.workspace": {
    priceUsd: 299,
    billing: "one_time",
    paymentRail: "stripe",
    status: "human_checkout_available",
    checkout: null,
    note: "EU DPP Readiness Workspace (human-completed Stripe checkout). Agent quote does not authorize a purchase.",
  },
  "dpp.workspace.first_engagement": {
    priceUsd: 2.99,
    billing: "one_time",
    paymentRail: "stripe",
    status: "human_checkout_available",
    checkout: null,
    note: "One-time $2.99 first-engagement EU DPP readiness workspace (limited to 1 completed session). Human-completed Stripe checkout required.",
  },
  "qron.starter": {
    priceUsd: 29,
    billing: "one_time",
    paymentRail: "stripe",
    status: "human_checkout_available",
    checkout: null,
    note: "QRON Starter Pack (human-completed Stripe checkout). Not an AI-agent wallet purchase.",
  },
};

const FIELDS = [
  "service",
  "tier",
  "mode",
  "currency",
  "max_budget_usd",
  "offer_summary",
] as const;

const MODES = ["quote_only", "barter_proposal"] as const;

export const NEGOTIATE_TOOL = {
  name: "negotiate",
  title: "Negotiate Capability Quote",
  description:
    "Negotiates a non-binding capability and price-class quote or logs a non-binding barter_proposal (free, read-only). " +
    "Accepts both underscore MCP tool names (verify, dpp_readiness_check) and dot-delimited Agent Store IDs (seal.verify, dpp.readiness, mcp.a2a.review.250, dpp.workspace, dpp.workspace.first_engagement, qron.starter). " +
    "Returns available service and any payment terms supported by the current server configuration; paid verification terms are included only when that rail is bound. Never accepts terms, creates a commitment, transfers money, or calls an external service.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      service: {
        type: "string",
        enum: [...NEGOTIABLE_SERVICES],
        description:
          "Existing MCP tool name or dot-delimited Agent Store SKU identifier.",
      },
      tier: {
        type: "string",
        enum: [...SIGNAL_TIER_NAMES],
        description:
          "Optional signal tier for verify / seal.verify quotes. Exact payment terms are returned only when the paid verification rail is bound.",
      },
      mode: {
        type: "string",
        enum: [...MODES],
        description:
          "Non-binding quote_only (default) or non-binding barter_proposal for human review.",
      },
      currency: {
        type: "string",
        enum: ["USD"],
        description: "Display denomination only; no FX transaction. Defaults to USD.",
      },
      max_budget_usd: {
        type: "number",
        minimum: 0,
        maximum: 1000000,
        description: "Optional caller budget ceiling; never authorizes a charge.",
      },
      offer_summary: {
        type: "string",
        maxLength: 500,
        description:
          "Optional short description of proposed reciprocal value when mode is barter_proposal.",
      },
    },
    required: ["service"],
  },
  outputSchema: {
    type: "object",
    properties: {
      service: { type: "string" },
      canonical_service: { type: "string" },
      mode: { type: "string" },
      available: { type: "boolean" },
      currency: { type: "string" },
      binding: { type: "boolean" },
      next_step: { type: "string" },
    },
    required: ["service"],
  },
  annotations: {
    title: "Negotiate Capability Quote",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
} as const;

/**
 * Live x402 v2 terms for the paid verify rail, computed by the caller from its
 * env only when the paid seal-registry path is bound. Plain data, so
 * negotiateQuote stays pure. Never pass terms for a rail that would refuse a
 * paid call (registry_not_bound): agents would pay for nothing.
 */
export type X402RailTerms = {
  priceUsd: number;
  amountAtomic: string;
  payTo: string;
  asset: string;
  facilitator: string | null;
  resource: string;
};

export type NegotiationResult = {
  isError: boolean;
  body: Record<string, unknown>;
};

function usdToAtomicLocal(usd: number): string {
  return String(Math.round(usd * 1_000_000));
}

function refusal(error: string): NegotiationResult {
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

/** Pure function: no env bindings, secrets, fetch, data stores, or side effects. */
export function negotiateQuote(
  input: unknown,
  rail: X402RailTerms | null = null
): NegotiationResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return refusal("arguments_must_be_object");
  }
  const args = input as Record<string, unknown>;
  if (Object.keys(args).some(k => !(FIELDS as readonly string[]).includes(k))) {
    return refusal("unsupported_terms");
  }
  if (
    typeof args.service !== "string" ||
    !(NEGOTIABLE_SERVICES as readonly string[]).includes(args.service)
  ) {
    return refusal("unsupported_service");
  }
  const requestedService = args.service;
  const canonicalService = SERVICE_ALIASES[requestedService] ?? requestedService;

  const mode = args.mode === undefined ? "quote_only" : args.mode;
  if (typeof mode !== "string" || !(MODES as readonly string[]).includes(mode)) {
    return refusal("non_binding_only");
  }
  if (args.currency !== undefined && args.currency !== "USD") {
    return refusal("currency_not_supported");
  }
  if (
    args.tier !== undefined &&
    (typeof args.tier !== "string" ||
      !(SIGNAL_TIER_NAMES as readonly string[]).includes(args.tier))
  ) {
    return refusal("unknown_tier");
  }
  if (
    args.max_budget_usd !== undefined &&
    (typeof args.max_budget_usd !== "number" ||
      !Number.isFinite(args.max_budget_usd) ||
      args.max_budget_usd < 0 ||
      args.max_budget_usd > 1000000)
  ) {
    return refusal("invalid_budget");
  }
  if (
    args.offer_summary !== undefined &&
    (typeof args.offer_summary !== "string" || args.offer_summary.length > 500)
  ) {
    return refusal("invalid_offer_summary");
  }

  const budget = args.max_budget_usd as number | undefined;
  const tier = (args.tier ?? "verify") as SignalTier;

  // Barter proposal mode is always non-binding and requires human review.
  if (mode === "barter_proposal") {
    return {
      isError: false,
      body: {
        status: "barter_proposal_received",
        service: requestedService,
        canonical_service: canonicalService,
        mode: "barter_proposal",
        currency: "USD",
        ...(budget !== undefined ? { max_budget_usd: budget } : {}),
        ...(typeof args.offer_summary === "string"
          ? { offer_summary: args.offer_summary.trim() }
          : {}),
        price_usd: 0,
        price_status: "non_binding_barter_review",
        binding: false,
        accepted: false,
        payment_authorized: false,
        settled: false,
        side_effects: false,
        requires_human_review: true,
        requires_separate_approval: true,
        next_action:
          "await_human_steward_review_or_share_written_reciprocal_scope",
        note: "Non-binding barter proposal acknowledged in-memory only. No agreement, credit, or settlement occurred. Contact https://authichain.com/contact or reply on the originating A2A thread for steward review.",
      },
    };
  }

  // Commercial / human-reviewed Agent Store SKUs
  const commercial = COMMERCIAL_SKUS[canonicalService];
  if (commercial) {
    const withinBudget =
      budget === undefined ? null : budget >= commercial.priceUsd;
    return {
      isError: false,
      body: {
        status:
          withinBudget === false
            ? "do_not_proceed_budget_below_price"
            : commercial.status,
        service: requestedService,
        canonical_service: canonicalService,
        mode: "quote_only",
        currency: "USD",
        billing: commercial.billing,
        payment_rail: commercial.paymentRail,
        ...(commercial.checkout ? { checkout: commercial.checkout } : {}),
        ...(budget !== undefined ? { max_budget_usd: budget } : {}),
        price_usd: commercial.priceUsd,
        price_status: "catalog_quote",
        within_budget: withinBudget,
        human_action_required: true,
        binding: false,
        accepted: false,
        payment_authorized: false,
        settled: false,
        side_effects: false,
        requires_separate_approval: true,
        next_action:
          withinBudget === false
            ? "do_not_proceed_budget_below_price"
            : commercial.status === "manual_acceptance_required"
              ? "confirm_written_scope_then_human_stripe_checkout"
              : "human_operator_completes_stripe_checkout",
        note: commercial.note,
      },
    };
  }

  const free = FREE_SERVICES.includes(canonicalService);
  if (!free && rail) {
    const tierUsd = tierPriceUsd(tier, rail.priceUsd);
    const amountAtomic =
      tier === "verify" && tierUsd === rail.priceUsd
        ? rail.amountAtomic
        : usdToAtomicLocal(tierUsd);
    const withinBudget = budget === undefined ? null : budget >= tierUsd;
    return {
      isError: false,
      body: {
        status: "separate_authorization_required",
        service: requestedService,
        canonical_service: canonicalService,
        tier,
        mode: "quote_only",
        currency: "USD",
        ...(budget !== undefined ? { max_budget_usd: budget } : {}),
        price_usd: tierUsd,
        price_status: "live_rail_quote",
        within_budget: withinBudget,
        x402: {
          x402Version: 2,
          scheme: "exact",
          network: "eip155:8453",
          asset: rail.asset,
          asset_symbol: "USDC",
          maxAmountRequired: amountAtomic,
          payTo: rail.payTo,
          facilitator: rail.facilitator,
          resource: rail.resource,
          legacy_resource: LEGACY_X402_RESOURCE,
          catalog: "https://authichain.com/api/x402/catalog",
          health: "https://authichain.com/api/x402/health",
        },
        next_action:
          withinBudget === false
            ? "do_not_pay_budget_below_price"
            : "seek_explicit_payment_authorization_then_call_verify",
        binding: false,
        accepted: false,
        payment_authorized: false,
        settled: false,
        side_effects: false,
        requires_separate_approval: true,
        note: "Quote only. Pricing unified with src/lib/x402-tiers.ts and quote_service (/api/v1/agent-verify). The live HTTP 402 response at payment time is authoritative. Nothing is agreed or authorized here.",
      },
    };
  }
  return {
    isError: false,
    body: {
      status: free ? "non_binding_quote" : "separate_authorization_required",
      service: requestedService,
      canonical_service: canonicalService,
      ...(!free ? { tier } : {}),
      mode: "quote_only",
      currency: "USD",
      ...(budget !== undefined ? { max_budget_usd: budget } : {}),
      price_usd: free ? 0 : null,
      price_status: free ? "free" : "recheck_current_pricing",
      next_action: free
        ? "call_named_tool_separately"
        : "call_get_pricing_then_seek_explicit_payment_authorization",
      binding: false,
      accepted: false,
      payment_authorized: false,
      settled: false,
      side_effects: false,
      requires_separate_approval: !free,
      note: free
        ? "Information only. No execution or agreement was made."
        : "No price or payment is agreed. A separate authorized paid workflow is required.",
    },
  };
}
