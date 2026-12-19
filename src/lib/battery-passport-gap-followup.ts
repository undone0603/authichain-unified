/**
 * Consent-gated one-email follow-up for the /battery-passport browser gap map.
 *
 * The browser sends only a work email plus this versioned, structured summary
 * after an unticked, purpose-specific consent checkbox is selected. No model
 * name, raw figures, or free text is accepted here.
 */
import { planById } from "./plans";

export const BATTERY_GAP_OPTIN_SOURCE = "battery-passport-gap-map";
export const BATTERY_GAP_OPTIN_INTEREST = "battery_passport_gap_followup_v2";
export const BATTERY_GAP_CONSENT_VERSION = "BP-GAP-FOLLOWUP-v2";
export const BATTERY_GAP_FOLLOWUP_WORKFLOW = "battery_passport_gap_followup";

export const BATTERY_GAP_URL = "https://authichain.com/battery-passport";
export const BATTERY_GAP_CHECKOUT_URL = "https://authichain.com/checkout/dpp_readiness";

export const BATTERY_CATEGORIES = [
  "lmt",
  "industrial_over_2kwh",
  "ev",
  "unknown",
] as const;
export type BatteryCategory = (typeof BATTERY_CATEGORIES)[number];
export type GapStatus = "user_provided" | "needs_operator" | "not_public" | "not_art77";

export interface BatteryGapSummary {
  category: BatteryCategory;
  statusCounts: Record<GapStatus, number>;
  gapIds: string[];
  consentVersion: typeof BATTERY_GAP_CONSENT_VERSION;
}

export interface BatteryGapEmail {
  subject: string;
  body: string;
}

const CATEGORY_LABEL: Record<BatteryCategory, string> = {
  lmt: "LMT battery",
  industrial_over_2kwh: "industrial battery over 2 kWh",
  ev: "electric-vehicle battery",
  unknown: "battery category not yet confirmed",
};

const STATUSES: readonly GapStatus[] = [
  "user_provided",
  "needs_operator",
  "not_public",
  "not_art77",
];

export function encodeBatteryGapSummary(summary: BatteryGapSummary): string {
  return "battery-passport-gap:v1:" + JSON.stringify(summary);
}

export function parseBatteryGapSummary(value: string | null | undefined): BatteryGapSummary | null {
  if (typeof value !== "string" || !value.startsWith("battery-passport-gap:v1:")) return null;
  try {
    const parsed = JSON.parse(value.slice("battery-passport-gap:v1:".length)) as Partial<BatteryGapSummary>;
    if (!BATTERY_CATEGORIES.includes(parsed.category as BatteryCategory)) return null;
    if (parsed.consentVersion !== BATTERY_GAP_CONSENT_VERSION) return null;
    if (!parsed.statusCounts || typeof parsed.statusCounts !== "object") return null;
    const counts = {} as Record<GapStatus, number>;
    for (const status of STATUSES) {
      const n = parsed.statusCounts[status];
      if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 500) return null;
      counts[status] = n as number;
    }
    if (!Array.isArray(parsed.gapIds) || parsed.gapIds.length > 20) return null;
    const ids = parsed.gapIds.filter((id): id is string =>
      typeof id === "string" && /^[a-z0-9_:-]{1,32}$/i.test(id)
    );
    if (ids.length !== parsed.gapIds.length) return null;
    return {
      category: parsed.category as BatteryCategory,
      statusCounts: counts,
      gapIds: [...new Set(ids)].slice(0, 20),
      consentVersion: BATTERY_GAP_CONSENT_VERSION,
    };
  } catch {
    return null;
  }
}

