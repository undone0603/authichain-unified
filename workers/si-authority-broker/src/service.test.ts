import test from "node:test";
import assert from "node:assert/strict";
import {
  actionDigest, dispatchConsumeSignablePayload, ed25519DidKey, ed25519Fingerprint,
  ownerSignableEnvelope, requestSignablePayload, signEd25519, verifyEd25519,
} from "./protocol.ts";
import { authorizeRequest, consumeDispatchRequest, recordDelegationRevocation, type AuthorityStore, type ReceiptInput } from "./service.ts";

async function keyPair() {
  const pair=await crypto.subtle.generateKey({name:"Ed25519"},true,["sign","verify"]);
  const pub=new Uint8Array(await crypto.subtle.exportKey("raw",pair.publicKey));
  const priv=new Uint8Array(await crypto.subtle.exportKey("pkcs8",pair.privateKey));
  return {publicKey:btoa(String.fromCharCode(...pub)),privateKey:btoa(String.fromCharCode(...priv)),publicCrypto:pair.publicKey,privateCrypto:pair.privateKey};
}
class MemoryStore implements AuthorityStore {
  revoked=new Set<string>(); consumed=new Set<string>(); dispatches=new Set<string>(); receipts:ReceiptInput[]=[];
  fail=false;
  async consumeAndRecord(input:ReceiptInput,jtis:string[]) {
    if(this.fail) throw new Error("store unavailable");
    if(jtis.some(j=>this.revoked.has(j))) {
      this.receipts.push({...input,decision:"DENY",reason:"delegation revoked"});
      return {status:"revoked" as const,receiptId:"revoked",receiptDigest:""};
    }
    if(this.consumed.has(input.nonceDigest)) return {status:"replay" as const,receiptId:"",receiptDigest:""};
    this.consumed.add(input.nonceDigest);
    this.receipts.push(input);
    return {status:"recorded" as const,receiptId:"receipt-1",receiptDigest:"sha256:"+"a".repeat(64)};
  }
  async appendRevocation(event:{delegationJti:string;ownerSubject:string;ownerKeyId:string;ownerSignature:string;revokedAt:string;reason:string;revocationDigest:string}):Promise<"recorded"|"exists"> {
    if(this.revoked.has(event.delegationJti)) return "exists";
    this.revoked.add(event.delegationJti); return "recorded";
  }
  async consumeDispatch(decision:any,agentSubject:string,nowIso:string):Promise<"consumed"|"replay"|"mismatch"> {
    if(decision.receipt_id!=="receipt-1"||agentSubject!=="did:example:agentz"||this.revoked.has(decision.delegation_jti)) return "mismatch";
    if(this.dispatches.has(decision.dispatch_id)) return "replay";
    this.dispatches.add(decision.dispatch_id); return "consumed";
  }
}
async function fixture() {
  const owner=await keyPair(),agent=await keyPair(),appraiser=await keyPair(),broker=await keyPair();
  const ownerIdentity={issuer:"https://authichain.com",subject:"did:example:owner",audience:"agentz",key_id:ed25519DidKey(owner.publicKey)};
  const agentIdentity={issuer:"https://authichain.com",subject:"did:example:agentz",audience:"agentz",key_id:ed25519DidKey(agent.publicKey)};
  const cfg={
    audience:"agentz",ownerSubject:ownerIdentity.subject,ownerIssuer:ownerIdentity.issuer,ownerKeyId:ownerIdentity.key_id,
    ownerPublicKey:owner.publicKey,ownerFingerprintPin:await ed25519Fingerprint(owner.publicKey),
    agentSubject:agentIdentity.subject,agentIssuer:agentIdentity.issuer,agentKeyId:agentIdentity.key_id,agentPublicKey:agent.publicKey,
    appraiserSubject:"did:example:independent-appraiser",appraiserKeyId:ed25519DidKey(appraiser.publicKey),appraiserPublicKey:appraiser.publicKey,
    brokerKeyId:ed25519DidKey(broker.publicKey),brokerPublicKey:broker.publicKey,brokerPrivateKey:broker.privateKey,
  };
  const now=Date.now(),issued=new Date(now-5000).toISOString(),expires=new Date(now+90000).toISOString();
  const task:any={
    schema_version:"1.0.0",task_id:"task-test-0001",objective:"Read-only isolated broker test",domain:"test",
    requesting_principal:ownerIdentity,executing_agent:agentIdentity,issued_at:issued,expires_at:expires,
    permitted_actions:[{operation:"test.read",target:"fixture",mode:"read"}],spend_limit_usd:0,payment_authorized:false,
    human_approval:{required:false,approval_scope:[]},evidence_requirements:[{claim:"fixture read",evidence_type:"source_record",minimum_sources:1}],
    output_contract:{format:"json",required_fields:[]},metadata:{standing_plan_scope:true,risk_level:"low"},
    delegation:{redelegation_allowed:false,chain:[{delegator:ownerIdentity,delegate:agentIdentity,
      scope:["test.read|fixture|read"],expires_at:expires,jti:"delegation-test-01"}]},
    replay_guard:{jti:"replay-test-0001",nonce:"nonce-value-that-is-long-enough",single_use:true},
    reasoning_plan_digest:"sha256:"+"b".repeat(64),
  };
  task.owner_signature={algorithm:"Ed25519",key_id:cfg.ownerKeyId,signature:await signEd25519(owner.privateCrypto,ownerSignableEnvelope(task)),signed_at:issued};
  const request:any={
    protocol_version:"1",request_id:"request-test-0001",audience:"authichain-si-broker",
    agent_identity:agentIdentity,issued_at:issued,expires_at:new Date(now+60000).toISOString(),
    task_envelope:task,action:{operation:"test.read",target:"fixture",mode:"read"},
    estimated_cost_usd:0,payment:false,
  };
  request.agent_signature=await signEd25519(agent.privateCrypto,requestSignablePayload(request));
  return {cfg,request,store:new MemoryStore(),brokerPublic:broker.publicCrypto,ownerPrivate:owner.privateCrypto,agentPrivate:agent.privateCrypto,agentPrivateB64:agent.privateKey};
}
test("authorizes a signed, delegated, zero-spend read and signs a bound decision",async()=>{
  const f=await fixture(),result=await authorizeRequest(f.request,f.cfg,f.store);
  assert.equal(result.decision.decision,"ALLOW");
  assert.equal(result.decision.action_digest,await actionDigest(f.request.action));
  assert.equal(result.decision.receipt_id,"receipt-1");
  assert.ok(result.decision.dispatch_id);
  assert.equal(await verifyEd25519(f.brokerPublic,{domain_separator:"authichain-si-broker-decision/1",decision:result.decision},result.signature),true);
  assert.equal(f.store.receipts.length,1);
});
test("rejects request mutation after AgentZ signs it",async()=>{
  const f=await fixture();f.request.action.target="different-target";
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store),/request signature invalid/);
});
test("rejects a changed task after owner signature",async()=>{
  const f=await fixture();f.request.task_envelope.objective="tampered";
  f.request.agent_signature=await signEd25519(f.agentPrivate,requestSignablePayload(f.request));
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store),/owner task signature invalid/);
});
test("rejects expired requests before touching authority store",async()=>{
  const f=await fixture();f.request.expires_at=new Date(Date.now()-1000).toISOString();
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store),/expired/);
  assert.equal(f.store.consumed.size,0);
});
test("rejects revoked delegation",async()=>{
  const f=await fixture();f.store.revoked.add("delegation-test-01");
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store),/revoked/);
  assert.equal(f.store.consumed.size,0);
});
test("rejects replay and concurrent duplicate authorization",async()=>{
  const f=await fixture();
  const results=await Promise.allSettled([authorizeRequest(f.request,f.cfg,f.store),authorizeRequest(f.request,f.cfg,f.store)]);
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
  assert.equal(results.filter(x=>x.status==="rejected").length,1);
});
test("fails closed when authority store is unavailable",async()=>{
  const f=await fixture();f.store.fail=true;
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store),/store unavailable/);
});
test("requires independent appraisal and approval for writes",async()=>{
  const f=await fixture();
  f.request.action={operation:"test.write",target:"fixture",mode:"write",request_digest:"sha256:"+"c".repeat(64)};
  f.request.task_envelope.permitted_actions=[{...f.request.action}];
  f.request.task_envelope.replay_guard.request_digest=f.request.action.request_digest;
  const task=f.request.task_envelope;
  task.owner_signature={algorithm:"Ed25519",key_id:f.cfg.ownerKeyId,
    signature:await signEd25519(f.ownerPrivate,ownerSignableEnvelope(task)),signed_at:task.issued_at};
  f.request.agent_signature=await signEd25519(f.agentPrivate,requestSignablePayload(f.request));
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store),/independent appraisal/);
});
test("rejects an appraiser root that aliases the owner for write actions",async()=>{
  const f=await fixture();
  f.request.action={operation:"test.write",target:"fixture",mode:"write",request_digest:"sha256:"+"c".repeat(64)};
  f.request.task_envelope.permitted_actions=[{...f.request.action}];
  f.request.task_envelope.replay_guard.request_digest=f.request.action.request_digest;
  f.request.task_envelope.owner_signature={algorithm:"Ed25519",key_id:f.cfg.ownerKeyId,
    signature:await signEd25519(f.ownerPrivate,ownerSignableEnvelope(f.request.task_envelope)),
    signed_at:f.request.task_envelope.issued_at};
  f.request.agent_signature=await signEd25519(f.agentPrivate,requestSignablePayload(f.request));
  f.cfg.appraiserKeyId=f.cfg.ownerKeyId;
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store),/not independent/);
});
test("allows a signed zero-spend read when appraiser service is not configured",async()=>{
  const f=await fixture();f.cfg.appraiserKeyId="";f.cfg.appraiserPublicKey="";f.cfg.appraiserSubject="";
  const result=await authorizeRequest(f.request,f.cfg,f.store);
  assert.equal(result.decision.decision,"ALLOW");
});

