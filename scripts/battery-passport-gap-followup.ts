/**
 * Consent-gated, single follow-up for the /battery-passport browser gap map.
 * Manual only. Live requires DRY_RUN=false, OWNER_LIVE_SEND=true and the
 * separate BATTERY_GAP_FOLLOWUP_LIVE_SEND=true release switch.
 */
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import Stripe from "stripe";
import { createClient } from "@supabase/supabase-js";
import { withDryRunEmail } from "../server/email-service";
import { guardedSend, countsAsLiveSendAttempt } from "../server/outreach/send-guard";
import {
  buildBatteryGapFollowup,
  BATTERY_GAP_FOLLOWUP_WORKFLOW,
  BATTERY_GAP_OPTIN_INTEREST,
  BATTERY_GAP_OPTIN_SOURCE,
  selectDueBatteryGapFollowups,
  type BatteryGapOptInRow,
} from "../src/lib/battery-passport-gap-followup";
import { checkSender, reportSenderFailure } from "./lib/resend-preflight";
import { priorContact, recordContact } from "./lib/send-history";

const CHANNEL = "battery-passport-gap-followup";
const FROM = process.env.RESEND_FROM ?? "AuthiChain <hello@authichain.com>";
const LOOKBACK_DAYS = 15;
const CHECKOUT_LOOKBACK_DAYS = 15;
const BATTERY_PLAN_IDS = new Set(["battery_gap_report", "battery_gap_report_extra"]);
const BATTERY_PRICE_IDS = new Set(["price_1UREvgGqTruSqV8TMMYXVF69", "price_1UREviGqTruSqV8T04Pr9DR1"]);

export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return local.slice(0, 2) + "***@" + domain;
}
export type Outcome = { who: string; status: "would_send" | "sent" | "skipped" | "failed"; detail: string };
export function renderReport(mode: "dry-run" | "live", considered: number, outcomes: readonly Outcome[]): string {
  const lines = ["## Battery Passport gap-map follow-up (" + mode + ")", "", "Eligible opt-in rows read: " + considered + ". Outcomes: " + outcomes.length, ""];
  if (!outcomes.length) lines.push("Nothing due.");
  else {
    lines.push("| Recipient | Result | Detail |", "|---|---|---|");
    for (const o of outcomes) lines.push("| " + o.who + " | " + o.status + " | " + o.detail + " |");
  }
  return lines.join("\n") + "\n";
}
export type Admin = { from: (table: string) => any };
export interface RunResult { code: number; report: string; outcomes: Outcome[] }

export function paidBuyerEmails(rows: readonly { payload?: unknown }[]): Set<string> {
  const emails = new Set<string>();
  for (const row of rows) {
    let payload: unknown = row.payload;
    if (typeof payload === "string") { try { payload = JSON.parse(payload); } catch { continue; } }
    if (!payload || typeof payload !== "object") continue;
    const email = (payload as Record<string, unknown>).buyerEmail;
    if (typeof email === "string" && email.trim()) emails.add(email.trim().toLowerCase());
  }
  return emails;
}

