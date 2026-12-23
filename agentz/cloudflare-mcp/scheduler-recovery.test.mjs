import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { enqueue, runQueue, recoverLeases, expirePending } from "./memory.mjs";

const schema = `
CREATE TABLE agentz_tasks (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('public_probe')),
 target TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 50 CHECK(priority BETWEEN 0 AND 100),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','succeeded','failed')),
 attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, next_run_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_error TEXT
);
CREATE INDEX idx_agentz_tasks_queue ON agentz_tasks(status,next_run_at,priority DESC);
CREATE TABLE agentz_task_events (id INTEGER PRIMARY KEY AUTOINCREMENT,task_id TEXT NOT NULL,event_type TEXT NOT NULL,outcome TEXT NOT NULL,evidence_url TEXT,detail TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(task_id) REFERENCES agentz_tasks(id));
CREATE TABLE agentz_learnings (id INTEGER PRIMARY KEY AUTOINCREMENT,task_kind TEXT NOT NULL,fingerprint TEXT NOT NULL,outcome TEXT NOT NULL CHECK(outcome IN ('success','failure')),strategy TEXT NOT NULL,observation TEXT NOT NULL,source_event_id INTEGER NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(task_kind,fingerprint,outcome,strategy,source_event_id),FOREIGN KEY(source_event_id) REFERENCES agentz_task_events(id));
`;
class FakeD1 {
 constructor(){this.db = new DatabaseSync(':memory:');this.db.exec('PRAGMA foreign_keys=ON;'+schema);
  for(const migration of ['0002_lease_recovery.sql','0003_scheduler_recovery.sql','0004_authenticated_probe_grants.sql'])
   this.db.exec(readFileSync(new URL('./migrations/'+migration,import.meta.url),'utf8'));
 }
 prepare(sql){const db=this.db;return {bind(...args){const exec=(which)=>db.prepare(sql)[which](...args);return {run:async()=>({meta:{changes:exec('run').changes}}),first:async()=>exec('get')??null,all:async()=>({results:exec('all')})};}};}
 async batch(statements){this.db.exec('BEGIN');try{let r=[];for(const statement of statements){r.push(await statement.run());}this.db.exec('COMMIT');return r;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 rows(sql){return this.db.prepare(sql).all().map(row => ({...row}));}
}
const target='https://github.com/undone0603/authichain-unified/pull/2534';
const BROKER_TARGET='github:undone0603/authichain-unified';
const OP='github.read_public_probe';
const MODE='read';
const SUBJECT='did:key:agentz-test';
const AUDIENCE='authichain-si-broker';
const MIN=60000;
const b64=(bytes)=>{let s='';for(const b of bytes)s+=String.fromCharCode(b);return btoa(s);};
const b64url=(bytes)=>b64(bytes).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
const decode=(part)=>JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-part.length%4)%4)),c=>c.charCodeAt(0))));
const canonical=(value)=>{
 if(value===null||typeof value!=='object')return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
};
const digest=async(value)=>{
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(value)));
 return 'sha256:'+Array.from(new Uint8Array(bytes)).map(b=>b.toString(16).padStart(2,'0')).join('');
};
async function signed(payload,key){
 const h=b64url(new TextEncoder().encode(canonical({alg:'EdDSA',typ:'JWT'})));
 const p=b64url(new TextEncoder().encode(canonical(payload)));
 const input=h+'.'+p;
 const sig=await crypto.subtle.sign({name:'Ed25519'},key,new TextEncoder().encode(input));
 return input+'.'+b64url(new Uint8Array(sig));
}
const opaque=(payload)=>'e30.'+b64url(new TextEncoder().encode(canonical(payload)))+'.AA';
async function setup(){
 const db=new FakeD1();
 const agent=await crypto.subtle.generateKey({name:'Ed25519'},true,['sign','verify']);
 const broker=await crypto.subtle.generateKey({name:'Ed25519'},true,['sign','verify']);
 const agentPrivate=b64(new Uint8Array(await crypto.subtle.exportKey('pkcs8',agent.privateKey)));
 const agentPublic=b64(new Uint8Array(await crypto.subtle.exportKey('raw',agent.publicKey)));
 const brokerPublic=b64(new Uint8Array(await crypto.subtle.exportKey('raw',broker.publicKey)));
 const env={AGENTZ_DB:db,SI_BROKER_URL:'https://broker.test',SI_BROKER_SERVICE_TOKEN:'unit-broker-token',
  SI_BROKER_PUBLIC_KEY_ED25519_B64:brokerPublic,AGENTZ_AGENT_PRIVATE_KEY_ED25519_PKCS8_B64:agentPrivate,
  AGENTZ_AGENT_SUBJECT:SUBJECT,AGENTZ_AGENT_AUDIENCE:AUDIENCE};
 const brokerFetch=async(url,init={})=>{
  const u=String(url);
  if(u.endsWith('/v1/authorize')){
   assert.equal(init.headers.authorization,'Bearer unit-broker-token');
   const body=JSON.parse(init.body);
   const parts=body.agent_request_jws.split('.');
   const claims=decode(parts[1]);
   const valid=await crypto.subtle.verify({name:'Ed25519'},agent.publicKey,
    Uint8Array.from(atob(parts[2].replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-parts[2].length%4)%4)),c=>c.charCodeAt(0)),
    new TextEncoder().encode(parts[0]+'.'+parts[1]));
   assert.equal(valid,true,'AgentZ request must be signed by the attested key');
   assert.equal(claims.sub,SUBJECT);assert.equal(claims.aud,AUDIENCE);
   assert.equal(claims.operation,OP);assert.equal(claims.target,BROKER_TARGET);assert.equal(claims.mode,MODE);
   assert.equal(body.owner_envelope_jws.length>20,true);assert.equal(body.delegation_jws.length>20,true);
   const grant={typ:'si-execution-grant',receipt_id:'receipt-'+claims.task_id,task_id:claims.task_id,
    authorization_jti:claims.jti,action_digest:claims.action_digest,request_digest:claims.request_digest,
    operation:claims.operation,target:claims.target,mode:claims.mode,plan_digest:claims.plan_digest,
    policy_version:'test-policy/1',expires_at:new Date(Date.now()+60000).toISOString()};
   return new Response(JSON.stringify({allowed:true,gate_status:'AUTHORIZED_FOR_SINGLE_DISPATCH',
    grant_jws:await signed(grant,broker.privateKey)}),{status:200});
  }
  if(u.endsWith('/v1/complete')){
   const body=JSON.parse(init.body);const parts=body.grant_jws.split('.');const grant=decode(parts[1]);
   const receipt={...grant,typ:'si-execution-receipt',status:body.status,result_digest:body.result_digest,
    result_semantics:'agent_reported_not_independently_verified',completed_at:new Date().toISOString()};
   return new Response(JSON.stringify({completed:true,receipt_jws:await signed(receipt,broker.privateKey)}),{status:200});
  }
  if(u.startsWith('https://github.com/'))return new Response(null,{status:200});
  throw Error('unexpected URL '+u);
 };
 return {env,brokerFetch,db};
}
function signedArgs(id=crypto.randomUUID()){
 const envelope={schema_version:'2.0.0',task_id:id,
  replay_guard:{jti:'task-jti-'+id,nonce:'task-nonce-'+id,single_use:true},
  delegation_jti:'standing-delegation-1',
  requesting_principal:{subject:'did:key:owner',audience:AUDIENCE},
  executing_agent:{subject:SUBJECT,audience:AUDIENCE},
  permitted_actions:[{operation:OP,target:BROKER_TARGET,mode:MODE}],spend_limit_usd:0,
  payment_authorized:false,human_approval:{required:false}};
 const delegation={schema_version:'authichain-si-standing-delegation/1',jti:'standing-delegation-1',
  delegate:{subject:SUBJECT},scope:[OP+'|'+BROKER_TARGET+'|'+MODE],spend_limit_usd:0};
 return {target,owner_envelope_jws:opaque(envelope),delegation_jws:opaque(delegation),
  agent_attestation_jws:opaque({iss:'authichain-owner',sub:SUBJECT,aud:AUDIENCE}),idempotency_key:id};
}