test("enforces global zero-spend even if a signed task requests a budget",async()=>{
  const f=await fixture();
  f.request.estimated_cost_usd=0.01;
  f.request.task_envelope.spend_limit_usd=1;
  f.request.task_envelope.owner_signature={algorithm:"Ed25519",key_id:f.cfg.ownerKeyId,
    signature:await signEd25519(f.ownerPrivate,ownerSignableEnvelope(f.request.task_envelope)),
    signed_at:f.request.task_envelope.issued_at};
  f.request.agent_signature=await signEd25519(f.agentPrivate,requestSignablePayload(f.request));
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store),/global zero-spend/);
  assert.equal(f.store.consumed.size,0);
});
test("rejects mutation disguised as read-only operation",async()=>{
  const f=await fixture();
  f.request.action={operation:"agentz.credentials.update",target:"linkedin",mode:"read"};
  f.request.task_envelope.permitted_actions=[{operation:"agentz.credentials.update",target:"linkedin",mode:"read"}];
  f.request.task_envelope.delegation.chain[0].scope=["agentz.credentials.update|linkedin|read"];
  f.request.task_envelope.owner_signature={algorithm:"Ed25519",key_id:f.cfg.ownerKeyId,
    signature:await signEd25519(f.ownerPrivate,ownerSignableEnvelope(f.request.task_envelope)),
    signed_at:f.request.task_envelope.issued_at};
  f.request.agent_signature=await signEd25519(f.agentPrivate,requestSignablePayload(f.request));
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store),/reviewed read-only vocabulary/);
});

