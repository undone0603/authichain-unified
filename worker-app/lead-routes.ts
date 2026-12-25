/**
 * Port of the lead-intake routes onto the edge router:
 *   src/app/api/book/route.ts          → POST /api/book
 *   src/app/api/leads/capture/route.ts → POST /api/leads/capture
 *   src/app/api/lead-capture/route.ts  → POST /api/lead-capture (alias)
 *   src/app/api/crm/sync/route.ts      → POST /api/crm/sync
 *
 * Those were Next.js routes on Vercel. Vercel is gone and /api/* on
 * authichain.com and app.authichain.com now lands here, so without these the
 * /book, /contact and lead-capture forms got a JSON 404 and no lead reached
 * Supabase or HubSpot.
 *
 * Differences from the Next.js versions, all deliberate:
 * - Lead capture syncs to HubSpot in-process instead of POSTing to
 *   `${NEXT_PUBLIC_APP_URL || 'https://qron.space'}/api/crm/sync`, a hop to
 *   another host that also no longer served the route.
 * - The HubSpot contact no longer carries `lead_score`. That property does not
 *   exist on this portal's contacts, and HubSpot rejects the whole create when
 *   any property is unknown, so every sync failed. `source` (Lead source URL)
 *   does exist and carries where the lead came from instead.
 * - POST /api/crm/sync was unauthenticated: anyone could create HubSpot
 *   contacts. It now requires INTERNAL_API_SECRET. Its Vercel Cron GET (a
 *   no-op) is not ported.
 * - User-supplied fields are HTML-escaped in the notification email.
 * - Apollo people/match runs only when LEAD_APOLLO_ENRICH=on. A bound
 *   APOLLO_API_KEY is copied onto the process either way and is not a
 *   reason to call Apollo. n8n is unchanged.
 * - Lead capture stores company, role, battery_categories, target_date and
 *   message (migration 20261002125000). If those columns are not there yet,
 *   the insert is retried without them so no lead is lost.
 */
import type { Context, Hono } from "hono";
import { timingSafeEqual as cryptoTimingSafeEqual } from "node:crypto";
import { detectBot } from "../src/app/api/book/bot-detection";
import { enrichLead } from "../src/lib/industrial/enrichment";

export type LeadEnv = {
  HUBSPOT_ACCESS_TOKEN?: string;
  HUBSPOT_TOKEN?: string;
  HUBSPOT_PRIVATE_APP_TOKEN?: string;
  HUBSPOT_OWNER_ID?: string;
  RESEND_API_KEY?: string;
  OUTREACH_FROM_EMAIL?: string;
  SALES_NOTIFY_EMAIL?: string;
  MAKE_LEAD_WEBHOOK_URL?: string;
  N8N_LEAD_WEBHOOK_URL?: string;
  INTERNAL_API_SECRET?: string;
  APOLLO_API_KEY?: string;
  NEXT_PUBLIC_SUPABASE_URL?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
};

type LeadContext = Context<{ Bindings: LeadEnv }>;

/** Browser origins allowed to call POST /api/leads/capture from estate landings. */
export const ESTATE_LEAD_CAPTURE_ORIGINS = [
  "https://authichain.com",
  "https://qron.space",
  "https://strainchain.io",
  "https://govchain.us",
] as const;

export const ESTATE_LEAD_CAPTURE_HOSTNAMES = [
  "authichain.com",
  "qron.space",
  "strainchain.io",
  "govchain.us",
] as const;

export const ESTATE_LEAD_CAPTURE_CONSENT_MESSAGE =
  "consent: yes (site-lead-capture-v1)";

export function estateLeadCaptureAllowedOrigin(
  origin: string | undefined | null
): string | null {
  if (!origin) return null;
  return (ESTATE_LEAD_CAPTURE_ORIGINS as readonly string[]).includes(origin)
    ? origin
    : null;
}

