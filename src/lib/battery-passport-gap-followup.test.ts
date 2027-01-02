import { describe, expect, it } from "vitest";
import { checkClaims } from "../../server/outreach/claims";
import {
  BATTERY_GAP_CONSENT_VERSION,
  BATTERY_GAP_OPTIN_INTEREST,
  BATTERY_GAP_OPTIN_SOURCE,
  buildBatteryGapFollowup,
  encodeBatteryGapSummary,
  parseBatteryGapSummary,
  selectDueBatteryGapFollowups,
  type BatteryGapOptInRow,
  type BatteryGapSummary,
} from "./battery-passport-gap-followup";

const NOW = new Date("2026-12-09T12:00:00Z");
const summary: BatteryGapSummary = {
  category: "lmt",
  statusCounts: { user_provided: 2, needs_operator: 4, not_public: 1, not_art77: 3 },
  gapIds: ["manufacturer_name", "carbon_footprint"],
  consentVersion: BATTERY_GAP_CONSENT_VERSION,
};
const row = (over: Partial<BatteryGapOptInRow> = {}): BatteryGapOptInRow => ({
  email: "buyer@example.com",
  source: BATTERY_GAP_OPTIN_SOURCE,
  product_interest: BATTERY_GAP_OPTIN_INTEREST,
  message: encodeBatteryGapSummary(summary),
  created_at: new Date(NOW.getTime() - 6 * 3_600_000).toISOString(),
  ...over,
});

describe("battery gap summary", () => {
  it("round-trips only the minimal versioned summary", () => {
    expect(parseBatteryGapSummary(encodeBatteryGapSummary(summary))).toEqual(summary);
  });
  it("rejects malformed, wrong-version, and unsafe summary payloads", () => {
    for (const bad of [
      null,
      "raw figures",
      "battery-passport-gap:v1:{}",
      "battery-passport-gap:v1:" + JSON.stringify({ ...summary, consentVersion: "old" }),
      "battery-passport-gap:v1:" + JSON.stringify({ ...summary, gapIds: ["<script>"] }),
    ]) expect(parseBatteryGapSummary(bad)).toBeNull();
  });
});

describe("fixed battery follow-up", () => {
  it("uses existing prices and accurate offer boundaries", () => {
    const email = buildBatteryGapFollowup(summary);
    expect(email.subject).toBe("Your requested EU Battery Passport gap summary");
    expect(email.body).toContain("$299");
    expect(email.body).toContain("$950");
    expect(email.body).toContain("$350");
    expect(email.body).toContain("https://authichain.com/battery-passport");
    expect(email.body).toContain("scope can be confirmed before checkout");
    expect(email.body).toContain("not certification");
    expect(email.body).toContain("only email");
    expect(email.body).not.toContain("manufacturer model name");
    expect(checkClaims(email.subject, email.body)).toEqual([]);
  });
  it("is deterministic", () => {
    expect(buildBatteryGapFollowup(summary)).toEqual(buildBatteryGapFollowup(summary));
  });
});

describe("due follow-up selection", () => {
  it("selects explicit, old-enough consent once", () => {
    expect(selectDueBatteryGapFollowups([row()], new Set(), { now: NOW })).toHaveLength(1);
  });
  it("skips wrong source, wrong consent marker, sent/suppressed, too new and stale", () => {
    expect(selectDueBatteryGapFollowups([row({ source: "other" })], new Set(), { now: NOW })).toEqual([]);
    expect(selectDueBatteryGapFollowups([row({ product_interest: "other" })], new Set(), { now: NOW })).toEqual([]);
    expect(selectDueBatteryGapFollowups([row()], new Set(["buyer@example.com"]), { now: NOW })).toEqual([]);
    expect(selectDueBatteryGapFollowups([row({ created_at: NOW.toISOString() })], new Set(), { now: NOW })).toEqual([]);
    expect(selectDueBatteryGapFollowups([row({ created_at: new Date(NOW.getTime() - 20 * 86_400_000).toISOString() })], new Set(), { now: NOW })).toEqual([]);
  });
  it("normalizes email and keeps one oldest row per address", () => {
    const rows = [row({ email: "Buyer@Example.com" }), row({ email: "buyer@example.com", created_at: new Date(NOW.getTime() - 5 * 3_600_000).toISOString() })];
    const due = selectDueBatteryGapFollowups(rows, new Set(), { now: NOW });
    expect(due).toHaveLength(1);
    expect(due[0].email).toBe("buyer@example.com");
  });
});
