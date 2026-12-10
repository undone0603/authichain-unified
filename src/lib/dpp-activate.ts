/**
 * Self-serve DPP merchant activation. Shared by Next and worker-app so apex
 * POST /api/dpp/activate is not a 404.
 */

import { dppActivateUrl, recordDppLoopEvent } from "./dpp-loop";
import { planByStripePriceId } from "./plans";
import {
  buildDppImporterFile,
  parseImporterPackFigures,
  type DppImporterFile,
} from "./dpp-importer-file";

export type DppActivateInput = {
  session_id?: string;
  visit_id?: string;
  categories?: string;
  markets?: string;
  labeling?: string;
  call_windows?: string;
  /** Optional pack figures (Wh/Ah/V) from gap map or activation form. */
  pack?: unknown;
  pack_model?: string;
  stated_wh?: number | string;
  ah?: number | string;
  nominal_v?: number | string;
  cycles_low?: number | string;
  cycles_high?: number | string;
};

export type DppActivateOk = {
  ok: true;
  profile_id: string | null;
  visit_id: string;
  already_activated: boolean;
  next: string;
  activate_url: string;
  /** Present-vs-missing field list the buyer leaves with (not a passport). */
  importer_file: DppImporterFile;
};

export type DppActivateErr = {
  ok: false;
  status: number;
  error: string;
  detail?: string;
};

type SupabaseLike = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (table: string) => any;
};

export async function activateDppMerchant(opts: {
  body: DppActivateInput;
  stripeSecretKey: string;
  supabase: SupabaseLike | null;
}): Promise<DppActivateOk | DppActivateErr> {
  const sessionId = (opts.body.session_id || "").trim();
  if (!sessionId) {
    return { ok: false, status: 400, error: "session_id is required" };
  }

  const categories = (opts.body.categories || "").trim();
  const markets = (opts.body.markets || "").trim();
  const labeling = (opts.body.labeling || "").trim();
  if (!categories || !markets || !labeling) {
    return {
      ok: false,
      status: 400,
      error: "categories, markets, and labeling are required",
    };
  }

  if (!opts.stripeSecretKey) {
    return { ok: false, status: 500, error: "Stripe is not configured" };
  }
  if (!opts.supabase) {
    return { ok: false, status: 500, error: "Database not configured" };
  }

  const Stripe = (await import("stripe")).default;
  const stripe = new Stripe(opts.stripeSecretKey, {
    apiVersion: "2026-08-26.dahlia" as const,
  });

  // Line items name the product actually bought. A Payment Link sale carries
  // A Made in USA claim file is $299 per SKU while the DPP Workspace is $99;
  // product identity must still come from Stripe metadata or line-item price, not amount alone.
  const session = await stripe.checkout.sessions.retrieve(sessionId, {
    expand: ["line_items"],
  });
  // A completed Checkout Session can still be unpaid, especially when
  // asynchronous payment methods are used. Neither 'complete' alone nor a
  // return URL proves funds were collected. DPP activation is paid-only.
  if (session.payment_status !== "paid" || session.status !== "complete") {
    return { ok: false, status: 402, error: "Checkout session is not paid" };
  }

  // This endpoint activates one DPP workspace, not subscriptions, $0 demos,
  // or a different product. Product identity must come from Stripe's
  // actual line-item price, not caller-controlled metadata or amount alone.
  if (
    session.mode !== "payment" ||
    typeof session.amount_total !== "number" ||
    !Number.isFinite(session.amount_total) ||
    session.amount_total <= 0
  ) {
    return {
      ok: false,
      status: 400,
      error: "Not a paid DPP workspace purchase",
    };
  }

  const md = (session.metadata || {}) as Record<string, unknown>;
  const lineItems = session.line_items?.data ?? [];
  const first = lineItems[0];
  const linePriceId = first?.price?.id ?? null;
  const pricePlan = planByStripePriceId(linePriceId);
  if (
    lineItems.length !== 1 ||
    pricePlan?.id !== "dpp_readiness" ||
    (first?.quantity != null && first.quantity !== 1) ||
    (typeof md.plan === "string" &&
      md.plan !== "" &&
      md.plan !== "dpp_readiness")
  ) {
    return { ok: false, status: 400, error: "Not a DPP workspace session" };
  }

  const email = (
    session.customer_details?.email ||
    session.customer_email ||
    ""
  )
    .toLowerCase()
    .trim();
  const visitId =
    (opts.body.visit_id || "").trim() ||
    String(
      md.visit_id || md.prospect_id || session.client_reference_id || sessionId
    );

  let profileId: string | null = null;
  if (email) {
    const { data: profile, error: profileLookupError } = await opts.supabase
      .from("profiles")
      .select("id")
      .eq("email", email)
      .maybeSingle();
    if (profileLookupError) {
      return { ok: false, status: 503, error: "Customer record lookup failed" };
    }
    profileId = (profile?.id as string) || null;
  }

  const { data: prior, error: priorLookupError } = await opts.supabase
    .from("funnel_events")
    .select("id, metadata")
    .eq("prospect_id", visitId)
    .eq("event_type", "dpp_loop:merchant_activated")
    .order("timestamp", { ascending: false })
    .limit(5);

  if (priorLookupError) {
    return { ok: false, status: 503, error: "Activation record lookup failed" };
  }

  const alreadyActivated = Array.isArray(prior)
    ? prior.some(
        (row: { metadata?: { stripe_session_id?: string } }) =>
          row?.metadata?.stripe_session_id === sessionId
      )
    : false;

  const priorMatch = Array.isArray(prior)
    ? prior.find(
        (row: { metadata?: { stripe_session_id?: string } }) =>
          row?.metadata?.stripe_session_id === sessionId
      )
    : undefined;
  const priorImporter = (
    priorMatch as { metadata?: { importer_file?: DppImporterFile } } | undefined
  )?.metadata?.importer_file;

  const pack =
    parseImporterPackFigures(opts.body.pack) ??
    parseImporterPackFigures({
      model: opts.body.pack_model,
      stated_wh: opts.body.stated_wh,
      ah: opts.body.ah,
      nominal_v: opts.body.nominal_v,
      cycles_low: opts.body.cycles_low,
      cycles_high: opts.body.cycles_high,
    });

  const importer_file =
    priorImporter && priorImporter.schema
      ? priorImporter
      : buildDppImporterFile({ categories, markets, labeling, pack });

  if (!alreadyActivated) {
    try {
      await recordDppLoopEvent(
        opts.supabase,
        {
          visitId,
          stage: "merchant_activated",
          source: String(md.source || "direct"),
          email,
          profileId,
          stripeSessionId: sessionId,
          metadata: {
            categories,
            markets,
            labeling,
            call_windows: (opts.body.call_windows || "").trim() || null,
            activated_at: new Date().toISOString(),
            importer_file,
          },
        },
        { required: true }
      );
    } catch {
      // Without a durable activation row the merchant must not see "Activated".
      return {
        ok: false,
        status: 503,
        error: "Activation could not be recorded",
      };
    }
  }

  return {
    ok: true,
    profile_id: profileId,
    visit_id: visitId,
    already_activated: alreadyActivated,
    next: "/dashboard",
    activate_url: dppActivateUrl(sessionId, visitId),
    importer_file,
  };
}
