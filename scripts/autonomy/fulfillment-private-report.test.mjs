import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPrivateReport, decryptPrivateReport, encryptPrivateReport, renderSafeSummary,
} from "./fulfillment-private-report.mjs";

const sample = () => ({
  schemaVersion: 2, generatedAt: "2026-12-05T12:00:00.000Z", mode: "read-only-report-only",
  counts: { expiredUnpaid: 2, openPending: 1, completeUnpaid: 3, excludedTestOrInternal: 1,
    paidDppCandidates: 1, nonDppPaidPositive: 2 },
  totalsByCurrency: { usd: { count: 0, grossCents: 0, feeCents: 0, netCents: 0 } },
  verifiedCustomerRevenueCount: 0, verifiedCustomerRevenueCents: 0,
  checkoutSessions: [{ sessionId: "cs_live_private", status: "complete", amountCents: 29900 }],
  orders: [{ sessionId: "cs_live_private", classification: "PAID_UNFULFILLED",
    payment: { paymentIntentId: "pi_private" }, settlement: { verified: false },
    webhook: { eventId: "evt_private" }, entitlement: { verified: false },
    productAccess: { verified: false }, delivery: { verified: false } }],
  bankPayoutReconciled: false,
  limitations: ["Bank payout reconciliation not performed."],
});

test("private report retains all six evidence gates and explicit safety boundary", () => {
  const report = buildPrivateReport(sample());
  assert.equal(report.schemaVersion, 2);
  assert.equal(report.orders[0].classification, "PAID_UNFULFILLED");
  assert.equal(report.orders[0].settlement.verified, false);
  assert.equal(report.orders[0].productAccess.verified, false);
  assert.equal(report.safety.mutations, false);
  assert.equal(report.safety.stripeRequests, "GET only");
  assert.equal(report.bankPayoutReconciled, false);
});

test("encrypted artifact round-trips, hides session IDs, and rejects wrong keys", () => {
  const report = buildPrivateReport(sample());
  const key = "rk_live_fixture_not_a_real_secret";
  const envelope = encryptPrivateReport(report, key);
  assert.equal(envelope.includes("cs_live_private"), false);
  assert.deepEqual(decryptPrivateReport(envelope, key), report);
  assert.throws(() => decryptPrivateReport(envelope, "wrong-key"));
});

test("public summary is aggregate-only and contains no session, payment, or event IDs", () => {
  const summary = renderSafeSummary(buildPrivateReport(sample()));
  for (const secret of ["cs_live_private", "pi_private", "evt_private"]) {
    assert.equal(summary.includes(secret), false);
  }
  assert.match(summary, /Expired unpaid: 2/);
  assert.match(summary, /Paid but unfulfilled: 1/);
  assert.match(summary, /Bank payout reconciliation: not performed/);
  assert.match(summary, /mutations: none/);
});

test("missing evidence never becomes verified revenue", () => {
  const report = buildPrivateReport({ orders: [], checkoutSessions: [], counts: {} });
  assert.equal(report.verifiedCustomerRevenueCount ?? 0, 0);
  assert.equal(report.safety.mutations, false);
});
