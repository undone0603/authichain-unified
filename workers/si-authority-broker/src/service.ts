import {
  actionDigest, appraisalSignablePayload, type BrokerAction, type BrokerConfig, type BrokerDecision, BrokerDenied,
  type BrokerRequest, canonicalJson, dispatchConsumeSignablePayload, type DispatchAck, ed25519DidKey, type RevocationAck, ed25519Fingerprints, importEd25519Private, importEd25519Public,
  isObject, ownerSignableEnvelope, parseTime, POLICY_VERSION, PROTOCOL_VERSION,
  requestSignablePayload, sha256, signEd25519, verifyEd25519,
} from "./protocol.ts";

export type ReceiptInput = {
  requestId:string; taskId:string; delegationJti:string; nonceDigest:string;
  operation:string; target:string; mode:string; actionDigest:string;
  decision:"ALLOW"|"DENY"; reason:string; policyVersion:string; evaluatedAt:string;
  expiresAt:string; dispatchId:string|null; agentSubject:string;
};
export interface AuthorityStore {
  consumeAndRecord(input:ReceiptInput, revocationJtis:string[]):Promise<
    {status:"recorded"|"revoked"|"replay";receiptId:string;receiptDigest:string}
  >;
  consumeDispatch(decision:BrokerDecision,agentSubject:string,nowIso:string):Promise<"consumed"|"replay"|"mismatch">;
  appendRevocation(event:{delegationJti:string;ownerSubject:string;ownerKeyId:string;ownerSignature:string;revokedAt:string;reason:string;revocationDigest:string}):Promise<"recorded"|"exists">;
}
function str(v:unknown,n:string,max=2048):string {
  if(typeof v!=="string"||v.length<1||v.length>max) throw new BrokerDenied(n+" missing or invalid");
  return v;
}
function digest(v:unknown):v is string { return typeof v==="string"&&/^sha256:[a-fA-F0-9]{64}$/.test(v); }
function identity(v:unknown,p:{subject:string;issuer:string;audience:string;key_id:string}):boolean {
  return isObject(v)&&v.subject===p.subject&&v.issuer===p.issuer&&v.audience===p.audience&&v.key_id===p.key_id;
}
function schema(task:Record<string,unknown>):void {
  const req=["schema_version","task_id","objective","domain","requesting_principal","executing_agent",
    "issued_at","expires_at","permitted_actions","spend_limit_usd","payment_authorized",
    "human_approval","evidence_requirements","output_contract"];
  if(task.schema_version!=="1.0.0"||req.some(k=>!(k in task))) throw new BrokerDenied("task envelope schema incomplete");
  if(typeof task.task_id!=="string"||task.task_id.length<8||task.task_id.length>128||
    !Array.isArray(task.permitted_actions)||!task.permitted_actions.length||
    !Array.isArray(task.evidence_requirements)||!task.evidence_requirements.length||
    !isObject(task.human_approval)||!isObject(task.output_contract)||
    typeof task.spend_limit_usd!=="number"||!Number.isFinite(task.spend_limit_usd)||
    task.spend_limit_usd<0||typeof task.payment_authorized!=="boolean") throw new BrokerDenied("task envelope required fields invalid");
  if(parseTime(task.expires_at)<=parseTime(task.issued_at)) throw new BrokerDenied("task expiry must follow issue time");
}
function paymentAction(op:string,payment:boolean):boolean {
  return payment||["payment","charge","transfer","purchase","refund"].some(x=>op.toLowerCase().includes(x));
}
function readOnlyOperation(op:string):boolean {
  const name=op.toLowerCase();
  return /(?:^|[._-])(read|list|get|search|fetch|inspect|observe|snapshot|status|health|query|verify|analyze|analysis|score|preview|lookup|check|poll|discover|enumerate|count|compare|describe|show)$/.test(name)||
    /(?:^|[._-])(read|list|get|search|fetch|inspect|observe|snapshot|status|health|query|verify|analyze|lookup|check|poll|discover|enumerate|count|compare|describe|show|find)_[a-z0-9_]+$/.test(name)||
    /^find_[a-z0-9_]+$/.test(name);
}
function validateAction(action:unknown):asserts action is BrokerAction {
  if(!isObject(action)||Object.keys(action).some(k=>!["operation","target","mode","request_digest"].includes(k)))
    throw new BrokerDenied("action must contain only operation, target, mode, and optional request_digest");
  str(action.operation,"action.operation",256);str(action.target,"action.target",2048);str(action.mode,"action.mode",32);
  if(action.request_digest!==undefined&&!digest(action.request_digest)) throw new BrokerDenied("action request_digest must be SHA-256");
}
function sideEffectOperation(op:string):boolean {
  const parts=op.toLowerCase().split(/[._-]+/);
  return ["create","update","delete","write","execute","send","message","email","post","publish","dispatch","purchase",
    "payment","transfer","redeem","settle","settlement","submit","issue","revoke","credential","notary","notarize","approve",
    "authorize","launch","mutate","click","form","contract","sign","anchor","mint","burn","reward","social","run","book"]
    .some(token=>parts.includes(token));
}
export async function authorizeRequest(raw:unknown,cfg:BrokerConfig,store:AuthorityStore,now=Date.now()):
  Promise<{decision:BrokerDecision;signature:string;keyId:string}> {
  if(!isObject(raw)||new TextEncoder().encode(canonicalJson(raw)).length>65536)
    throw new BrokerDenied("request must be a JSON object no larger than 64 KiB",400);
  const req=raw as unknown as BrokerRequest;
  if(req.protocol_version!==PROTOCOL_VERSION||req.audience!=="authichain-si-broker")
    throw new BrokerDenied("protocol version or broker audience mismatch");
  const requestId=str(req.request_id,"request_id",128);
  if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(requestId)) throw new BrokerDenied("request_id format invalid");
  const reqIssued=parseTime(req.issued_at),reqExpires=parseTime(req.expires_at);
  if(reqIssued>now+30000||reqExpires<=now||reqExpires<=reqIssued||reqExpires-reqIssued>120000)
    throw new BrokerDenied("request expired, future-dated, or exceeds 120-second window");
  const task=req.task_envelope;
  if(!isObject(task)) throw new BrokerDenied("task envelope missing");
  schema(task);
  if(parseTime(task.issued_at)>now||parseTime(task.expires_at)<=now||
    parseTime(task.expires_at)-parseTime(task.issued_at)>24*60*60*1000)
    throw new BrokerDenied("task envelope is expired, future-dated, or exceeds the 24-hour authority window");
  const agentPin={subject:cfg.agentSubject,issuer:cfg.agentIssuer,audience:cfg.audience,key_id:cfg.agentKeyId};
  if(!identity(req.agent_identity,agentPin)||!identity(task.executing_agent,agentPin))
    throw new BrokerDenied("AgentZ identity is not the pinned execution principal");
  const [agentKey,ownerKey,brokerKey,brokerPublicKey]=await Promise.all([
    importEd25519Public(cfg.agentPublicKey),importEd25519Public(cfg.ownerPublicKey),
    importEd25519Private(cfg.brokerPrivateKey),importEd25519Public(cfg.brokerPublicKey),
  ]);
  const [ownerPrints,agentPrints,brokerPrints]=await Promise.all([
    ed25519Fingerprints(cfg.ownerPublicKey),ed25519Fingerprints(cfg.agentPublicKey),
    ed25519Fingerprints(cfg.brokerPublicKey)]);
  if(!ownerPrints.includes(cfg.ownerFingerprintPin)||ed25519DidKey(cfg.ownerPublicKey)!==cfg.ownerKeyId)
    throw new BrokerDenied("owner key does not match pinned fingerprint or did:key",503);
  if(ed25519DidKey(cfg.agentPublicKey)!==cfg.agentKeyId)
    throw new BrokerDenied("AgentZ public key does not match pinned did:key",503);
  if(cfg.ownerKeyId===cfg.agentKeyId||cfg.ownerSubject===cfg.agentSubject||
    ownerPrints.some(x=>agentPrints.includes(x)))
    throw new BrokerDenied("owner and AgentZ trust roots must be cryptographically distinct",503);
  if(ed25519DidKey(cfg.brokerPublicKey)!==cfg.brokerKeyId||
    cfg.brokerKeyId===cfg.ownerKeyId||cfg.brokerKeyId===cfg.agentKeyId||
    brokerPrints.some(x=>ownerPrints.includes(x)||agentPrints.includes(x))||
    !await verifyEd25519(brokerPublicKey,{domain_separator:"authichain-si-broker-key-pair-check/1"},await signEd25519(brokerKey,{domain_separator:"authichain-si-broker-key-pair-check/1"})))
    throw new BrokerDenied("broker signing key does not match pinned public key",503);
  if(!await verifyEd25519(agentKey,requestSignablePayload(raw),req.agent_signature))
    throw new BrokerDenied("AgentZ request signature invalid");
  const ownerProof=task.owner_signature;
  if(!isObject(ownerProof)||ownerProof.algorithm!=="Ed25519"||ownerProof.key_id!==cfg.ownerKeyId||
    !identity(task.requesting_principal,{subject:cfg.ownerSubject,issuer:cfg.ownerIssuer,audience:cfg.audience,key_id:cfg.ownerKeyId})||
    parseTime(ownerProof.signed_at)<parseTime(task.issued_at)||parseTime(ownerProof.signed_at)>=parseTime(task.expires_at)||
    !await verifyEd25519(ownerKey,ownerSignableEnvelope(task),String(ownerProof.signature??"")))
    throw new BrokerDenied("owner task signature invalid");
  const a=req.action;
  validateAction(a);
  const operation=a.operation,target=a.target,mode=a.mode;
  if(!["read","analyze","write","execute","orchestrate"].includes(mode)) throw new BrokerDenied("unsupported action mode");
  const aDigest=await actionDigest({operation,target,mode,request_digest:typeof a.request_digest==="string"?a.request_digest:undefined});
  for(const permittedAction of task.permitted_actions) validateAction(permittedAction);
  const permitted=(task.permitted_actions as unknown[]).filter(x=>isObject(x)&&x.operation===operation&&x.target===target&&x.mode===mode);
  if(permitted.length!==1) throw new BrokerDenied("action must match exactly one owner-permitted action");
  const standingReadScope=isObject(task.metadata)&&task.metadata.standing_plan_scope===true&&task.metadata.risk_level==="low"&&mode==="read";
  if(isObject(permitted[0])&&(permitted[0].request_digest!==undefined||a.request_digest!==undefined)&&
    !(standingReadScope&&permitted[0].request_digest===undefined)&&
    (!digest(permitted[0].request_digest)||permitted[0].request_digest!==a.request_digest))
    throw new BrokerDenied("action request digest differs from owner-permitted action");
  const high=mode==="write"||mode==="execute",payment=paymentAction(operation,req.payment===true);
  const appraisalRequired=high||payment||isObject(task.si_appraisal)||((mode==="read"||mode==="analyze")&&!standingReadScope);
  if(typeof req.payment!=="boolean"||typeof req.estimated_cost_usd!=="number"||
    !Number.isFinite(req.estimated_cost_usd)||req.estimated_cost_usd<0||
    req.estimated_cost_usd>Number(task.spend_limit_usd))
    throw new BrokerDenied("requested spend exceeds owner-signed limit");
  if(req.estimated_cost_usd!==0||req.payment===true||task.payment_authorized===true||Number(task.spend_limit_usd)!==0)
    throw new BrokerDenied("global zero-spend policy: paid or budgeted execution is not delegated");
  if((mode==="read"||mode==="analyze")&&(!readOnlyOperation(operation)||sideEffectOperation(operation)))
    throw new BrokerDenied("operation is not on the reviewed read-only vocabulary");
  if(payment&&(task.payment_authorized!==true||req.estimated_cost_usd<=0)) throw new BrokerDenied("payment is not explicitly authorized");
  if(mode==="orchestrate"&&(!isObject(task.delegation)||task.delegation.orchestration_allowed!==true||
    !isObject(task.metadata)||task.metadata.standing_plan_scope!==true||
    operation!=="agentz.launch_governor.orchestrate"||target!=="launch_governor"||
    req.estimated_cost_usd!==0||payment||task.payment_authorized===true||
    (task.human_approval as Record<string,unknown>).required===true))
    throw new BrokerDenied("orchestration restricted to delegated zero-spend coordination");
  const replay=task.replay_guard;
  if(!isObject(replay)||replay.single_use!==true||typeof replay.jti!=="string"||replay.jti.length<8||
    !((typeof replay.nonce==="string"&&replay.nonce.length>=16)||
      (typeof replay.idempotency_key==="string"&&replay.idempotency_key.length>=8)))
    throw new BrokerDenied("single-use replay guard with nonce required");
  if(appraisalRequired) {
    if(!digest(a.request_digest)||!digest(replay.request_digest)||a.request_digest!==replay.request_digest||
      !isObject(permitted[0])||permitted[0].request_digest!==a.request_digest)
      throw new BrokerDenied("consequential action request digest mismatch");
    if(!cfg.appraiserPublicKey||!cfg.appraiserKeyId||!cfg.appraiserSubject)
      throw new BrokerDenied("independent appraiser trust root unavailable",503);
    const [appraiserKey,appraiserPrints]=await Promise.all([
      importEd25519Public(cfg.appraiserPublicKey),ed25519Fingerprints(cfg.appraiserPublicKey)]);
    if(ed25519DidKey(cfg.appraiserPublicKey)!==cfg.appraiserKeyId||
      cfg.appraiserKeyId===cfg.ownerKeyId||cfg.appraiserKeyId===cfg.agentKeyId||cfg.appraiserKeyId===cfg.brokerKeyId||
      cfg.appraiserSubject===cfg.ownerSubject||cfg.appraiserSubject===cfg.agentSubject||
      appraiserPrints.some(x=>ownerPrints.includes(x)||agentPrints.includes(x)||brokerPrints.includes(x)))
      throw new BrokerDenied("appraiser trust root is not independent or key identifier mismatch",503);
    const appraisal=task.si_appraisal;
    if(!isObject(appraisal)||appraisal.key_id!==cfg.appraiserKeyId||appraisal.appraiser_subject!==cfg.appraiserSubject||
      appraisal.task_id!==task.task_id||appraisal.operation!==operation||appraisal.target!==target||
      appraisal.mode!==mode||appraisal.request_digest!==a.request_digest||
      appraisal.plan_digest!==task.reasoning_plan_digest||appraisal.verdict!=="APPROVED"||
      !Array.isArray(appraisal.evidence_refs)||!appraisal.evidence_refs.length)
      throw new BrokerDenied("independent appraisal does not bind exact action");
    const appraised=parseTime(appraisal.appraised_at);
    if(appraised<parseTime(task.issued_at)||appraised>=parseTime(task.expires_at)||appraised>now+30000||
      !await verifyEd25519(appraiserKey,appraisalSignablePayload(appraisal),String(appraisal.signature??"")))
      throw new BrokerDenied("independent appraisal signature or validity window invalid");
    const approval=task.human_approval as Record<string,unknown>;
    const scopes=Array.isArray(approval.approval_scope)?approval.approval_scope:[];
    const required=payment?"payment":mode==="write"?"data_mutation":"other";
    const explicitApprovalRequired=high||payment||(isObject(task.metadata)&&task.metadata.require_human_approval===true);
    if(explicitApprovalRequired&&(!req.approval_reference||approval.required!==true||
      approval.approval_reference!==req.approval_reference||!scopes.includes(required)))
      throw new BrokerDenied("explicit scoped human approval required");
  }
  const delegation=isObject(task.delegation)?task.delegation:{};
  const chain=Array.isArray(delegation.chain)?delegation.chain:[];
  if(chain.length>1) throw new BrokerDenied("multi-hop delegation HOLD: schema has no independently signed per-link grants");
  if(chain.length>16) throw new BrokerDenied("delegation chain invalid");
  let expected:unknown=task.requesting_principal;
  const revoked:string[]=[];
  const scope=operation+"|"+target+"|"+mode;
  for(const item of chain) {
    if(!isObject(item)||!identity(item.delegator,expected as {subject:string;issuer:string;audience:string;key_id:string})||
      !isObject(item.delegate)||!Array.isArray(item.scope)||!item.scope.includes(scope)||
      parseTime(item.expires_at)<=now||parseTime(item.expires_at)>parseTime(task.expires_at)||typeof item.jti!=="string"||item.jti.length<8||item.jti.length>128)
      throw new BrokerDenied("delegation expired, discontinuous, or outside exact scope");
    revoked.push(item.jti); expected=item.delegate;
  }
  if(req.agent_identity.subject!==(expected as Record<string,unknown>)?.subject)
    throw new BrokerDenied("delegation chain does not terminate at pinned AgentZ");
  if(!chain.length&&req.agent_identity.subject!==(task.requesting_principal as Record<string,unknown>)?.subject)
    throw new BrokerDenied("delegation chain required for cross-principal execution");
  const nonceDigest=await sha256(canonicalJson({task_id:task.task_id,jti:replay.jti,
    nonce:replay.nonce??replay.idempotency_key,action_digest:aDigest}));
  const delegationJti=chain.length?String((chain[chain.length-1] as Record<string,unknown>).jti):String(replay.jti);
  const evaluated=new Date(now).toISOString(),expiry=new Date(Math.min(reqExpires,parseTime(task.expires_at),now+30000)).toISOString();
  const dispatchId=crypto.randomUUID();
  const stored=await store.consumeAndRecord({
    requestId,taskId:String(task.task_id),delegationJti,nonceDigest,operation,target,mode,
    actionDigest:aDigest,decision:"ALLOW",reason:"all authority checks passed",policyVersion:POLICY_VERSION,
    evaluatedAt:evaluated,expiresAt:expiry,dispatchId,agentSubject:cfg.agentSubject,
  },revoked);
  if(stored.status==="revoked") throw new BrokerDenied("delegation revoked; no dispatch authorization issued");
  if(stored.status==="replay") throw new BrokerDenied("replayed task/action nonce rejected");
  const decision:BrokerDecision={
    protocol_version:PROTOCOL_VERSION,request_id:requestId,task_id:String(task.task_id),
    delegation_jti:delegationJti,nonce_digest:nonceDigest,operation,target,mode,action_digest:aDigest,
    decision_id:crypto.randomUUID(),decision:"ALLOW",reason:"all authority checks passed",
    policy_version:POLICY_VERSION,evaluated_at:evaluated,expires_at:expiry,dispatch_id:dispatchId,
    receipt_id:stored.receiptId,receipt_digest:stored.receiptDigest,
  };
  return {decision,signature:await signEd25519(brokerKey,{domain_separator:"authichain-si-broker-decision/1",decision}),keyId:cfg.brokerKeyId};
}


