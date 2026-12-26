import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OFFER, createOrder, acceptScope, attachCheckoutSession,
  confirmStripeSettlement, startEvaluation, deliverReport, acceptDelivery,
  publicOrderStatus,
} from './agentz-self-service-250-flow.mjs';

const principal = (subject='did:web:buyer.example') => ({
  verified: true, subject, issuer: 'https://identity.example',
  verificationEvidence: { independent: true, id: 'identity-proof-01' },
});
const acceptance = (buyerPrincipal=principal()) => ({
  buyerPrincipal, accepted: true, scopeVersion: OFFER.version,
  amount: 25000, currency: 'usd', acceptedAt: '2026-12-20T13:00:00Z',
});
const checkout = orderId => ({
  id: 'cs_test_123', mode: 'payment', amount_total: 25000,
  currency: 'usd', client_reference_id: orderId,
  metadata: { order_id: orderId }, payment_status: 'unpaid',
});
const paidWebhook = orderId => ({
  signatureVerified: true, verifiedAt: '2026-12-20T13:01:00Z',
  event: { type: 'checkout.session.completed', data: { object: {
    ...checkout(orderId), status: 'complete', payment_status: 'paid',
    payment_intent: 'pi_test_123',
  } } },
});
const report = 'sha256:' + 'a'.repeat(64);
function paidOrder() {
  const created = createOrder({ orderId: 'order_test_0001', serviceId: OFFER.serviceId, buyerPrincipal: principal() });
  const scoped = acceptScope(created.order, acceptance());
  const session = attachCheckoutSession(scoped.order, checkout(scoped.order.orderId));
  return confirmStripeSettlement(session.order, paidWebhook(session.order.orderId)).order;
}

