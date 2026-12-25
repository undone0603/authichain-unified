import test from "node:test";
import assert from "node:assert/strict";
import { enqueue, runQueue, recoverLeases, expirePending } from "./memory.mjs";
import { target, MIN, setup, signedArgs } from "./scheduler-test-fixtures.mjs";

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

test('lease recovery with the default retry limit keeps a possibly-authorized task on HOLD and never retries its grant',async()=>{
 const {env,brokerFetch,db}=await setup();await enqueue(env,signedArgs());
 assert.equal(db.rows('SELECT max_attempts FROM agentz_tasks')[0].max_attempts,3);
 // Worker stopped after the broker consumed the grant, before the final batch.
 db.db.exec("UPDATE agentz_tasks SET status='running',attempts=1,claim_id='c1',lease_expires_at='2000-01-01 00:00:00'");
 assert.deepEqual(await recoverLeases(env,3,()=>Date.now()),{recovered:1});
 const [row]=db.rows('SELECT status,completed_at,last_error FROM agentz_tasks');
 assert.equal(row.status,'failed');assert.ok(row.completed_at);assert.match(row.last_error,/HOLD\/unknown/);
 let authorizeCalls=0;
 const fetcher=async(url,init)=>{if(String(url).endsWith('/v1/authorize'))authorizeCalls++;return brokerFetch(url,init);};
 const later=await runQueue(env,3,{clock:()=>Date.now()+60*MIN,fetch:fetcher});
 assert.equal(later.processed,0);assert.equal(authorizeCalls,0);
 assert.deepEqual(db.rows('SELECT event_type,outcome FROM agentz_task_events'),[{event_type:'lease_recovered',outcome:'unknown'}]);
});

test('successful probe whose first completion fails is kept HOLD/unknown and never re-reported as failed',async()=>{
 const {env,brokerFetch,db}=await setup();await enqueue(env,signedArgs());const statuses=[];
 const fetcher=async(url,init)=>{
  if(String(url).endsWith('/v1/complete')){
   statuses.push(JSON.parse(init.body).status);
   // First completion is lost before persistence; a second one would succeed.
   if(statuses.length===1)return new Response(JSON.stringify({code:'BROKER_INTERNAL_ERROR'}),{status:503});
  }
  return brokerFetch(url,init);
 };
 const r=await runQueue(env,1,{fetch:fetcher});assert.equal(r.processed,1);
 assert.deepEqual(statuses,['executed']);
 const [row]=db.rows('SELECT status,last_error FROM agentz_tasks');
 assert.equal(row.status,'failed');assert.match(row.last_error,/probe executed/);assert.match(row.last_error,/HOLD\/unknown/);
 assert.doesNotMatch(row.last_error,/broker-signed failure receipt/);
});
