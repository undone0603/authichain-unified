#!/usr/bin/env node
// Read-only report adapter. Raw checkout identifiers are written only to the
// short-retention Actions artifact; console and step summary contain aggregates.
import { writeFile } from "node:fs/promises";
import { checkFulfilment } from "./revenue-watch.mjs";

export function buildPrivateReport(result, generatedAt = new Date().toISOString()) {
  const orders = (result.orders ?? []).map(order => ({
    session: order.session,
    paidAt: order.paid_at ?? null,
    livemode: order.livemode === true,
    status: order.status ?? "UNVERIFIED",
    reason: order.reason ?? "No classification reason supplied",
    payment: order.evidence?.payment ?? "UNVERIFIED",
    paymentReconciliation: order.evidence?.paymentReconciliation ?? "UNVERIFIED",
    // The existing watchdog does not query Stripe balance transactions/payout
    // reconciliation or the live product authorization path.
    settlement: "UNVERIFIED",
    entitlement: order.evidence?.entitlement ?? "UNVERIFIED",
    productAccess: "UNVERIFIED",
    fulfillment: "UNVERIFIED",
    comparisonLimitations: [
      "No Stripe balance-transaction/payout-to-bank reconciliation was performed.",
      "A profile grant marker is not a live authorization check; product access was not queried.",
    ],
  }));
  return {
    schemaVersion: 1,
    generatedAt,
    mode: "read-only-report-only",
    totals: {
      checked: result.checked ?? orders.length,
      entitlementGranted: result.entitlementGranted ?? 0,
      pending: result.pending ?? 0,
      exceptions: result.problems?.length ?? 0,
      settlementVerified: 0,
      productAccessVerified: 0,
    },
    monitoring: result.monitoring ?? [],
    orders,
    safety: {
      mutations: false,
      rawIdentifiersInArtifactOnly: true,
      settlementAndProductAccessAreNotInferred: true,
    },
  };
}

export function renderSafeSummary(report) {
  const { totals } = report;
  return [
    "### Private fulfillment watchdog — report only",
    "",
    `- Paid checkouts examined: ${totals.checked}`,
    `- Entitlement grant markers: ${totals.entitlementGranted}`,
    `- Pending: ${totals.pending}`,
    `- Reconciliation exceptions: ${totals.exceptions}`,
    "- Settlement independently verified: 0 (not queried)",
    "- Actual product access independently verified: 0 (not queried)",
    "- Issue/payment/entitlement mutations: none",
    "",
    "Per-session identifiers and classifications are in the short-retention restricted Actions artifact.",
  ].join("\n");
}

async function main() {
  const stripeKey = process.env.STRIPE_READ_KEY || process.env.STRIPE_SECRET_KEY;
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const outputPath = process.env.FULFILLMENT_REPORT_PATH;
  if (!stripeKey || !supabaseUrl || !supabaseKey || !outputPath) {
    throw new Error("Required read credentials or private report path are missing");
  }
  const result = await checkFulfilment({
    stripeKey, supabaseUrl, supabaseKey,
    founderEmails: (process.env.FOUNDER_EMAILS ?? "").split(",").filter(Boolean),
  });
  const report = buildPrivateReport(result);
  await writeFile(outputPath, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  const summary = renderSafeSummary(report);
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFile } = await import("node:fs/promises");
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
  }
}

if (import.meta.url === new URL(process.argv[1], "file:").href) {
  main().catch(error => {
    // Do not print exception messages: upstream errors may contain sensitive data.
    console.error("Private fulfillment report failed; inspect restricted runner diagnostics.");
    process.exitCode = 1;
  });
}