test('creates a fixed $250 offer only for independently verified buyer principal', () => {
  assert.equal(createOrder({orderId:'order_test_0001',serviceId:OFFER.serviceId,buyerPrincipal:principal()}).order.amount,25000);
  assert.equal(createOrder({orderId:'order_test_0001',serviceId:OFFER.serviceId,buyerPrincipal:{...principal(),verificationEvidence:{independent:false,id:'x'}}}).reason,'buyer_principal_not_independently_verified');
});
test('rejects wrong service, malformed ID and scope version', () => {
  assert.equal(createOrder({orderId:'order_test_0001',serviceId:'other',buyerPrincipal:principal()}).reason,'unsupported_service');
  assert.equal(createOrder({orderId:'x',serviceId:OFFER.serviceId,buyerPrincipal:principal()}).reason,'invalid_order_id');
  assert.equal(createOrder({orderId:'order_test_0001',serviceId:OFFER.serviceId,buyerPrincipal:principal(),scopeVersion:'latest'}).reason,'unsupported_scope_version');
});
test('requires the same verified buyer to accept exact scope and price', () => {
  const o=createOrder({orderId:'order_test_0001',serviceId:OFFER.serviceId,buyerPrincipal:principal()}).order;
  assert.equal(acceptScope(o,{...acceptance(),buyerPrincipal:principal('did:web:other.example')}).reason,'acceptor_not_order_buyer');
  assert.equal(acceptScope(o,{...acceptance(),amount:1}).reason,'scope_acceptance_mismatch');
  assert.equal(acceptScope(o,acceptance()).order.status,'scope_accepted');
});
test('does not create checkout before scope acceptance', () => {
  const o=createOrder({orderId:'order_test_0001',serviceId:OFFER.serviceId,buyerPrincipal:principal()}).order;
  assert.equal(attachCheckoutSession(o,checkout(o.orderId)).reason,'scope_acceptance_required');
});
test('binds checkout to exact order, one-time amount and currency', () => {
  const o=acceptScope(createOrder({orderId:'order_test_0001',serviceId:OFFER.serviceId,buyerPrincipal:principal()}).order,acceptance()).order;
  assert.equal(attachCheckoutSession(o,{...checkout(o.orderId),amount_total:0}).reason,'checkout_session_terms_mismatch');
  assert.equal(attachCheckoutSession(o,{...checkout(o.orderId),metadata:{order_id:'other'}}).reason,'checkout_session_terms_mismatch');
  assert.equal(attachCheckoutSession(o,checkout(o.orderId)).order.status,'payment_pending');
});
test('rejects unsigned or mismatched Stripe completion evidence', () => {
  const o=attachCheckoutSession(acceptScope(createOrder({orderId:'order_test_0001',serviceId:OFFER.serviceId,buyerPrincipal:principal()}).order,acceptance()).order,checkout('order_test_0001')).order;
  assert.equal(confirmStripeSettlement(o,{...paidWebhook(o.orderId),signatureVerified:false}).reason,'verified_checkout_webhook_required');
  assert.equal(confirmStripeSettlement(o,{...paidWebhook(o.orderId),event:{...paidWebhook(o.orderId).event,data:{object:{...paidWebhook(o.orderId).event.data.object,amount_total:0}}}}).reason,'settlement_evidence_mismatch');
  assert.equal(confirmStripeSettlement(o,paidWebhook(o.orderId)).order.status,'paid');
});
test('blocks execution until verified settlement', () => {
  const o=createOrder({orderId:'order_test_0001',serviceId:OFFER.serviceId,buyerPrincipal:principal()}).order;
  assert.equal(startEvaluation(o,{executionId:'run-1'}).reason,'settled_payment_required');
  assert.equal(startEvaluation(paidOrder(),{executionId:'run-1'}).order.status,'in_progress');
});
test('requires evidence digest before report delivery', () => {
  const o=startEvaluation(paidOrder(),{executionId:'run-1'}).order;
  assert.equal(deliverReport(o,{artifactSha256:'not-a-hash'}).reason,'valid_report_sha256_required');
  assert.equal(deliverReport(o,{artifactSha256:report}).order.status,'delivered');
});
test('only the same verified buyer can accept the exact delivered artifact', () => {
  const o=deliverReport(startEvaluation(paidOrder(),{executionId:'run-1'}).order,{artifactSha256:report}).order;
  assert.equal(acceptDelivery(o,{...acceptance(),buyerPrincipal:principal('did:web:other.example'),artifactSha256:report}).reason,'acceptor_not_order_buyer');
  assert.equal(acceptDelivery(o,{...acceptance(),artifactSha256:'sha256:'+'b'.repeat(64)}).reason,'delivery_acceptance_mismatch');
  assert.equal(acceptDelivery(o,{...acceptance(),artifactSha256:report}).order.status,'buyer_accepted');
});
test('complete synthetic path reaches buyer_accepted without claiming real payment', () => {
  const created=createOrder({orderId:'order_test_0001',serviceId:OFFER.serviceId,buyerPrincipal:principal()});
  const scoped=acceptScope(created.order,acceptance());
  const session=attachCheckoutSession(scoped.order,checkout(scoped.order.orderId));
  const paid=confirmStripeSettlement(session.order,paidWebhook(session.order.orderId));
  const started=startEvaluation(paid.order,{executionId:'run-1'});
  const delivered=deliverReport(started.order,{artifactSha256:report});
  const accepted=acceptDelivery(delivered.order,{...acceptance(),artifactSha256:report});
  assert.equal(accepted.order.status,'buyer_accepted');
  assert.equal(publicOrderStatus(accepted.order).amount,25000);
  assert.equal(publicOrderStatus(accepted.order).eventTypes.length,7);
  assert.equal(accepted.order.events.some(e=>e.type==='payment_settled'),true);
});
test('status projection omits buyer identity, webhook payload and payment intent', () => {
  const o=paidOrder();
  const status=JSON.stringify(publicOrderStatus(o));
  assert.equal(status.includes('did:web:buyer.example'),false);
  assert.equal(status.includes('pi_test_123'),false);
});