test("requires and consumes a signed dispatch ID exactly once",async()=>{
  const f=await fixture();
  const authorized=await authorizeRequest(f.request,f.cfg,f.store);
  const consume:any={
    protocol_version:"1",audience:"authichain-si-broker",request_id:"consume-test-0001",
    agent_identity:f.request.agent_identity,issued_at:new Date().toISOString(),
    expires_at:new Date(Math.min(Date.parse(authorized.decision.expires_at),Date.now()+20000)).toISOString(),
    task_id:authorized.decision.task_id,action:f.request.action,
    decision:authorized.decision,decision_signature:authorized.signature,
  };
  consume.agent_signature=await signEd25519(f.agentPrivate,dispatchConsumeSignablePayload(consume));
  const ack=await consumeDispatchRequest(consume,f.cfg,f.store);
  assert.equal(ack.ack.dispatch_id,authorized.decision.dispatch_id);
  assert.equal(ack.ack.redemption_request_id,"consume-test-0001");
  assert.equal(ack.ack.agent_subject,f.cfg.agentSubject);
  assert.equal(await verifyEd25519(f.brokerPublic,{domain_separator:"authichain-si-broker-dispatch-ack/1",ack:ack.ack},ack.signature),true);
  const replay={...consume,request_id:"consume-test-0002"};
  replay.agent_signature=await signEd25519(f.agentPrivate,dispatchConsumeSignablePayload(replay));
  await assert.rejects(()=>consumeDispatchRequest(replay,f.cfg,f.store),/already consumed/);
});

