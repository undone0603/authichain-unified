import { createHash, sign, verify, randomUUID } from "node:crypto";

const CURRENCY = /^[A-Z]{3}$/;
const HASH = /^[a-f0-9]{64}$/;
const PAYMENT_STATES = new Set(["not_submitted","authorized","captured","settled","refunded","unknown"]);
const FULFILLMENT_STATES = new Set(["not_reported","merchant_reported","fulfilled","partially_fulfilled","cancelled","unknown"]);

export function canonicalJson(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}
const bytes = value => Buffer.from(canonicalJson(value), "utf8");
const sha256 = value => createHash("sha256").update(value).digest("hex");

function validatePayload(p) {
  const errors = [];
  const add = (ok, code) => { if (!ok) errors.push(code); };
  add(!!p && typeof p === "object" && !Array.isArray(p), "payload_object_required");
  if (!p || typeof p !== "object" || Array.isArray(p)) return errors;
  add(p.schema === "authichain-verified-receipt/v1", "unsupported_receipt_schema");
  add(typeof p.receiptId === "string" && p.receiptId.length >= 8, "receipt_id_required");
  add(typeof p.issuedAt === "string" && !Number.isNaN(Date.parse(p.issuedAt)), "issued_at_required");
  add(!!p.merchant && typeof p.merchant.merchantId === "string" && !!p.merchant.merchantId.trim(), "merchant_id_required");
  add(!!p.merchant && typeof p.merchant.locationId === "string" && !!p.merchant.locationId.trim(), "merchant_location_required");
  add(!!p.order && typeof p.order.orderId === "string" && !!p.order.orderId.trim(), "order_id_required");
  add(!!p.order && Array.isArray(p.order.items) && p.order.items.length > 0, "order_items_required");
  let subtotal = 0;
  if (p.order && Array.isArray(p.order.items)) {
    for (const item of p.order.items) {
      add(!!item && typeof item.name === "string" && !!item.name.trim(), "item_name_required");
      add(!!item && Number.isSafeInteger(item.quantity) && item.quantity > 0, "item_quantity_invalid");
      add(!!item && Number.isSafeInteger(item.unitPriceMinor) && item.unitPriceMinor >= 0, "unit_price_invalid");
      add(!!item && Number.isSafeInteger(item.lineTotalMinor) && item.lineTotalMinor >= 0, "line_total_invalid");
      if (item && Number.isSafeInteger(item.lineTotalMinor) && item.lineTotalMinor >= 0) subtotal += item.lineTotalMinor;\n      if (item && typeof item === "object") add(Object.keys(item).every(k => ["name","quantity","unitPriceMinor","lineTotalMinor"].includes(k)), "unexpected_item_field");
      if (item && Number.isSafeInteger(item.quantity) && Number.isSafeInteger(item.unitPriceMinor) && Number.isSafeInteger(item.lineTotalMinor)) {
        add(item.quantity * item.unitPriceMinor === item.lineTotalMinor, "item_arithmetic_mismatch");
      }
    }
  }
  add(!!p.order && Number.isSafeInteger(p.order.taxMinor) && p.order.taxMinor >= 0, "tax_invalid");
  add(!!p.order && Number.isSafeInteger(p.order.totalMinor) && p.order.totalMinor >= 0, "total_invalid");
  add(!!p.order && CURRENCY.test(p.order.currency || ""), "currency_invalid");
  if (p.order && Number.isSafeInteger(p.order.taxMinor) && Number.isSafeInteger(p.order.totalMinor)) {
    add(subtotal + p.order.taxMinor === p.order.totalMinor, "order_total_mismatch");
  }
  add(!!p.payment && typeof p.payment.provider === "string" && !!p.payment.provider.trim(), "payment_provider_required");
  add(!!p.payment && typeof p.payment.reference === "string" && !!p.payment.reference.trim(), "payment_reference_required");
  add(!!p.payment && PAYMENT_STATES.has(p.payment.status), "payment_status_invalid");
  add(!!p.payment && Number.isSafeInteger(p.payment.amountMinor) && p.payment.amountMinor >= 0, "payment_amount_invalid");
  add(!!p.payment && CURRENCY.test(p.payment.currency || ""), "payment_currency_invalid");
  if (p.payment && p.order) {
    add(p.payment.currency === p.order.currency, "payment_currency_mismatch");
    add(p.payment.amountMinor === p.order.totalMinor, "payment_amount_mismatch");
  }
  add(!!p.fulfillment && FULFILLMENT_STATES.has(p.fulfillment.status), "fulfillment_status_invalid");
  add(!!p.source && typeof p.source.system === "string" && !!p.source.system.trim(), "source_system_required");
  add(!!p.source && typeof p.source.eventId === "string" && !!p.source.eventId.trim(), "source_event_id_required");
  // Strict allowlists keep names, emails, card PANs and other customer PII out of v1.
  const allowed = ["schema","receiptId","issuedAt","merchant","order","payment","fulfillment","source","customerReferenceHash"];
  add(Object.keys(p).every(k => allowed.includes(k)), "unexpected_payload_field");
  if (p.customerReferenceHash !== undefined) add(typeof p.customerReferenceHash === "string" && HASH.test(p.customerReferenceHash), "customer_reference_must_be_sha256");
  if (p.merchant && typeof p.merchant === "object") add(Object.keys(p.merchant).every(k => ["merchantId","locationId"].includes(k)), "unexpected_merchant_field");
  if (p.order && typeof p.order === "object") add(Object.keys(p.order).every(k => ["orderId","items","taxMinor","totalMinor","currency"].includes(k)), "unexpected_order_field");
  if (p.payment && typeof p.payment === "object") add(Object.keys(p.payment).every(k => ["provider","reference","status","amountMinor","currency"].includes(k)), "unexpected_payment_field");
  if (p.fulfillment && typeof p.fulfillment === "object") add(Object.keys(p.fulfillment).every(k => ["status","reportedAt"].includes(k)), "unexpected_fulfillment_field");
  if (p.source && typeof p.source === "object") add(Object.keys(p.source).every(k => ["system","eventId"].includes(k)), "unexpected_source_field");
  return errors;
}