/**
 * Footer captures from the four live apexes. Source is the hostname the
 * form sends. Sister Origins only have this form on /api/leads/capture;
 * https://authichain.com Origin is shared with battery/is-this-real/DPP
 * forms that must keep running HubSpot without footer consent.
 */
export function isEstateFooterLeadCapture(
  source: string | undefined,
  origin: string | undefined | null
): boolean {
  if (
    source &&
    (ESTATE_LEAD_CAPTURE_HOSTNAMES as readonly string[]).includes(source)
  ) {
    return true;
  }
  const allowed = estateLeadCaptureAllowedOrigin(origin);
  return !!allowed && allowed !== "https://authichain.com";
}

function attachEstateLeadCors(c: LeadContext) {
  const allowed = estateLeadCaptureAllowedOrigin(c.req.header("origin"));
  if (!allowed) return;
  c.header("Access-Control-Allow-Origin", allowed);
  c.header("Vary", "Origin");
}

function handleLeadCaptureOptions(c: LeadContext) {
  const allowed = estateLeadCaptureAllowedOrigin(c.req.header("origin"));
  if (!allowed) return c.body(null, 403);
  c.header("Access-Control-Allow-Origin", allowed);
  c.header("Access-Control-Allow-Methods", "POST, OPTIONS");
  c.header("Access-Control-Allow-Headers", "Content-Type");
  c.header("Access-Control-Max-Age", "86400");
  c.header("Vary", "Origin");
  return c.body(null, 204);
}

/** Apply before rate limiting so 429s still carry estate CORS headers. */
export async function estateLeadCaptureCorsMiddleware(
  c: any,
  next: () => Promise<void>
) {
  if (c.req.method === "OPTIONS") return handleLeadCaptureOptions(c);
  attachEstateLeadCors(c);
  await next();
}

const HS_BASE = "https://api.hubapi.com";
const DEFAULT_HUBSPOT_OWNER_ID = "87978084";

function envValue(c: LeadContext, name: keyof LeadEnv): string | undefined {
  return c.env?.[name] || process.env[name] || undefined;
}

export function hubspotToken(c: LeadContext): string | undefined {
  return (
    envValue(c, "HUBSPOT_ACCESS_TOKEN") ||
    envValue(c, "HUBSPOT_TOKEN") ||
    envValue(c, "HUBSPOT_PRIVATE_APP_TOKEN")
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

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

/** Run after the response when the Workers runtime allows it; else inline. */
async function background(c: LeadContext, work: Promise<unknown>) {
  const guarded = work.catch(err =>
    console.warn("[lead-routes] background task failed:", errorMessage(err))
  );
  try {
    c.executionCtx.waitUntil(guarded);
  } catch {
    // No ExecutionContext (Hono's app.request in tests): finish inline.
    await guarded;
  }
}

async function supabaseAdmin(c: LeadContext) {
  const url =
    envValue(c, "SUPABASE_URL") || envValue(c, "NEXT_PUBLIC_SUPABASE_URL");
  const key = envValue(c, "SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return null;
  const { createClient } = await import("@supabase/supabase-js");
  return createClient(url, key);
}

async function logAutomation(
  c: LeadContext,
  workflowName: string,
  status: "success" | "failure",
  payload?: unknown,
  errorMsg?: string
) {
  try {
    const admin = await supabaseAdmin(c);
    await admin?.from("automation_logs").insert({
      workflow_name: workflowName,
      trigger_type: "event",
      status,
      payload: payload ? JSON.stringify(payload) : null,
      error_message: errorMsg || null,
    });
  } catch (err) {
    console.error("[lead-routes] automation log failed:", errorMessage(err));
  }
}

export type HubSpotContactInput = {
  email: string;
  first_name?: string;
  last_name?: string;
  company_name?: string;
  job_title?: string;
  lead_score?: number;
  source?: string;
};

/**
 * Create a HubSpot contact. A 409 (contact already exists) counts as success.
 * Only sends properties that exist on this portal's contacts.
 */
export async function syncContactToHubSpot(
  lead: HubSpotContactInput,
  token: string
): Promise<{
  ok: boolean;
  contactId?: string;
  existed?: boolean;
  error?: string;
}> {
  const score = typeof lead.lead_score === "number" ? lead.lead_score : 0;
  const properties: Record<string, string> = {
    email: lead.email,
    firstname: lead.first_name || "Protocol",
    lastname: lead.last_name || "Lead",
    company: lead.company_name || "Unknown Enterprise",
    jobtitle: lead.job_title || "",
    hs_lead_status: score > 70 ? "OPEN" : "NEW",
  };
  if (lead.source) properties.source = lead.source;

  const res = await fetch(`${HS_BASE}/crm/v3/objects/contacts`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ properties }),
  });
  if (res.status === 409) return { ok: true, existed: true };
  if (!res.ok) {
    return { ok: false, error: `HubSpot ${res.status}: ${await res.text()}` };
  }
  const data = (await res.json()) as { id?: string };
  return { ok: true, contactId: data.id };
}

