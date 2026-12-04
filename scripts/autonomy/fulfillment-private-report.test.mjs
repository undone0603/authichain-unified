import test from "node:test";
import assert from "node:assert/strict";
import { buildPrivateReport, renderSafeSummary } from "./fulfillment-private-report.mjs";

test("private report retains per-session classifications but never upgrades missing evidence", () => {
  const report = buildPrivateReport({
    checked: 1,
    entitlementGranted: 1,
    pending: 0,
    problems: [],
    orders: [{
      session: "cs_live_private_fixture",
      paid_at: "2026-12-04T12:00:00.000Z",
      livemode: true,
      status: "ENTITLEMENT_GRANTED",
      reason: "Payment, webhook and profile grant marker match",
      evidence: {
        payment: "PAYMENT_CONFIRMED",
        paymentReconciliation: "PAYMENT_RECONCILED",
        settlement: "UNVERIFIED",
        entitlement: "ENTITLEMENT_GRANTED",
        productAccess: "UNVERIFIED",
        fulfillment: "UNVERIFIED",
      },
    }],
  }, "2026-12-04T12:30:00.000Z");

  assert.equal(report.mode, "read-only-report-only");
  assert.equal(report.orders[0].session, "cs_live_private_fixture");
  assert.equal(report.orders[0].settlement, "UNVERIFIED");
  assert.equal(report.orders[0].productAccess, "UNVERIFIED");
  assert.equal(report.totals.settlementVerified, 0);
  assert.equal(report.totals.productAccessVerified, 0);
  assert.equal(report.safety.mutations, false);
});

test("public-safe summary excludes raw session IDs and customer-level detail", () => {
  const report = buildPrivateReport({
    checked: 1, entitlementGranted: 0, pending: 0,
    problems: [{ session: "cs_live_secret", reason: "private reason" }],
    orders: [{ session: "cs_live_secret", reason: "private reason", status: "RECONCILIATION_REQUIRED" }],
  });
  const summary = renderSafeSummary(report);
  assert.equal(summary.includes("cs_live_secret"), false);
  assert.equal(summary.includes("private reason"), false);
  assert.match(summary, /Issue\/payment\/entitlement mutations: none/);
  assert.match(summary, /Settlement independently verified: 0/);
  assert.match(summary, /Actual product access independently verified: 0/);
});

test("missing per-session evidence fails closed", () => {
  const report = buildPrivateReport({ orders: [{}], problems: [] });
  assert.equal(report.orders[0].payment, "UNVERIFIED");
  assert.equal(report.orders[0].settlement, "UNVERIFIED");
  assert.equal(report.orders[0].productAccess, "UNVERIFIED");
});