/** Fixed copy only: no model call, raw customer figures, or inferred claims. */
export function buildBatteryGapFollowup(summary: BatteryGapSummary): BatteryGapEmail {
  const workspace = planById("dpp_readiness");
  const report = planById("battery_gap_report");
  const extra = planById("battery_gap_report_extra");
  const missing = summary.gapIds.length
    ? summary.gapIds.join(", ")
    : "No operator-owned gap identifiers were recorded in the submitted summary.";
  const lines = [
    "Hello,",
    "",
    "This is the one email you requested after using the AuthiChain free EU Battery Passport gap map.",
    "",
    `Battery category: ${CATEGORY_LABEL[summary.category]}`,
    `Items marked as supplied by you (not independently verified): ${summary.statusCounts.user_provided}`,
    `Items needing operator information: ${summary.statusCounts.needs_operator}`,
    `Restricted-access items: ${summary.statusCounts.not_public}`,
    `Items outside the Article 77 passport scope: ${summary.statusCounts.not_art77}`,
    `Gap identifiers to review: ${missing}`,
    "",
    "One practical next step: assign an evidence owner to each missing item and collect the source record (for example, a controlled specification, test record, supplier declaration, or lifecycle record) with its issuer and revision. Do not treat a figure entered in the browser tool as verified evidence.",
    "",
    `Review the existing Battery Passport scope and offers: ${BATTERY_GAP_URL}`,
    "For the written one-model report, reply with the model and responsible economic operator so the scope can be confirmed before checkout or any work begins.",
    "",
    `If you want a self-serve workspace, the ${workspace?.name ?? "EU DPP Workspace"} is a one-time $${workspace?.price ?? 299}: ${BATTERY_GAP_CHECKOUT_URL}`,
    `For a written one-model Battery Passport evidence-gap report, the existing offer is $${report?.price ?? 950}; each additional model is $${extra?.price ?? 350}.`,
    "",
    "These are readiness tools and reports only—not certification, a conformity assessment, legal advice, or an official Battery Passport. AuthiChain does not issue or register the official passport.",
    "",
    "This is the only email authorized by your request. No newsletter or further sequence will be sent.",
    "",
    "AuthiChain",
  ];
  return {
    subject: "Your requested EU Battery Passport gap summary",
    body: lines.join("\n"),
  };
}

export interface BatteryGapOptInRow {
  email: string;
  source?: string | null;
  product_interest?: string | null;
  message?: string | null;
  created_at?: string | null;
}

export interface BatteryGapDueFollowup {
  email: string;
  summary: BatteryGapSummary;
  createdAt: string;
}

export interface BatteryGapSelectOptions {
  now?: Date;
  minAgeHours?: number;
  maxAgeDays?: number;
  limit?: number;
}

/** Oldest-first, one per normalized address, time-bounded and suppression-aware. */
export function selectDueBatteryGapFollowups(
  rows: readonly BatteryGapOptInRow[],
  suppressedOrAlreadySent: ReadonlySet<string>,
  options: BatteryGapSelectOptions = {},
): BatteryGapDueFollowup[] {
  const now = (options.now ?? new Date()).getTime();
  const minAge = (options.minAgeHours ?? 4) * 3_600_000;
  const maxAge = (options.maxAgeDays ?? 14) * 86_400_000;
  const seen = new Set<string>();
  const due: BatteryGapDueFollowup[] = [];
  const ordered = [...rows].sort((a, b) =>
    String(a.created_at ?? "").localeCompare(String(b.created_at ?? ""))
  );
  for (const row of ordered) {
    if (row.source !== BATTERY_GAP_OPTIN_SOURCE) continue;
    if (row.product_interest !== BATTERY_GAP_OPTIN_INTEREST) continue;
    const email = (row.email ?? "").trim().toLowerCase();
    if (!email || seen.has(email) || suppressedOrAlreadySent.has(email)) continue;
    const summary = parseBatteryGapSummary(row.message);
    if (!summary) continue;
    const created = Date.parse(row.created_at ?? "");
    if (!Number.isFinite(created)) continue;
    const age = now - created;
    if (age < minAge || age > maxAge) continue;
    seen.add(email);
    due.push({ email, summary, createdAt: row.created_at as string });
    if (options.limit !== undefined && due.length >= options.limit) break;
  }
  return due;
}