test('enqueue refuses scheduling until broker and AgentZ signing configuration exists',async()=>{
 const {env}=await setup();delete env.SI_BROKER_PUBLIC_KEY_ED25519_B64;
 await assert.rejects(enqueue(env,signedArgs()),/authenticated SI broker scheduling is not configured/);
});
test('enqueue requires owner task grant, standing delegation, and AgentZ attestation',async()=>{
 const {env}=await setup();
 await assert.rejects(enqueue(env,{target}),/JWS are required/);
});
test('repeated scheduling of the same signed task grant is idempotent',async()=>{
 const {env}=await setup();const args=signedArgs();
 const first=await enqueue(env,args);const second=await enqueue(env,args);
 assert.equal(first.id,second.id);assert.equal(first.deduplicated,false);assert.equal(second.deduplicated,true);
 await assert.rejects(enqueue(env,{...args,priority:99}),/different authorization or priority/);
});
test('scheduled probe reaches GitHub only after signed broker authorization and verifies completion receipt',async()=>{
 const {env,brokerFetch,db}=await setup();
 const args=signedArgs();const queued=await enqueue(env,args);
 assert.equal(queued.authenticated,true);
 const r=await runQueue(env,3,{fetch:brokerFetch});
 assert.equal(r.processed,1);
 const [row]=db.rows('SELECT status,last_error FROM agentz_tasks');
 assert.equal(row.status,'succeeded');assert.equal(row.last_error,null);
 const [event]=db.rows('SELECT outcome,detail FROM agentz_task_events');
 assert.equal(event.outcome,'success');assert.match(event.detail,/signed receipt verified/);
});
test('missing broker configuration fails closed without contacting GitHub',async()=>{
 const {env,db}=await setup();await enqueue(env,signedArgs());
 delete env.SI_BROKER_SERVICE_TOKEN;let githubCalls=0;
 const fetcher=async url=>{if(String(url).startsWith('https://github.com/'))githubCalls++;throw Error('broker unavailable');};
 const r=await runQueue(env,1,{fetch:fetcher});
 assert.equal(r.processed,1);assert.equal(githubCalls,0);
 assert.equal(db.rows('SELECT status FROM agentz_tasks')[0].status,'failed');
});
test('broker denial never invokes the bounded probe',async()=>{
 const {env,db}=await setup();await enqueue(env,signedArgs());let githubCalls=0;
 const fetcher=async url=>{if(String(url).endsWith('/v1/authorize'))return new Response(JSON.stringify({allowed:false,code:'DELEGATION_INVALID'}),{status:403});githubCalls++;throw Error('unexpected');};
 await runQueue(env,1,{fetch:fetcher});
 assert.equal(githubCalls,0);assert.equal(db.rows('SELECT status FROM agentz_tasks')[0].status,'failed');
});
test('failure after authorization is finalized once and is never retried with the consumed task grant',async()=>{
 const {env,brokerFetch,db}=await setup();await enqueue(env,signedArgs());
 const fetcher=async(url,init)=>String(url).startsWith('https://github.com/')?new Response(null,{status:502}):brokerFetch(url,init);
 const r=await runQueue(env,1,{fetch:fetcher});assert.equal(r.processed,1);
 const [row]=db.rows('SELECT status,attempts FROM agentz_tasks');assert.equal(row.status,'failed');assert.equal(row.attempts,1);
});
test('expired pending task is closed and never fetched',async()=>{
 const {env,db}=await setup();const now=Date.now();await enqueue(env,{...signedArgs(),expires_in_minutes:1,now});
 let fetched=0;const r=await runQueue(env,3,{clock:()=>now+2*MIN,fetch:async()=>{fetched++;throw Error('must not fetch');}});
 assert.equal(fetched,0);assert.equal(r.expired,1);assert.equal(r.processed,0);
 const [row]=db.rows('SELECT status,last_error,completed_at FROM agentz_tasks');
 assert.equal(row.status,'failed');assert.match(row.last_error,/expired/);assert.ok(row.completed_at);
});
test('lease recovery honours per-task max_attempts and never restores an expired authority',async()=>{
 const {env,db}=await setup();await enqueue(env,{...signedArgs(),max_attempts:1});
 db.db.exec("UPDATE agentz_tasks SET status='running',attempts=1,claim_id='c1',lease_expires_at='2000-01-01 00:00:00'");
 assert.deepEqual(await recoverLeases(env,3,()=>Date.now()),{recovered:1});
 const [row]=db.rows('SELECT status,completed_at FROM agentz_tasks');assert.equal(row.status,'failed');assert.ok(row.completed_at);
});
test('legacy unattested rows are excluded from authenticated dispatch',async()=>{
 const {env,db}=await setup();
 db.db.prepare("INSERT INTO agentz_tasks(id,kind,target) VALUES ('legacy-task','public_probe',?)").run(target);
 let calls=0;const r=await runQueue(env,3,{fetch:async()=>{calls++;throw Error('must not run');}});
 assert.equal(r.processed,0);assert.equal(calls,0);
});
test('only read_only_public authorization class can exist',async()=>{
 const {env}=await setup();
 assert.throws(()=>env.AGENTZ_DB.db.exec("INSERT INTO agentz_tasks(id,kind,target,authorization_class) VALUES ('x','public_probe','"+target+"','write')"),/CHECK/);
});


test('successful GitHub response without a verifiable broker receipt is never recorded as success',async()=>{
 const {env,brokerFetch,db}=await setup();await enqueue(env,signedArgs());let githubCalls=0,completeCalls=0;
 const fetcher=async(url,init)=>{
  if(String(url).startsWith('https://github.com/')){githubCalls++;return new Response(null,{status:200});}
  if(String(url).endsWith('/v1/complete')){
   completeCalls++;
   if(completeCalls===1)return new Response(JSON.stringify({completed:true,receipt_jws:'not-a-valid-jws'}),{status:200});
   return new Response(JSON.stringify({completed:false,code:'GRANT_ALREADY_FINALIZED'}),{status:409});
  }
  return brokerFetch(url,init);
 };
 const r=await runQueue(env,1,{fetch:fetcher});assert.equal(r.processed,1);assert.equal(githubCalls,1);
 const [row]=db.rows('SELECT status,last_error FROM agentz_tasks');
 assert.equal(row.status,'failed');assert.match(row.last_error,/completion receipt unavailable/);
 assert.match(row.last_error,/outcome HOLD\/unknown/);
});