export function createVerifiedReceipt(input, merchantSigner) {
  if (!merchantSigner?.keyId || !merchantSigner?.privateKeyPem) throw new Error("merchant_signing_key_required");
  const payload = {
    ...input,
    schema: "authichain-verified-receipt/v1",
    receiptId: input.receiptId || randomUUID(),
    issuedAt: input.issuedAt || new Date().toISOString(),
  };
  const errors = validatePayload(payload);
  if (errors.length) throw new Error("invalid_receipt_payload:" + errors.join(","));
  const encoded = bytes(payload);
  return {
    schema: "authichain-signed-receipt/v1",
    payload,
    digest: sha256(encoded),
    signature: {
      algorithm: "Ed25519",
      keyId: merchantSigner.keyId,
      value: sign(null, encoded, merchantSigner.privateKeyPem).toString("base64url"),
    },
  };
}

/**
 * Verification checks integrity and a separately supplied merchant-key registry.
 * It never independently verifies payment settlement, item fulfillment, or appraisal.
 */
export function verifyVerifiedReceipt(receipt, trustedMerchantKeys = {}) {
  const errors = [];
  if (!receipt || receipt.schema !== "authichain-signed-receipt/v1" || !receipt.payload || !receipt.signature) {
    return { state:"invalid", errors:["signed_receipt_structure_invalid"], merchantIdentity:"not_verified", paymentEvidence:"not_supplied", fulfillmentEvidence:"not_supplied", appraisal:"pending", acceptanceGranted:false };
  }
  errors.push(...validatePayload(receipt.payload));
  const encoded = bytes(receipt.payload);
  const digest = sha256(encoded);
  if (receipt.digest !== digest) errors.push("receipt_digest_mismatch");
  if (receipt.signature.algorithm !== "Ed25519" || typeof receipt.signature.value !== "string") errors.push("signature_format_invalid");
  if (errors.length) return { state:"invalid", errors, digest, merchantIdentity:"not_verified", paymentClaim:receipt.payload.payment?.status ?? "unknown", paymentEvidence:"not_independently_verified", fulfillmentClaim:receipt.payload.fulfillment?.status ?? "unknown", fulfillmentEvidence:"not_independently_verified", appraisal:"pending", acceptanceGranted:false };

  const key = trustedMerchantKeys[receipt.signature.keyId];
  if (!key?.publicKeyPem) {
    return { state:"integrity_only", errors:["merchant_key_not_in_trust_registry"], digest, merchantIdentity:"unverified", paymentClaim:receipt.payload.payment.status, paymentEvidence:"not_independently_verified", fulfillmentClaim:receipt.payload.fulfillment.status, fulfillmentEvidence:"not_independently_verified", appraisal:"pending", acceptanceGranted:false };
  }
  let signatureValid = false;
  try { signatureValid = verify(null, encoded, key.publicKeyPem, Buffer.from(receipt.signature.value, "base64url")); } catch { signatureValid = false; }
  if (!signatureValid) errors.push("merchant_signature_invalid");
  if (key.merchantId !== receipt.payload.merchant.merchantId) errors.push("merchant_key_identity_mismatch");
  if (key.status !== "verified") errors.push(key.status === "revoked" ? "merchant_key_revoked" : "merchant_key_not_verified");
  const authenticated = signatureValid && key.merchantId === receipt.payload.merchant.merchantId && key.status === "verified";
  return {
    state: errors.length ? "integrity_only" : "merchant_authenticated",
    errors,
    digest,
    merchantIdentity: authenticated ? "authenticated_by_trusted_key" : "not_verified",
    paymentClaim: receipt.payload.payment.status,
    paymentEvidence: "not_independently_verified",
    fulfillmentClaim: receipt.payload.fulfillment.status,
    fulfillmentEvidence: "not_independently_verified",
    appraisal: "pending",
    acceptanceGranted: false,
  };
}
