import test from 'node:test';
import assert from 'node:assert/strict';
import { enqueue, recent, runQueue } from './memory.mjs';
import { target, MIN, setup, signedArgs } from './scheduler-test-fixtures.mjs';

// Memory/queue recovery checks on the authenticated scheduler: every task is a
// signed one-use grant (migration 0004), and every probe is broker-authorized.
const githubWith = (brokerFetch, github) => async (url, init) =>
 String(url).startsWith('https://github.com/') ? github(url, init) : brokerFetch(url, init);

test('idempotent enqueue returns same task; rejects conflicting replay and unsupported URL',async()=>{
 const {env,db}=await setup();const args=signedArgs('github-pr-2534');
 const first=await enqueue(env,args);
 const second=await enqueue(env,args);
 assert.equal(second.id,first.id);assert.equal(second.deduplicated,true);
 assert.equal(db.rows('SELECT * FROM agentz_tasks').length,1);
 await assert.rejects(enqueue(env,{...args,target:target+'?different=yes'}),/different authorization or priority/);
 await assert.rejects(enqueue(env,{...args,target:'http://127.0.0.1/admin'}),/allowlisted/);
 await assert.rejects(enqueue(env,{...args,target:'https://github.com.evil.test/undone0603/authichain-unified'}),/allowlisted/);
});

test('successful probe emits exactly one linked event and learning',async()=>{
 const {env,brokerFetch,db}=await setup();await enqueue(env,signedArgs());
 const result=await runQueue(env,3,{clock:()=>Date.now()+2000,fetch:brokerFetch});
 assert.equal(result.processed,1);
 assert.deepEqual(db.rows('SELECT status,attempts FROM agentz_tasks'),[{status:'succeeded',attempts:1}]);
 const events=db.rows('SELECT id,event_type,outcome,evidence_url FROM agentz_task_events');
 assert.equal(events.length,1);
 assert.deepEqual({...events[0],id:undefined},{id:undefined,event_type:'public_probe',outcome:'success',evidence_url:target});
 const learn=db.rows('SELECT outcome,source_event_id FROM agentz_learnings');
 assert.equal(learn.length,1);assert.equal(learn[0].outcome,'success');assert.equal(learn[0].source_event_id,events[0].id);
 assert.equal((await recent(env,{limit:3})).events.length,1);
});

test('simultaneous cron invocations claim one task once',async()=>{
 const {env,brokerFetch,db}=await setup();await enqueue(env,signedArgs());
 let release;const held=new Promise(resolve=>release=resolve);
 let entered;const started=new Promise(resolve=>entered=resolve);
 const now=Date.now()+2000;
 const first=runQueue(env,1,{clock:()=>now,fetch:githubWith(brokerFetch,async()=>{entered();await held;return new Response(null,{status:200});})});
 await started;
 const second=await runQueue(env,1,{clock:()=>now,fetch:async()=>{throw Error('double execution');}});
 release();await first;
 assert.equal(second.processed,0);
 assert.equal(db.rows('SELECT * FROM agentz_task_events').length,1);
});

test('expired lease is HOLD/unknown, not retried, and the late old response is fenced off',async()=>{
 const {env,brokerFetch,db}=await setup();await enqueue(env,signedArgs());
 let release;const held=new Promise(resolve=>release=resolve);
 let entered;const started=new Promise(resolve=>entered=resolve);
 let now=Date.now()+2000;
 const first=runQueue(env,1,{clock:()=>now,fetch:githubWith(brokerFetch,async()=>{entered();await held;return new Response(null,{status:200});})});
 await started;
 now+=40000;
 const recovered=await runQueue(env,1,{clock:()=>now,fetch:brokerFetch});
 assert.equal(recovered.recovered,1);assert.equal(recovered.processed,0);
 now+=6*MIN;
 // The consumed one-use grant is never dispatched a second time.
 const later=await runQueue(env,1,{clock:()=>now,fetch:async()=>{throw Error('grant replayed');}});
 assert.equal(later.processed,0);
 release();assert.equal((await first).processed,0);
 const state=db.rows('SELECT status,attempts,last_error FROM agentz_tasks')[0];
 assert.equal(state.status,'failed');assert.equal(state.attempts,1);assert.match(state.last_error,/HOLD\/unknown/);
 assert.deepEqual(db.rows('SELECT event_type,outcome FROM agentz_task_events ORDER BY id'),
  [{event_type:'lease_recovered',outcome:'unknown'}]);
 assert.equal(db.rows('SELECT * FROM agentz_learnings').length,0);
});

test('failed public probe is finalized once, linked to a failure learning, and never called success',async()=>{
 const {env,brokerFetch,db}=await setup();await enqueue(env,signedArgs());let now=Date.now()+2000;
 const fetcher=githubWith(brokerFetch,async()=>new Response(null,{status:502}));
 for(let i=0;i<3;i++){const r=await runQueue(env,1,{clock:()=>now,fetch:fetcher});assert.equal(r.processed,i===0?1:0);now+=6*MIN;}
 assert.deepEqual(db.rows('SELECT status,attempts FROM agentz_tasks'),[{status:'failed',attempts:1}]);
 assert.equal(db.rows("SELECT * FROM agentz_task_events WHERE outcome='success'").length,0);
 const learn=db.rows("SELECT l.outcome,e.event_type FROM agentz_learnings l JOIN agentz_task_events e ON e.id=l.source_event_id");
 assert.deepEqual(learn,[{outcome:'failure',event_type:'public_probe'}]);
});

test('missing D1 stays fail-closed',async()=>{
 assert.deepEqual(await runQueue({},3),{processed:0,reason:'D1 not configured'});
 await assert.rejects(enqueue({},{target}),/D1 not configured/);
});