test("accepts only owner-signed delegation revocations and returns signed receipt",async()=>{
  const f=await fixture(),revokedAt=new Date().toISOString();
  const event:any={protocol_version:"1",audience:"authichain-si-broker",
    owner_subject:f.cfg.ownerSubject,owner_key_id:f.cfg.ownerKeyId,
    delegation_jti:"delegation-revoke-01",reason:"owner revoked scope",revoked_at:revokedAt};
  const signable={domain_separator:"authichain-si-delegation-revocation/1",
    delegation_jti:event.delegation_jti,owner_subject:event.owner_subject,
    reason:event.reason,revoked_at:event.revoked_at};
  event.signature=await signEd25519(f.ownerPrivate,signable);
  const result=await recordDelegationRevocation(event,f.cfg,f.store);
  assert.equal(f.store.revoked.has(event.delegation_jti),true);
  assert.equal(await verifyEd25519(f.brokerPublic,{domain_separator:"authichain-si-revocation-ack/1",ack:result.ack},result.signature),true);
});
test("rejects revocation signed by an untrusted key",async()=>{
  const f=await fixture();
  const event:any={protocol_version:"1",audience:"authichain-si-broker",
    owner_subject:f.cfg.ownerSubject,owner_key_id:f.cfg.ownerKeyId,
    delegation_jti:"delegation-revoke-02",reason:"not owner signed",revoked_at:new Date().toISOString(),
    signature:"invalid"};
  await assert.rejects(()=>recordDelegationRevocation(event,f.cfg,f.store),/signature invalid/);
  assert.equal(f.store.revoked.has(event.delegation_jti),false);
});

test("rechecks revocation at dispatch redemption, not only at authorization",async()=>{
  const f=await fixture(),authorized=await authorizeRequest(f.request,f.cfg,f.store);
  f.store.revoked.add(authorized.decision.delegation_jti);
  const consume:any={protocol_version:"1",audience:"authichain-si-broker",request_id:"consume-revoked-0001",
    agent_identity:f.request.agent_identity,issued_at:new Date().toISOString(),
    expires_at:new Date(Math.min(Date.parse(authorized.decision.expires_at),Date.now()+20000)).toISOString(),
    task_id:authorized.decision.task_id,action:f.request.action,
    decision:authorized.decision,decision_signature:authorized.signature};
  consume.agent_signature=await signEd25519(f.agentPrivate,dispatchConsumeSignablePayload(consume));
  await assert.rejects(()=>consumeDispatchRequest(consume,f.cfg,f.store),/durable broker receipt/);
  assert.equal(f.store.dispatches.size,0);
});

test("rejects owner and AgentZ sharing the same cryptographic root",async()=>{
  const f=await fixture();
  const ownerIdentity=f.request.task_envelope.requesting_principal;
  f.cfg.agentSubject=ownerIdentity.subject;f.cfg.agentIssuer=ownerIdentity.issuer;
  f.cfg.agentKeyId=f.cfg.ownerKeyId;f.cfg.agentPublicKey=f.cfg.ownerPublicKey;
  f.request.agent_identity=ownerIdentity;f.request.task_envelope.executing_agent=ownerIdentity;
  f.request.task_envelope.delegation.chain=[];
  f.request.agent_signature=await signEd25519(f.ownerPrivate,requestSignablePayload(f.request));
  f.request.task_envelope.owner_signature={algorithm:"Ed25519",key_id:f.cfg.ownerKeyId,
    signature:await signEd25519(f.ownerPrivate,ownerSignableEnvelope(f.request.task_envelope)),
    signed_at:f.request.task_envelope.issued_at};
  f.request.agent_signature=await signEd25519(f.ownerPrivate,requestSignablePayload(f.request));
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store),/cryptographically distinct/);
});
test("rejects broker signing key reused as an execution key",async()=>{
  const f=await fixture();
  f.cfg.brokerKeyId=f.cfg.agentKeyId;f.cfg.brokerPublicKey=f.cfg.agentPublicKey;
  f.cfg.brokerPrivateKey=f.agentPrivateB64;
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store));
});

