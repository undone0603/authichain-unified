import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPrivateReport,
  decryptPrivateReport,
  encryptPrivateReport,
  renderSafeSummary,
} from "./fulfillment-private-report.mjs";

test("private report preserves per-session classifications without inventing settlement or access", () => {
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
        entitlement: "ENTITLEMENT_GRANTED",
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

test("encrypted artifact round-trips and does not expose session IDs", () => {
  const report = buildPrivateReport({
    checked: 1, entitlementGranted: 0, pending: 0, problems: [],
    orders: [{ session: "cs_live_sensitive", status: "RECONCILIATION_REQUIRED" }],
  });
  const key = "sk_test_fixture_key_not_a_real_secret";
  const envelope = encryptPrivateReport(report, key);
  assert.equal(envelope.includes("cs_live_sensitive"), false);
  assert.deepEqual(decryptPrivateReport(envelope, key), report);
  assert.throws(() => decryptPrivateReport(envelope, "wrong-key"));
});

test("public-safe summary excludes raw identifiers and customer-level detail", () => {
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