export async function consumeDispatchRequest(raw:unknown,cfg:BrokerConfig,store:AuthorityStore,now=Date.now()):
  Promise<{ack:DispatchAck;signature:string;keyId:string}> {
  if(!isObject(raw)||new TextEncoder().encode(canonicalJson(raw)).length>32768)
    throw new BrokerDenied("dispatch consume request must be JSON under 32 KiB",400);
  const req=raw as Record<string,unknown>;
  if(req.protocol_version!==PROTOCOL_VERSION||req.audience!=="authichain-si-broker")
    throw new BrokerDenied("dispatch consume protocol or audience mismatch");
  const redemptionRequestId=str(req.request_id,"request_id",128);
  if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(redemptionRequestId)) throw new BrokerDenied("dispatch redemption request_id format invalid");
  const issued=parseTime(req.issued_at),expires=parseTime(req.expires_at);
  if(issued>now+30000||expires<=now||expires<=issued||expires-issued>60000)
    throw new BrokerDenied("dispatch consume request expired or outside time window");
  const agentPin={subject:cfg.agentSubject,issuer:cfg.agentIssuer,audience:cfg.audience,key_id:cfg.agentKeyId};
  if(!identity(req.agent_identity,agentPin)||!isObject(req.decision))
    throw new BrokerDenied("dispatch consume AgentZ identity, action, or decision missing");
  validateAction(req.action);
  const [agentKey,brokerPublic,brokerPrivate,agentPrints,ownerPrints,brokerPrints]=await Promise.all([
    importEd25519Public(cfg.agentPublicKey),importEd25519Public(cfg.brokerPublicKey),
    importEd25519Private(cfg.brokerPrivateKey),ed25519Fingerprints(cfg.agentPublicKey),
    ed25519Fingerprints(cfg.ownerPublicKey),ed25519Fingerprints(cfg.brokerPublicKey)]);
  if(ed25519DidKey(cfg.agentPublicKey)!==cfg.agentKeyId||ed25519DidKey(cfg.brokerPublicKey)!==cfg.brokerKeyId||
    cfg.brokerKeyId===cfg.agentKeyId||cfg.brokerKeyId===cfg.ownerKeyId||cfg.agentKeyId===cfg.ownerKeyId||
    ownerPrints.some(x=>agentPrints.includes(x))||
    brokerPrints.some(x=>agentPrints.includes(x)||ownerPrints.includes(x))||
    !await verifyEd25519(brokerPublic,{domain_separator:"authichain-si-broker-key-pair-check/1"},
      await signEd25519(brokerPrivate,{domain_separator:"authichain-si-broker-key-pair-check/1"})))
    throw new BrokerDenied("broker signing key does not match pinned public key",503);
  const decision=req.decision as unknown as BrokerDecision;
  if(decision.protocol_version!==PROTOCOL_VERSION||decision.decision!=="ALLOW"||
    typeof decision.dispatch_id!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(decision.dispatch_id)||
    expires>parseTime(decision.expires_at)||parseTime(decision.expires_at)<=now||
    parseTime(decision.evaluated_at)<now-60000||parseTime(decision.evaluated_at)>now+30000||
    parseTime(decision.expires_at)-parseTime(decision.evaluated_at)>30000||typeof decision.receipt_id!=="string"||!decision.receipt_id||
    typeof decision.request_id!=="string"||typeof decision.task_id!=="string"||
    typeof decision.delegation_jti!=="string"||typeof decision.operation!=="string"||
    typeof decision.target!=="string"||typeof decision.mode!=="string"||
    !digest(decision.action_digest)||!digest(decision.nonce_digest)||!digest(decision.receipt_digest))
    throw new BrokerDenied("dispatch decision is invalid or expired");
  if(!await verifyEd25519(brokerPublic,{domain_separator:"authichain-si-broker-decision/1",decision},
    String(req.decision_signature??"")))
    throw new BrokerDenied("broker decision signature invalid");
  const consumeAction=req.action as unknown as BrokerAction;
  if(req.task_id!==decision.task_id||consumeAction.operation!==decision.operation||
    consumeAction.target!==decision.target||consumeAction.mode!==decision.mode||
    await actionDigest(consumeAction)!==decision.action_digest)
    throw new BrokerDenied("dispatch action does not match the signed authorization");
  if(!await verifyEd25519(agentKey,dispatchConsumeSignablePayload(raw),String(req.agent_signature??"")))
    throw new BrokerDenied("AgentZ dispatch consume signature invalid");
  const consumedAt=new Date(now).toISOString();
  const status=await store.consumeDispatch(decision,cfg.agentSubject,consumedAt);
  if(status==="replay") throw new BrokerDenied("dispatch ID already consumed");
  if(status==="mismatch") throw new BrokerDenied("dispatch decision does not match durable broker receipt");
  const ack:DispatchAck={
    protocol_version:PROTOCOL_VERSION,dispatch_id:decision.dispatch_id,request_id:decision.request_id,
    redemption_request_id:redemptionRequestId,agent_subject:cfg.agentSubject,
    receipt_id:decision.receipt_id,action_digest:decision.action_digest,consumed_at:consumedAt,
    expires_at:new Date(Math.min(parseTime(decision.expires_at),now+10000)).toISOString(),
  };
  return {ack,signature:await signEd25519(brokerPrivate,{domain_separator:"authichain-si-broker-dispatch-ack/1",ack}),keyId:cfg.brokerKeyId};
}


