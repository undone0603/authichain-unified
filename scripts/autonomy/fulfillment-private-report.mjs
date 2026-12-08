#!/usr/bin/env node
// Read-only report adapter. The uploaded artifact is AES-256-GCM encrypted;
// raw checkout identifiers never appear in logs, summaries, or artifact plaintext.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { normalizeFounderEmails, reconcileFullChain } from "./full-chain-reconciliation.mjs";

function reportKey(stripeReadKey) {
  if (!stripeReadKey) throw new Error("Encryption key material is missing");
  return createHash("sha256")
    .update("authichain-fulfillment-private-report-v1:")
    .update(stripeReadKey)
    .digest();
}

export function resolveFounderEmails(autonomyConfig, supplemental = "") {
  const canonical = autonomyConfig?.founder_emails;
  if (!Array.isArray(canonical) || canonical.length === 0) {
    throw new Error("canonical .github/autonomy.json founder_emails is required");
  }
  const additions = String(supplemental ?? "")
    .split(",").map(value => value.trim()).filter(Boolean);
  return normalizeFounderEmails([...canonical, ...additions]);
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

export function buildPrivateReport(result, generatedAt = result.generatedAt ?? new Date().toISOString()) {
  return {
    ...result, schemaVersion: 2, generatedAt, mode: "read-only-report-only",
    safety: { mutations: false, privateIdentifiersEncryptedInArtifact: true,
      stripeRequests: "GET only", supabaseRequests: "GET only", bankPayoutReconciled: false },
  };
}

export function renderSafeSummary(report) {
  const c = report.counts ?? {};
  const n = (status) => (report.orders ?? []).filter(x => x.classification === status).length;
  return [
    "### Full-chain revenue reconciliation — private report only", "",
    "- Checkout sessions examined: " + (report.checkoutSessions ?? []).length,
    "- Expired unpaid: " + (c.expiredUnpaid ?? 0),
    "- Open/pending: " + (c.openPending ?? 0),
    "- Complete unpaid/zero: " + (c.completeUnpaid ?? 0),
    "- Excluded test/internal: " + (c.excludedTestOrInternal ?? 0),
    "- Non-DPP paid sessions: " + (c.nonDppPaidPositive ?? 0),
    "- Paid DPP candidates: " + (c.paidDppCandidates ?? 0),
    "- Verified customer revenue: " + (report.verifiedCustomerRevenueCount ?? 0) + " sessions; " +
      (Object.entries(report.totalsByCurrency ?? {}).map(([currency, t]) =>
        currency.toUpperCase() + " " + t.grossCents + " cents").join(", ") || "none"),
    "- Paid but unfulfilled: " + n("PAID_UNFULFILLED"),
    "- Unresolved/refunded/disputed: " + (n("UNRESOLVED") + n("REFUNDED_OR_DISPUTED")),
    "- Stripe balance settlement verified: " + (report.orders ?? []).filter(x => x.settlement?.verified).length,
    "- Exact entitlement markers: " + (report.orders ?? []).filter(x => x.entitlement?.verified).length,
    "- Product access predicates met: " + (report.orders ?? []).filter(x => x.productAccess?.verified).length,
    "- Timestamped provisioning/activation: " + (report.orders ?? []).filter(x => x.delivery?.verified).length,
    "- Bank payout reconciliation: not performed",
    "- Payment/webhook/entitlement/product mutations: none", "",
    "Per-session identifiers and evidence are available only in the encrypted three-day Actions artifact.",
  ].join("\n");
}

async function main() {
  const stripeKey = process.env.STRIPE_FULFILLMENT_READ_KEY;
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const outputPath = process.env.FULFILLMENT_REPORT_PATH;
  if (!stripeKey) {
    throw new Error("STRIPE_FULFILLMENT_READ_KEY is required; STRIPE_SECRET_KEY is intentionally not accepted");
  }
  if (!supabaseUrl || !supabaseKey || !outputPath) {
    throw new Error("Required Supabase read credential or private report path is missing");
  }
  const autonomyConfig = JSON.parse(await readFile(
    new URL("../../.github/autonomy.json", import.meta.url), "utf8",
  ));
  const founderEmails = resolveFounderEmails(autonomyConfig, process.env.FOUNDER_EMAILS ?? "");
  const result = await reconcileFullChain({
    stripeKey, supabaseUrl, supabaseKey, founderEmails,
    days: Number(process.env.RECONCILIATION_LOOKBACK_DAYS ?? "30"),
  });
  const report = buildPrivateReport(result);
  await writeFile(outputPath, encryptPrivateReport(report, stripeKey), { mode: 0o600 });
  const summary = renderSafeSummary(report);
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFile } = await import("node:fs/promises");
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error("Private fulfillment report failed; inspect restricted runner diagnostics.");
    process.exitCode = 1;
  });
}
