import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createVerifiedReceipt, verifyVerifiedReceipt } from "./receipt-core.mjs";

const pair = generateKeyPairSync("ed25519");
const privateKeyPem = pair.privateKey.export({type:"pkcs8",format:"pem"});
const publicKeyPem = pair.publicKey.export({type:"spki",format:"pem"});
const signer = {keyId:"merchant-demo-key-1",privateKeyPem};
const registry = {"merchant-demo-key-1":{merchantId:"merchant-demo",publicKeyPem,status:"verified"}};
const input = () => ({
 merchant:{merchantId:"merchant-demo",locationId:"store-001"},
 order:{orderId:"order-1001",items:[{name:"Apple pie",quantity:1,unitPriceMinor:199,lineTotalMinor:199}],taxMinor:12,totalMinor:211,currency:"USD"},
 payment:{provider:"demo-processor",reference:"payment-ref-1001",status:"settled",amountMinor:211,currency:"USD"},
 fulfillment:{status:"fulfilled",reportedAt:"2026-12-15T22:00:00.000Z"},
 source:{system:"demo-pos",eventId:"evt-1001"}
});

test("merchant-signed receipt verifies against separately trusted merchant key",()=>{
 const r=createVerifiedReceipt(input(),signer), v=verifyVerifiedReceipt(r,registry);
 assert.equal(v.state,"merchant_authenticated");
 assert.equal(v.merchantIdentity,"authenticated_by_trusted_key");
 assert.equal(v.acceptanceGranted,false);
});
test("payload tampering invalidates digest and signature",()=>{
 const r=createVerifiedReceipt(input(),signer); r.payload.order.totalMinor=999;
 const v=verifyVerifiedReceipt(r,registry);
 assert.equal(v.state,"invalid"); assert.ok(v.errors.includes("receipt_digest_mismatch"));
});
test("unknown merchant key yields integrity-only, not merchant authentication",()=>{
 const r=createVerifiedReceipt(input(),signer), v=verifyVerifiedReceipt(r,{});
 assert.equal(v.state,"integrity_only"); assert.equal(v.merchantIdentity,"unverified");
});
test("trusted key bound to another merchant is rejected",()=>{
 const r=createVerifiedReceipt(input(),signer);
 const v=verifyVerifiedReceipt(r,{"merchant-demo-key-1":{...registry["merchant-demo-key-1"],merchantId:"different-merchant"}});
 assert.equal(v.merchantIdentity,"not_verified"); assert.ok(v.errors.includes("merchant_key_identity_mismatch"));
});
test("declared settled payment is never represented as independently verified",()=>{
 const r=createVerifiedReceipt(input(),signer), v=verifyVerifiedReceipt(r,registry);
 assert.equal(v.paymentClaim,"settled"); assert.equal(v.paymentEvidence,"not_independently_verified");
});
test("merchant fulfillment claim is not proof of delivery",()=>{
 const r=createVerifiedReceipt(input(),signer), v=verifyVerifiedReceipt(r,registry);
 assert.equal(v.fulfillmentClaim,"fulfilled"); assert.equal(v.fulfillmentEvidence,"not_independently_verified");
});
test("v1 rejects customer PII fields",()=>{
 const p=input(); p.customerEmail="person@example.com";
 assert.throws(()=>createVerifiedReceipt(p,signer),/unexpected_payload_field/);
});
test("inconsistent totals are rejected",()=>{
 const p=input(); p.order.totalMinor=212;
 assert.throws(()=>createVerifiedReceipt(p,signer),/order_total_mismatch/);
});
test("revoked merchant key cannot authenticate receipt",()=>{
 const r=createVerifiedReceipt(input(),signer);
 const v=verifyVerifiedReceipt(r,{"merchant-demo-key-1":{...registry["merchant-demo-key-1"],status:"revoked"}});
 assert.equal(v.merchantIdentity,"not_verified"); assert.ok(v.errors.includes("merchant_key_revoked"));
});