/** Read-only Stripe lookup for open, complete and expired battery report sessions. */
export async function stripeCheckoutEmails(stripe: Pick<Stripe, "checkout">, now = new Date()): Promise<Set<string>> {
  const cutoff = Math.floor((now.getTime() - CHECKOUT_LOOKBACK_DAYS * 86_400_000) / 1000);
  const emails = new Set<string>();
  let startingAfter: string | undefined;
  for (;;) {
    const page = await stripe.checkout.sessions.list({
      limit: 100,
      created: { gte: cutoff },
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    for (const session of page.data) {
      const plan = session.metadata?.plan;
      const priceId = session.metadata?.stripe_price_id;
      if (!BATTERY_PLAN_IDS.has(String(plan ?? "")) && !BATTERY_PRICE_IDS.has(String(priceId ?? ""))) continue;
      const email = session.customer_details?.email ?? session.customer_email ?? session.metadata?.customer_email ?? session.metadata?.email;
      if (email?.trim()) emails.add(email.trim().toLowerCase());
    }
    if (!page.has_more || !page.data.length) break;
    startingAfter = page.data[page.data.length - 1]!.id;
  }
  return emails;
}

export async function run(
  admin: Admin,
  stripe: Pick<Stripe, "checkout">,
  env: Record<string, string | undefined> = process.env,
  now = new Date()
): Promise<RunResult> {
  const requestedLive = env.DRY_RUN === "false";
  const ownerLive = env.OWNER_LIVE_SEND === "true";
  const dedicatedLive = env.BATTERY_GAP_FOLLOWUP_LIVE_SEND === "true";
  const live = requestedLive && ownerLive && dedicatedLive;
  if (requestedLive && (!ownerLive || !dedicatedLive)) console.warn("::warning::Live request lacks owner and battery-specific authorization; staying in dry run.");
  const maxLive = Math.max(1, Math.min(3, Number(env.MAX_LIVE_SENDS ?? "1") || 1));
  const failure = (message: string): RunResult => {
    console.error("::error::" + message);
    return { code: 1, report: "", outcomes: [] };
  };

  const cutoff = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000).toISOString();
  const optIns = await admin.from("lead_captures").select("id,email,source,product_interest,message,created_at")
    .eq("source", BATTERY_GAP_OPTIN_SOURCE).eq("product_interest", BATTERY_GAP_OPTIN_INTEREST)
    .gte("created_at", cutoff).order("created_at", { ascending: true }).limit(500);
  if (optIns.error) return failure("Could not read battery gap-map opt-ins: " + optIns.error.message);
  const rows = (optIns.data ?? []) as BatteryGapOptInRow[];

  // Stripe webhook writes this audit for every paid battery gap-report SKU.
  const paid = await admin.from("automation_logs").select("payload")
    .eq("workflow_name", "battery_gap_report_paid").limit(5000);
  if (paid.error) return failure("Could not read paid battery-report history: " + paid.error.message);

  // Stripe is authoritative for all battery-report Checkout Sessions in the
  // opt-in window. A read failure aborts the whole run before any email.
  let checkoutEmails: Set<string>;
  try { checkoutEmails = await stripeCheckoutEmails(stripe, now); }
  catch (err) { return failure("Could not read Stripe battery checkout history: " + (err instanceof Error ? err.message : String(err))); }

  const excluded = paidBuyerEmails(paid.data ?? []);
  for (const email of checkoutEmails) excluded.add(email);
  const due = selectDueBatteryGapFollowups(rows, excluded, { now, minAgeHours: 4, maxAgeDays: 14, limit: 50 });

  const outcomes: Outcome[] = [];
  let liveAttempts = 0;
  let sender: Awaited<ReturnType<typeof checkSender>> | null = null;
  for (const lead of due) {
    const who = maskEmail(lead.email);
    const prior = await priorContact(admin, lead.email);
    if (prior.blocked) { outcomes.push({ who, status: "skipped", detail: prior.reason ?? "blocked" }); continue; }
    const draft = buildBatteryGapFollowup(lead.summary);

    if (!live) {
      const { result } = await withDryRunEmail(() => guardedSend({
        to: lead.email, source: "inbound_optin", subject: draft.subject, body: draft.body, from: FROM,
      }));
      outcomes.push(result.reason === "dry_run"
        ? { who, status: "would_send", detail: draft.subject }
        : { who, status: "skipped", detail: "blocked: " + (result.reason ?? "unknown") });
      continue;
    }

    if (liveAttempts >= maxLive) { outcomes.push({ who, status: "skipped", detail: "MAX_LIVE_SENDS reached" }); continue; }
    sender ??= await checkSender(FROM);
    if (!sender.ok) { reportSenderFailure(sender, CHANNEL); outcomes.push({ who, status: "failed", detail: "sender cannot send" }); continue; }

    const res = await guardedSend({
      to: lead.email, source: "inbound_optin", subject: draft.subject, body: draft.body, from: FROM,
      apiKey: sender.credential ? env[sender.credential] : undefined,
    });
    if (countsAsLiveSendAttempt(res)) liveAttempts++;
    if (res.sent) {
      await recordContact(admin, lead.email, CHANNEL);
      const log = await admin.from("automation_logs").insert({
        workflow_name: BATTERY_GAP_FOLLOWUP_WORKFLOW, trigger_type: "event", status: "success",
        payload: JSON.stringify({ resend_id: res.id ?? null, opted_in_at: lead.createdAt,
          consent_version: lead.summary.consentVersion, category: lead.summary.category }),
      });
      if (log.error) {
        outcomes.push({ who, status: "failed", detail: "sent; audit insert failed; guardrail send record prevents repeat" });
        continue;
      }
      outcomes.push({ who, status: "sent", detail: draft.subject });
    } else outcomes.push({ who, status: "failed", detail: res.reason ?? "not sent" });
  }

  const report = renderReport(live ? "live" : "dry-run", rows.length, outcomes);
  const failed = outcomes.filter(o => o.status === "failed").length;
  if (failed) console.error("::error::" + failed + " battery follow-up(s) failed.");
  return { code: failed ? 1 : 0, report, outcomes };
}

async function main(): Promise<number> {
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  const stripeKey = process.env.STRIPE_SECRET_KEY;
  if (!url || !key || !stripeKey) { console.error("::error::Supabase and Stripe read credentials required; no messages sent."); return 1; }
  const stripe = new Stripe(stripeKey, { apiVersion: "2026-08-26.dahlia" as const });
  const { code, report } = await run(createClient(url, key), stripe);
  if (report) {
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  }
  return code;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(code => process.exit(code), err => {
    console.error("::error::battery gap follow-up crashed: " + (err instanceof Error ? err.message : String(err)));
    process.exit(1);
  });
}