/** Contact + demo deal for a /book submission (unchanged from the Next route). */
async function upsertHubSpotDeal(
  { name, email, company, message }: Record<string, string | undefined>,
  token: string,
  ownerId: string
) {
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const [firstName, ...rest] = (name ?? "").split(" ");
  const lastName = rest.join(" ");

  let contactId: string | undefined;
  const cRes = await fetch(`${HS_BASE}/crm/v3/objects/contacts`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      properties: {
        email,
        firstname: firstName,
        lastname: lastName,
        company: company ?? "",
      },
    }),
  });
  if (cRes.ok) {
    contactId = ((await cRes.json()) as { id?: string }).id;
  } else if (cRes.status === 409) {
    const err = (await cRes.json()) as { message?: string };
    const m = err.message?.match(/ID:\s*(\d+)/);
    if (m) {
      contactId = m[1];
    } else {
      const sRes = await fetch(`${HS_BASE}/crm/v3/objects/contacts/search`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          filterGroups: [
            {
              filters: [
                { propertyName: "email", operator: "EQ", value: email },
              ],
            },
          ],
          limit: 1,
        }),
      });
      const sData = (await sRes.json()) as { results?: Array<{ id?: string }> };
      contactId = sData.results?.[0]?.id;
    }
  } else {
    console.warn("[api/book] HubSpot contact error:", cRes.status);
  }

  const dRes = await fetch(`${HS_BASE}/crm/v3/objects/deals`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      properties: {
        dealname: `Demo Request — ${name} @ ${company ?? "Unknown"}`,
        dealstage: "appointmentscheduled",
        hubspot_owner_id: ownerId,
        pipeline: "default",
        ...(message ? { description: message } : {}),
      },
    }),
  });
  if (!dRes.ok) {
    console.warn("[api/book] HubSpot deal error:", dRes.status);
    return;
  }
  const deal = (await dRes.json()) as { id: string };

  // associationTypeId 3 = deal_to_contact
  if (contactId) {
    await fetch(
      `${HS_BASE}/crm/v4/objects/deals/${deal.id}/associations/contacts/${contactId}/3`,
      { method: "PUT", headers }
    ).catch(e =>
      console.warn("[api/book] HubSpot association error:", errorMessage(e))
    );
  }
  return deal.id;
}

