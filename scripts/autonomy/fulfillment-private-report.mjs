#!/usr/bin/env node
// Read-only report adapter. The uploaded artifact is AES-256-GCM encrypted;
// raw checkout identifiers never appear in logs, summaries, or artifact plaintext.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { checkFulfilment } from "./revenue-watch.mjs";

function reportKey(stripeReadKey) {
  if (!stripeReadKey) throw new Error("Encryption key material is missing");
  return createHash("sha256")
    .update("authichain-fulfillment-private-report-v1:")
    .update(stripeReadKey)
    .digest();
}

export function encryptPrivateReport(report, stripeReadKey) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", reportKey(stripeReadKey), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(report), "utf8"),
    cipher.final(),
  ]);
  return JSON.stringify({
    schemaVersion: 1,
    algorithm: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  }, null, 2) + "\n";
}

export function decryptPrivateReport(envelopeText, stripeReadKey) {
  const envelope = JSON.parse(envelopeText);
  if (envelope.schemaVersion !== 1 || envelope.algorithm !== "aes-256-gcm") {
    throw new Error("Unsupported encrypted report format");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    reportKey(stripeReadKey),
    Buffer.from(envelope.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
  return JSON.parse(plaintext);
}

export function buildPrivateReport(result, generatedAt = new Date().toISOString()) {
  const orders = (result.orders ?? []).map(order => ({
    session: order.session,
    paidAt: order.paid_at ?? null,
    livemode: order.livemode === true,
    status: order.status ?? "UNVERIFIED",
    reason: order.reason ?? "No classification reason supplied",
    payment: order.evidence?.payment ?? "UNVERIFIED",
    paymentReconciliation: order.evidence?.paymentReconciliation ?? "UNVERIFIED",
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
      rawIdentifiersEncryptedInArtifact: true,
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
    "Per-session classifications are stored only in the encrypted short-retention Actions artifact.",
  ].join("\\n");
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
  await writeFile(outputPath, encryptPrivateReport(report, stripeKey), { mode: 0o600 });
  const summary = renderSafeSummary(report);
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFile } = await import("node:fs/promises");
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + "\\n");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error("Private fulfillment report failed; inspect restricted runner diagnostics.");
    process.exitCode = 1;
  });
}