export async function recordDelegationRevocation(raw:unknown,cfg:BrokerConfig,store:AuthorityStore,now=Date.now()):
  Promise<{ack:RevocationAck;signature:string;keyId:string}> {
  if(!isObject(raw)||new TextEncoder().encode(canonicalJson(raw)).length>16384)
    throw new BrokerDenied("revocation request must be a JSON object under 16 KiB",400);
  const event=raw as Record<string,unknown>;
  if(event.protocol_version!==PROTOCOL_VERSION||event.audience!=="authichain-si-broker"||
    event.owner_subject!==cfg.ownerSubject||event.owner_key_id!==cfg.ownerKeyId)
    throw new BrokerDenied("revocation owner identity or protocol mismatch");
  const jti=str(event.delegation_jti,"delegation_jti",128),reason=str(event.reason,"reason",2000);
  if(jti.length<8) throw new BrokerDenied("delegation JTI is too short");
  const revokedAt=parseTime(event.revoked_at);
  if(revokedAt>now+30000) throw new BrokerDenied("revocation timestamp is future-dated");
  const [ownerKey,brokerPrivate,brokerPublic,ownerPrints,agentPrints,brokerPrints]=await Promise.all([
    importEd25519Public(cfg.ownerPublicKey),importEd25519Private(cfg.brokerPrivateKey),
    importEd25519Public(cfg.brokerPublicKey),ed25519Fingerprints(cfg.ownerPublicKey),
    ed25519Fingerprints(cfg.agentPublicKey),ed25519Fingerprints(cfg.brokerPublicKey)]);
  if(!ownerPrints.includes(cfg.ownerFingerprintPin)||ed25519DidKey(cfg.ownerPublicKey)!==cfg.ownerKeyId)
    throw new BrokerDenied("owner revocation key is not pinned",503);
  if(ed25519DidKey(cfg.brokerPublicKey)!==cfg.brokerKeyId||cfg.brokerKeyId===cfg.ownerKeyId||
    cfg.brokerKeyId===cfg.agentKeyId||brokerPrints.some(x=>ownerPrints.includes(x)||agentPrints.includes(x))||
    !await verifyEd25519(brokerPublic,{domain_separator:"authichain-si-broker-key-pair-check/1"},
      await signEd25519(brokerPrivate,{domain_separator:"authichain-si-broker-key-pair-check/1"})))
    throw new BrokerDenied("broker signing key is not independent or does not match its public key",503);
  const signable={domain_separator:"authichain-si-delegation-revocation/1",
    delegation_jti:jti,owner_subject:cfg.ownerSubject,reason,revoked_at:String(event.revoked_at)};
  if(!await verifyEd25519(ownerKey,signable,String(event.signature??"")))
    throw new BrokerDenied("owner revocation signature invalid");
  const revocationDigest=await sha256(canonicalJson(signable));
  const status=await store.appendRevocation({delegationJti:jti,ownerSubject:cfg.ownerSubject,
    ownerKeyId:cfg.ownerKeyId,ownerSignature:String(event.signature),revokedAt:String(event.revoked_at),
    reason,revocationDigest});
  if(status==="exists") throw new BrokerDenied("delegation already revoked",409);
  const ack:RevocationAck={delegation_jti:jti,owner_subject:cfg.ownerSubject,owner_key_id:cfg.ownerKeyId,
    revoked_at:String(event.revoked_at),revocation_digest:revocationDigest,recorded_at:new Date(now).toISOString()};
  return {ack,signature:await signEd25519(brokerPrivate,{domain_separator:"authichain-si-revocation-ack/1",ack}),keyId:cfg.brokerKeyId};
}