async function sendResend(
  apiKey: string,
  mail: { from: string; to: string; subject: string; html: string }
) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(mail),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}`);
}

async function readJson(
  c: LeadContext
): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object"
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

async function handleBook(c: LeadContext) {
  const body = await readJson(c);
  if (!body) return c.json({ error: "Invalid JSON" }, 400);

  const name = str(body.name);
  const email = str(body.email);
  const company = str(body.company);
  const message = str(body.message);
  const interest = str(body.interest);
  const prospectId = str(body.prospect_id);
  const utmCampaign = str(body.utm_campaign);

  if (!name || !email) {
    return c.json({ error: "name and email are required" }, 400);
  }

  // Indistinguishable 200 for bots: nothing written, nothing sent.
  const botReason = detectBot(body);
  if (botReason) {
    console.info("[api/book] dropped automated submission:", botReason);
    return c.json({ ok: true });
  }

  try {
    const admin = await supabaseAdmin(c);
    if (!admin) return c.json({ error: "Supabase not configured" }, 503);

    const now = new Date().toISOString();
    const { error } = await admin.from("leads").upsert(
      {
        email,
        name,
        company,
        source: prospectId ? "b2b_outreach_reply" : "book_page",
        status: "demo_requested",
        industry: interest ?? null,
        metadata: {
          message,
          interest,
          prospect_id: prospectId ?? null,
          utm_campaign: utmCampaign ?? null,
          booked_at: now,
        },
        updatedAt: now,
      },
      { onConflict: "email" }
    );
    if (error) {
      console.error("[api/book] DB error:", error.message);
      await logAutomation(
        c,
        "book.db_upsert",
        "failure",
        { email, source: prospectId ? "b2b_outreach_reply" : "book_page" },
        error.message
      );
      // A stored row is the only success. HubSpot and mail must not run.
      return c.json({ error: "Could not store the request" }, 500);
    }

    const token = hubspotToken(c);
    if (token) {
      const owner = envValue(c, "HUBSPOT_OWNER_ID") || DEFAULT_HUBSPOT_OWNER_ID;
      await background(
        c,
        upsertHubSpotDeal({ name, email, company, message }, token, owner)
      );
    }

    const resendKey = envValue(c, "RESEND_API_KEY");
    if (resendKey) {
      // Falls back to the one domain verified on the Resend account.
      const from = envValue(c, "OUTREACH_FROM_EMAIL") || "hello@strainchain.io";
      const to = envValue(c, "SALES_NOTIFY_EMAIL") || "hello@authichain.com";
      await background(
        c,
        sendResend(resendKey, {
          from,
          to,
          subject: `Demo request: ${name} @ ${company ?? ""}`,
          html: `
          <p><strong>${escapeHtml(name)}</strong> (${escapeHtml(email)}) at <strong>${escapeHtml(company)}</strong> requested a demo call.</p>
          ${interest ? `<p><strong>Interest:</strong> ${escapeHtml(interest)}</p>` : ""}
          ${message ? `<p><strong>Message:</strong> ${escapeHtml(message)}</p>` : ""}
          ${prospectId ? `<p><strong>Prospect ID:</strong> ${escapeHtml(prospectId)} (originated from cold outreach)</p>` : ""}
          <p><a href="mailto:${escapeHtml(email)}">Reply directly →</a></p>
        `,
        })
      );
    }

    return c.json({ ok: true });
  } catch (err) {
    console.error("[api/book] error:", errorMessage(err));
    return c.json({ error: "Internal error" }, 500);
  }
}

type CapturedLead = {
  email: string;
  name?: string;
  source?: string;
  product_interest?: string;
  company?: string;
  role?: string;
  message?: string;
};

/** Lead source from /is-this-real; must not trigger outbound webhooks. */
export const NO_OUTBOUND_SOURCE = "is-this-real";
/** Battery gap-map consent authorizes one fixed follow-up only; never enrich or fan out to CRM/webhooks. */
export const BATTERY_GAP_OPTIN_SOURCE = "battery-passport-gap-map";

async function runLeadAutomation(c: LeadContext, lead: CapturedLead) {
  try {
    const apollo = envValue(c, "APOLLO_API_KEY");
    if (apollo) process.env.APOLLO_API_KEY = apollo;
    const enriched = await enrichLead(lead.email);
    const scored = {
      is_enterprise: enriched.is_enterprise,
      lead_score: enriched.lead_score,
    };
    const finalLead = { ...lead, ...scored };

    // /is-this-real promises no automated email: skip the Make/n8n hops
    // (either can send mail). Supabase row + HubSpot contact only.
    const quiet = lead.source === NO_OUTBOUND_SOURCE;
    const make = quiet ? undefined : envValue(c, "MAKE_LEAD_WEBHOOK_URL");
    if (make) {
      await fetch(make, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...finalLead,
          timestamp: new Date().toISOString(),
        }),
      });
    }

    const n8n = quiet ? undefined : envValue(c, "N8N_LEAD_WEBHOOK_URL");
    if (n8n) {
      await fetch(n8n, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: finalLead.name || "",
          email: finalLead.email,
          message: finalLead.product_interest || "",
          source: finalLead.source || "website",
          timestamp: new Date().toISOString(),
        }),
      }).catch(err =>
        console.error("[lead-routes] n8n webhook error:", errorMessage(err))
      );
    }

    const token = hubspotToken(c);
    if (token && (scored.is_enterprise || scored.lead_score > 60)) {
      const [first, ...rest] = (lead.name ?? "").trim().split(/\s+/);
      const synced = await syncContactToHubSpot(
        {
          email: lead.email,
          first_name: first || undefined,
          last_name: rest.join(" ") || undefined,
          company_name: lead.company,
          job_title: lead.role,
          lead_score: scored.lead_score,
          source: lead.source,
        },
        token
      );
      await logAutomation(
        c,
        "hubspot_sync",
        synced.ok ? "success" : "failure",
        {
          email: lead.email,
          contact_id: synced.contactId,
          existed: synced.existed,
        },
        synced.error
      );
    }

    await logAutomation(c, "lead_captured", "success", finalLead);
  } catch (err) {
    await logAutomation(c, "lead_captured", "failure", lead, errorMessage(err));
  }
}

function hasBatteryGapConsentSummary(message: unknown): boolean {
  if (typeof message !== "string" || !message.startsWith("battery-passport-gap:v1:")) return false;
  try {
    const parsed = JSON.parse(message.slice("battery-passport-gap:v1:".length)) as Record<string, unknown>;
    return parsed.consentVersion === "BP-GAP-FOLLOWUP-v2";
  } catch {
    return false;
  }
}

function clip(value: unknown, max: number): string | undefined {
  const v = str(value);
  return v === undefined
    ? undefined
    : v.replace(/\s+/g, " ").trim().slice(0, max);
}

/** categories may arrive as an array or a comma-separated string. */
export function readCategories(value: unknown): string[] | undefined {
  const list = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];
  const out = list
    .map(v => clip(v, 60))
    .filter((v): v is string => !!v)
    .slice(0, 10);
  return out.length ? out : undefined;
}

/** PostgREST/Postgres "column does not exist" (migration not applied yet). */
function isMissingColumnError(error: { code?: string; message?: string }) {
  return (
    error.code === "PGRST204" ||
    error.code === "42703" ||
    /column .* (does not exist|of 'lead_captures')/i.test(error.message ?? "")
  );
}

async function handleLeadCapture(c: LeadContext) {
  attachEstateLeadCors(c);
  const body = await readJson(c);
  const email = str(body?.email);
  if (!body || !email) return c.json({ error: "Email required" }, 400);

  const source = str(body.source) || "website";
  const estateFooter = isEstateFooterLeadCapture(
    source,
    c.req.header("origin")
  );
  if (source === BATTERY_GAP_OPTIN_SOURCE && (
    str(body.consent) !== "yes" ||
    str(body.consent_version) !== "BP-GAP-FOLLOWUP-v2" ||
    !hasBatteryGapConsentSummary(body.message)
  )) {
    return c.json({ error: "Explicit one-email consent required" }, 400);
  }
  if (estateFooter && str(body.consent) !== "yes") {
    return c.json({ error: "Consent required" }, 400);
  }

  const lead: CapturedLead = {
    email,
    name: str(body.name),
    source,
    product_interest: str(body.product_interest) || "qron",
    company: clip(body.company, 200),
    role: clip(body.role, 120),
    message: estateFooter
      ? ESTATE_LEAD_CAPTURE_CONSENT_MESSAGE
      : str(body.message)?.trim().slice(0, 2000),
  };
  const formFields = {
    company: lead.company ?? null,
    role: lead.role ?? null,
    battery_categories: readCategories(body.categories) ?? null,
    target_date: clip(body.target_date, 60) ?? null,
    message: lead.message ?? null,
  };

  try {
    const admin = await supabaseAdmin(c);
    if (!admin) throw new Error("Supabase not configured");
    const base = {
      email,
      name: lead.name ?? null,
      source: lead.source,
      page_url: str(body.page_url) ?? null,
      utm_source: str(body.utm_source) ?? null,
      utm_medium: str(body.utm_medium) ?? null,
      utm_campaign: str(body.utm_campaign) ?? null,
      product_interest: lead.product_interest,
    };
    let { error } = await admin
      .from("lead_captures")
      .insert({ ...base, ...formFields });
    if (error && isMissingColumnError(error) && source !== BATTERY_GAP_OPTIN_SOURCE) {
      // Migration 20261002125000 not applied yet: keep the lead, drop the extras.
      console.warn(
        "[lead-capture] form-field columns missing; stored base row"
      );
      ({ error } = await admin.from("lead_captures").insert(base));
    }
    if (error) throw new Error(error.message);
  } catch (err) {
    console.error("[lead-capture] DB error:", errorMessage(err));
    await logAutomation(
      c,
      "lead_capture.db_insert",
      "failure",
      { email, source: lead.source },
      errorMessage(err)
    );
    // A stored row is the only success. Automation must not run, and the
    // form must not tell the visitor the request was saved.
    return c.json({ error: "Could not store the request" }, 500);
  }

  // Estate footer captures are 1-to-1 follow-up only. Privacy names HubSpot
  // for paid orders, so Apollo/Make/n8n/HubSpot must not run here.
  if (!estateFooter && source !== BATTERY_GAP_OPTIN_SOURCE) {
    await background(c, runLeadAutomation(c, lead));
  }
  return c.json({ ok: true });
}

async function handleCrmSync(c: LeadContext) {
  const secret = envValue(c, "INTERNAL_API_SECRET");
  if (!secret)
    return c.json({ error: "INTERNAL_API_SECRET not configured" }, 503);
  const provided =
    c.req.header("x-internal-secret") ||
    c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ||
    "";
  if (!provided || !timingSafeEqualStrings(provided, secret)) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const token = hubspotToken(c);
  if (!token) return c.json({ error: "CRM not configured" }, 503);

  const body = await readJson(c);
  const email = str(body?.email);
  if (!body || !email) return c.json({ error: "Email required" }, 400);

  const result = await syncContactToHubSpot(
    {
      email,
      first_name: str(body.first_name),
      last_name: str(body.last_name),
      company_name: str(body.company_name),
      job_title: str(body.job_title),
      lead_score:
        typeof body.lead_score === "number" ? body.lead_score : undefined,
      source: str(body.source),
    },
    token
  );
  await logAutomation(
    c,
    "hubspot_sync",
    result.ok ? "success" : "failure",
    { email, contact_id: result.contactId, existed: result.existed },
    result.error
  );
  if (!result.ok) {
    return c.json(
      { error: "HubSpot synchronization failed", detail: result.error },
      502
    );
  }
  return result.existed
    ? c.json({ success: true, message: "Contact already exists" })
    : c.json({ success: true, contact_id: result.contactId });
}

export function registerLeadRoutes(app: Hono<any>) {
  app.post("/api/book", c => handleBook(c));
  app.options("/api/leads/capture", c => handleLeadCaptureOptions(c));
  app.options("/api/lead-capture", c => handleLeadCaptureOptions(c));
  app.post("/api/leads/capture", c => handleLeadCapture(c));
  app.post("/api/lead-capture", c => handleLeadCapture(c));
  app.post("/api/crm/sync", c => handleCrmSync(c));
}
