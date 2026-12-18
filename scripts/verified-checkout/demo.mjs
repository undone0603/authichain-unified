import { generateKeyPairSync } from "node:crypto";
import { createVerifiedReceipt, verifyVerifiedReceipt } from "./receipt-core.mjs";

const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const privateKeyPem=privateKey.export({type:"pkcs8",format:"pem"});
const publicKeyPem=publicKey.export({type:"spki",format:"pem"});
const signer={keyId:"demo-merchant-key",privateKeyPem};
const receipt=createVerifiedReceipt({
 merchant:{merchantId:"demo-merchant",locationId:"demo-store"},
 order:{orderId:"demo-order-001",items:[{name:"Apple pie",quantity:1,unitPriceMinor:199,lineTotalMinor:199}],taxMinor:12,totalMinor:211,currency:"USD"},
 payment:{provider:"synthetic-payment-provider",reference:"synthetic-payment-ref",status:"settled",amountMinor:211,currency:"USD"},
 fulfillment:{status:"fulfilled",reportedAt:new Date().toISOString()},
 source:{system:"synthetic-pos",eventId:"synthetic-event-001"}
},signer);
const result=verifyVerifiedReceipt(receipt,{"demo-merchant-key":{merchantId:"demo-merchant",publicKeyPem,status:"verified"}});
console.log(JSON.stringify({receipt,result,warning:"Synthetic demonstration only. Ephemeral key is not a real merchant identity; no payment or fulfillment was independently verified."},null,2));
