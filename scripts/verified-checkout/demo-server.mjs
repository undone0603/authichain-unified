import { createServer } from "node:http";
import { generateKeyPairSync } from "node:crypto";
import { createVerifiedReceipt, verifyVerifiedReceipt } from "./receipt-core.mjs";

const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT || 8787);
const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const privateKeyPem=privateKey.export({type:"pkcs8",format:"pem"});
const publicKeyPem=publicKey.export({type:"spki",format:"pem"});
const signer={keyId:"local-demo-merchant-key",privateKeyPem};
const registry={"local-demo-merchant-key":{merchantId:"local-demo-merchant",publicKeyPem,status:"verified"}};
const receipts=new Map(), idempotency=new Map();

function send(res,status,body) {
  res.writeHead(status,{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"});
  res.end(JSON.stringify(body));
}
async function readJson(req) {
  let body="";
  for await (const chunk of req) {
    body+=chunk;
    if (Buffer.byteLength(body)>65536) throw new Error("request_too_large");
  }
  return JSON.parse(body);
}
const server=createServer(async(req,res)=>{
  const url=new URL(req.url || "/", "http://127.0.0.1");
  if(req.method==="GET" && url.pathname==="/health") return send(res,200,{ok:true,mode:"synthetic_local_demo",production:false});
  if(req.method==="POST" && url.pathname==="/v1/checkout/receipts") {
    try {
      const input=await readJson(req);
      if(input?.merchant?.merchantId!=="local-demo-merchant") return send(res,403,{error:"demo_merchant_only"});
      const eventKey=input?.source?.system && input?.source?.eventId ? input.source.system+":"+input.source.eventId : "";
      if(!eventKey) return send(res,400,{error:"source_event_id_required"});
      if(idempotency.has(eventKey)) return send(res,409,{error:"duplicate_source_event",receiptId:idempotency.get(eventKey)});
      const receipt=createVerifiedReceipt(input,signer);
      receipts.set(receipt.payload.receiptId,receipt);
      idempotency.set(eventKey,receipt.payload.receiptId);
      return send(res,201,{receipt,result:verifyVerifiedReceipt(receipt,registry),demoWarning:"Synthetic merchant key and transaction only; no payment or fulfillment was independently verified."});
    } catch(error) {
      const message=String(error?.message || error);
      return send(res,message.includes("request_too_large")?413:400,{error:message});
    }
  }
  const match=url.pathname.match(/^\/v1\/receipts\/([A-Za-z0-9-]+)(?:\/(verify))?$/);
  if(req.method==="GET" && match) {
    const receipt=receipts.get(match[1]);
    if(!receipt) return send(res,404,{error:"receipt_not_found"});
    if(match[2]) return send(res,200,{receiptId:match[1],...verifyVerifiedReceipt(receipt,registry),demoWarning:"Local synthetic trust registry only."});
    return send(res,200,{receipt,demoWarning:"Local in-memory demo; do not use for real customer data."});
  }
  return send(res,404,{error:"not_found"});
});
server.listen(PORT,HOST,()=>console.log("AuthiChain synthetic receipt demo listening at http://"+HOST+":"+PORT));
process.on("SIGINT",()=>server.close(()=>process.exit(0)));