test("allows only explicitly scoped zero-spend Governor orchestration",async()=>{
  const f=await fixture();
  const action={operation:"agentz.launch_governor.orchestrate",target:"launch_governor",mode:"orchestrate"};
  f.request.action=action;
  f.request.task_envelope.permitted_actions=[action];
  f.request.task_envelope.metadata={standing_plan_scope:true};
  f.request.task_envelope.delegation.orchestration_allowed=true;
  f.request.task_envelope.delegation.chain[0].scope=["agentz.launch_governor.orchestrate|launch_governor|orchestrate"];
  f.request.task_envelope.owner_signature={algorithm:"Ed25519",key_id:f.cfg.ownerKeyId,
    signature:await signEd25519(f.ownerPrivate,ownerSignableEnvelope(f.request.task_envelope)),
    signed_at:f.request.task_envelope.issued_at};
  f.request.agent_signature=await signEd25519(f.agentPrivate,requestSignablePayload(f.request));
  const result=await authorizeRequest(f.request,f.cfg,f.store);
  assert.equal(result.decision.decision,"ALLOW");
});

test("holds unknown operations even when labeled read-only",async()=>{
  const f=await fixture();
  f.request.action={operation:"provider.invoke",target:"external",mode:"read"};
  f.request.task_envelope.permitted_actions=[{operation:"provider.invoke",target:"external",mode:"read"}];
  f.request.task_envelope.delegation.chain[0].scope=["provider.invoke|external|read"];
  f.request.task_envelope.owner_signature={algorithm:"Ed25519",key_id:f.cfg.ownerKeyId,
    signature:await signEd25519(f.ownerPrivate,ownerSignableEnvelope(f.request.task_envelope)),
    signed_at:f.request.task_envelope.issued_at};
  f.request.agent_signature=await signEd25519(f.agentPrivate,requestSignablePayload(f.request));
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store),/reviewed read-only vocabulary/);
});

test("rejects unsigned action parameters outside the exact action schema",async()=>{
  const f=await fixture();
  f.request.action={operation:"test.read",target:"fixture",mode:"read",query:"secret scope expansion"};
  f.request.task_envelope.permitted_actions=[{operation:"test.read",target:"fixture",mode:"read"}];
  f.request.task_envelope.owner_signature={algorithm:"Ed25519",key_id:f.cfg.ownerKeyId,
    signature:await signEd25519(f.ownerPrivate,ownerSignableEnvelope(f.request.task_envelope)),
    signed_at:f.request.task_envelope.issued_at};
  f.request.agent_signature=await signEd25519(f.agentPrivate,requestSignablePayload(f.request));
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store),/only operation, target, mode/);
});

test("requires independent appraisal for a read outside owner-signed low-risk standing scope",async()=>{
  const f=await fixture();
  f.request.task_envelope.metadata={risk_level:"high"};
  f.request.action={operation:"test.read",target:"fixture",mode:"read",request_digest:"sha256:"+"d".repeat(64)};
  f.request.task_envelope.permitted_actions=[{...f.request.action}];
  f.request.task_envelope.replay_guard.request_digest=f.request.action.request_digest;
  f.request.task_envelope.owner_signature={algorithm:"Ed25519",key_id:f.cfg.ownerKeyId,
    signature:await signEd25519(f.ownerPrivate,ownerSignableEnvelope(f.request.task_envelope)),
    signed_at:f.request.task_envelope.issued_at};
  f.request.agent_signature=await signEd25519(f.agentPrivate,requestSignablePayload(f.request));
  await assert.rejects(()=>authorizeRequest(f.request,f.cfg,f.store),/independent appraisal/);
  assert.equal(f.store.consumed.size,0);
});
