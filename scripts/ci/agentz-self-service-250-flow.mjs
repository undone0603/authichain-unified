/**
 * Reference state machine for AuthiChain's fixed $250 MCP/A2A review.
 * Pure, deterministic and offline. It models the gates; it does not call Stripe,
 * persist orders, authenticate principals, send A2A messages or execute reviews.
 * Production adapters must supply independently verified evidence at each boundary.
 */
export const OFFER = Object.freeze({
  serviceId: "mcp.a2a.review.250",
  version: "mcp-a2a-review-250-v1",
  amount: 25000,
  currency: "usd",
});

const SHA256 = /^sha256:[a-f0-9]{64}$/;
const copy = value => structuredClone(value);
const fail = reason => ({ ok: false, reason });

function verifiedPrincipal(value) {
  return value && value.verified === true &&
    typeof value.subject === "string" && value.subject.trim() &&
    typeof value.issuer === "string" && value.issuer.trim() &&
    value.verificationEvidence && value.verificationEvidence.independent === true &&
    typeof value.verificationEvidence.id === "string";
}

export function createOrder({ orderId, serviceId, buyerPrincipal, scopeVersion = OFFER.version }) {
  if (serviceId !== OFFER.serviceId) return fail("unsupported_service");
  if (typeof orderId !== "string" || !/^[A-Za-z0-9_-]{12,80}$/.test(orderId)) return fail("invalid_order_id");
  if (!verifiedPrincipal(buyerPrincipal)) return fail("buyer_principal_not_independently_verified");
  if (scopeVersion !== OFFER.version) return fail("unsupported_scope_version");
  return {
    ok: true,
    order: {
      orderId, serviceId, offerVersion: OFFER.version, scopeVersion,
      amount: OFFER.amount, currency: OFFER.currency,
      buyerSubject: buyerPrincipal.subject,
      status: "scope_proposed",
      scopeAcceptedAt: null, checkoutSessionId: null, paidAt: null,
      startedAt: null, reportSha256: null, buyerAcceptedAt: null,
      events: [{ type: "order_created", by: "authichain", status: "scope_proposed" }],
    },
  };
}

export function acceptScope(order, acceptance) {
  if (!order || order.status !== "scope_proposed") return fail("order_not_awaiting_scope_acceptance");
  if (!verifiedPrincipal(acceptance?.buyerPrincipal)) return fail("acceptor_not_independently_verified");
  if (acceptance.buyerPrincipal.subject !== order.buyerSubject) return fail("acceptor_not_order_buyer");
  if (acceptance.accepted !== true || acceptance.scopeVersion !== order.scopeVersion || acceptance.amount !== OFFER.amount || acceptance.currency !== OFFER.currency) return fail("scope_acceptance_mismatch");
  const next = copy(order);
  next.status = "scope_accepted";
  next.scopeAcceptedAt = acceptance.acceptedAt || "verified-event-time-required";
  next.events.push({ type: "scope_accepted", by: order.buyerSubject, scopeVersion: order.scopeVersion });
  return { ok: true, order: next };
}

export function attachCheckoutSession(order, session) {
  if (!order || order.status !== "scope_accepted") return fail("scope_acceptance_required");
  if (!session || typeof session.id !== "string" || !session.id.startsWith("cs_")) return fail("invalid_checkout_session");
  if (session.mode !== "payment" || session.amount_total !== OFFER.amount || session.currency !== OFFER.currency || session.client_reference_id !== order.orderId || session.metadata?.order_id !== order.orderId || session.payment_status !== "unpaid") return fail("checkout_session_terms_mismatch");
  const next = copy(order);
  next.status = "payment_pending";
  next.checkoutSessionId = session.id;
  next.events.push({ type: "checkout_session_created", checkoutSessionId: session.id, amount: OFFER.amount, currency: OFFER.currency });
  return { ok: true, order: next };
}

export function confirmStripeSettlement(order, verifiedWebhook) {
  if (!order || order.status !== "payment_pending") return fail("order_not_payment_pending");
  if (verifiedWebhook?.signatureVerified !== true || verifiedWebhook?.event?.type !== "checkout.session.completed") return fail("verified_checkout_webhook_required");
  const session = verifiedWebhook.event.data?.object;
  if (!session || session.id !== order.checkoutSessionId || session.metadata?.order_id !== order.orderId || session.payment_status !== "paid" || session.status !== "complete" || session.amount_total !== OFFER.amount || session.currency !== OFFER.currency || typeof session.payment_intent !== "string" || !session.payment_intent.startsWith("pi_")) return fail("settlement_evidence_mismatch");
  const next = copy(order);
  next.status = "paid";
  next.paidAt = verifiedWebhook.verifiedAt || "verified-event-time-required";
  next.events.push({ type: "payment_settled", checkoutSessionId: session.id, paymentIntentId: session.payment_intent, amount: OFFER.amount, currency: OFFER.currency });
  return { ok: true, order: next };
}

export function startEvaluation(order, { executionId, startedAt } = {}) {
  if (!order || order.status !== "paid") return fail("settled_payment_required");
  if (typeof executionId !== "string" || !executionId.trim()) return fail("execution_id_required");
  const next = copy(order);
  next.status = "in_progress";
  next.startedAt = startedAt || "verified-event-time-required";
  next.events.push({ type: "evaluation_started", executionId });
  return { ok: true, order: next };
}

export function deliverReport(order, { artifactSha256, deliveredAt } = {}) {
  if (!order || order.status !== "in_progress") return fail("evaluation_not_in_progress");
  if (typeof artifactSha256 !== "string" || !SHA256.test(artifactSha256)) return fail("valid_report_sha256_required");
  const next = copy(order);
  next.status = "delivered";
  next.reportSha256 = artifactSha256;
  next.events.push({ type: "report_delivered", artifactSha256, deliveredAt: deliveredAt || "verified-event-time-required" });
  return { ok: true, order: next };
}

export function acceptDelivery(order, acceptance) {
  if (!order || order.status !== "delivered") return fail("report_not_delivered");
  if (!verifiedPrincipal(acceptance?.buyerPrincipal)) return fail("acceptor_not_independently_verified");
  if (acceptance.buyerPrincipal.subject !== order.buyerSubject) return fail("acceptor_not_order_buyer");
  if (acceptance.accepted !== true || acceptance.artifactSha256 !== order.reportSha256) return fail("delivery_acceptance_mismatch");
  const next = copy(order);
  next.status = "buyer_accepted";
  next.buyerAcceptedAt = acceptance.acceptedAt || "verified-event-time-required";
  next.events.push({ type: "delivery_accepted", by: order.buyerSubject, artifactSha256: order.reportSha256 });
  return { ok: true, order: next };
}

export function publicOrderStatus(order) {
  if (!order) return null;
  return {
    orderId: order.orderId,
    serviceId: order.serviceId,
    offerVersion: order.offerVersion,
    amount: order.amount,
    currency: order.currency,
    status: order.status,
    reportSha256: order.reportSha256,
    eventTypes: order.events.map(event => event.type),
  };
}
