import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_CHALLENGE, INTERLUDE_API, sha256Hex, tryHandleInterlude, type InterludeD1 } from "./interlude.ts";
import worker from "./index.ts";
function makeDb(){
 const sqlite=new DatabaseSync(":memory:");
 sqlite.exec(readFileSync(new URL("../migrations/0003_house_interlude_v1.sql",import.meta.url),"utf8"));
 const db:InterludeD1={prepare(sql){return {bind(...values:unknown[]){return {
  run:async()=>{const r=sqlite.prepare(sql).run(...values as never[]);return {meta:{changes:Number(r.changes)}};},
  first:async<T>()=>(sqlite.prepare(sql).get(...values as never[])??null) as T|null,
 };}};}};
 return {db,sqlite};
}
const req=(path:string,method="GET",body?:unknown)=>new Request("https://authichain.com"+path,{method,headers:body?{"content-type":"application/json"}:undefined,body:body?JSON.stringify(body):undefined});
const newPass=()=>randomBytes(32).toString("hex");

test("guest page GET creates no record and sets no tracking cookie",async()=>{
 const {db,sqlite}=makeDb();const page=await tryHandleInterlude(req("/interlude"),{DB:db});
 assert.equal(page?.status,200);const body=await page!.text();
 assert.match(body,/THE INTERLUDE/);assert.match(body,/A gift from THE HOUSE/);assert.match(body,/No account/);
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM house_interlude_participants").get()?.n,0);
 assert.equal(page!.headers.get("set-cookie"),null);assert.equal(page!.headers.get("cache-control"),"no-store");
 assert.match(body,/previewQuestion/);assert.match(body,/publicPreview/);assert.match(body,/history.replaceState/);
 const frozen=sqlite.prepare("SELECT resolution_rules,resolution_rule_hash FROM house_interlude_challenges WHERE challenge_id=?1").get(DEFAULT_CHALLENGE) as {resolution_rules:string;resolution_rule_hash:string};
 assert.equal(await sha256Hex(frozen.resolution_rules),frozen.resolution_rule_hash);
});
test("primary and chosen plus-one are separate; raw rationale is not stored; receipt scores after resolution",async()=>{
 const {db,sqlite}=makeDb();const primary=newPass(),plusOne=newPass();
 await db.prepare("INSERT INTO house_interlude_invite_passes(pass_id,primary_token_hash,plus_one_token_hash) VALUES(?1,?2,?3)").bind("pass-01",await sha256Hex(primary),await sha256Hex(plusOne)).run();
 const t0=new Date("2026-12-18T02:00:00.000Z");
 const start=await tryHandleInterlude(req(INTERLUDE_API+"/start","POST",{["invite"+"_"+"token"]:primary,participant_type:"human"}),{DB:db},t0);
 assert.equal(start?.status,200);const challenge=await start!.json() as {challenge:{question:string}};assert.match(challenge.challenge.question,/January 27, 2027/);
 const rationale="Private reasoning that must not be persisted";
 const submitted=await tryHandleInterlude(req(INTERLUDE_API+"/submissions","POST",{["invite"+"_"+"token"]:primary,participant_type:"human",probability:0.7,rationale}),{DB:db},new Date(t0.getTime()+181000));
 assert.equal(submitted?.status,201);const answer=await submitted!.json() as {receipt:{receipt_sha256:string;elapsed_seconds:number;rationale_sha256:string;probability_bps:number}};
 assert.match(answer.receipt.receipt_sha256,/^[a-f0-9]{64}$/);assert.equal(answer.receipt.elapsed_seconds,181);assert.equal(answer.receipt.probability_bps,7000);
 assert.equal(answer.receipt.rationale_sha256,await sha256Hex(rationale));
 const stored=sqlite.prepare("SELECT * FROM house_interlude_participants WHERE challenge_id=?1").get(DEFAULT_CHALLENGE) as Record<string,unknown>;
 assert.equal(JSON.stringify(stored).includes(rationale),false);
 const duplicate=await tryHandleInterlude(req(INTERLUDE_API+"/submissions","POST",{["invite"+"_"+"token"]:primary,probability:0.7,rationale}),{DB:db},new Date(t0.getTime()+182000));
 assert.equal(duplicate?.status,200);assert.equal((await duplicate!.json() as {duplicate:boolean}).duplicate,true);
 const second=await tryHandleInterlude(req(INTERLUDE_API+"/submissions","POST",{["invite"+"_"+"token"]:plusOne,participant_type:"human",probability:0.4}),{DB:db},new Date(t0.getTime()+200000));
 assert.equal(second?.status,201);assert.equal(sqlite.prepare("SELECT count(*) AS n FROM house_interlude_participants").get()?.n,2);
 sqlite.prepare("UPDATE house_interlude_challenges SET status='resolved',outcome=1,resolved_at=?,resolution_primary_url='https://www.federalreserve.gov/statement',resolution_secondary_url='https://www.reuters.com/story',resolution_evidence_hash=? WHERE challenge_id=?").run("2027-01-28T18:00:00.000Z","a".repeat(64),DEFAULT_CHALLENGE);
 const receipt=await tryHandleInterlude(req(INTERLUDE_API+"/receipt/"+answer.receipt.receipt_sha256),{DB:db},new Date("2027-01-28T19:00:00.000Z"));
 const resolved=await receipt!.json() as {receipt:{brier_score:number;outcome:string}};
 assert.equal(resolved.receipt.outcome,"YES");assert.equal(resolved.receipt.brier_score,0.09);
});

test("open home-built agents need no allowlist; uninvited humans remain guest-pass only",async()=>{
 const {db,sqlite}=makeDb();const agentId=newPass();
 const challenge=await tryHandleInterlude(req(INTERLUDE_API+"/challenge"),{DB:db});
 assert.equal(challenge?.status,200);assert.match(await challenge!.text(),/open_agent/);
 const agent=await tryHandleInterlude(req(INTERLUDE_API+"/submissions","POST",{participant_id:agentId,participant_type:"agent",probability:0.82}),{DB:db});
 assert.equal(agent?.status,201);const row=sqlite.prepare("SELECT participant_hash,participant_kind FROM house_interlude_participants").get() as {participant_hash:string;participant_kind:string};
 assert.equal(row.participant_kind,"agent");assert.match(row.participant_hash,/^[a-f0-9]{64}$/);assert.notEqual(row.participant_hash,agentId);
 const human=await tryHandleInterlude(req(INTERLUDE_API+"/submissions","POST",{participant_type:"human",probability:0.5}),{DB:db});
 assert.equal(human?.status,403);
 const invalid=await tryHandleInterlude(req(INTERLUDE_API+"/submissions","POST",{participant_id:agentId,participant_type:"agent",probability:1.5}),{DB:db});
 assert.equal(invalid?.status,400);
 const expired=await tryHandleInterlude(req(INTERLUDE_API+"/submissions","POST",{participant_id:newPass(),participant_type:"agent",probability:0.5}),{DB:db},new Date("2027-01-27T19:00:00.000Z"));
 assert.equal(expired?.status,409);
});


test("the real Worker handler owns /interlude and canonicalizes www",async()=>{
 const {db}=makeDb();
 const env={DB:db,APP_WORKER:{fetch:async()=>new Response("proxy-fallback",{status:200})}} as unknown as Parameters<typeof worker.fetch>[1];
 const page=await worker.fetch(req("/interlude"),env);
 assert.equal(page.status,200);assert.match(await page.text(),/A gift from THE HOUSE/);
 const api=await worker.fetch(req(INTERLUDE_API+"/challenge"),env);
 assert.equal(api.status,200);assert.match(await api.text(),/fomc-2027-01-27-hold-v1/);
 const www=await worker.fetch(new Request("https://www.authichain.com/interlude"),env);
 assert.equal(www.status,301);assert.equal(www.headers.get("location"),"https://authichain.com/interlude");
});

test("the private human cohort is capped at 12 bearer passes (24 seats)",async()=>{
 const {db,sqlite}=makeDb();
 for(let i=1;i<=12;i++){
  await db.prepare("INSERT INTO house_interlude_invite_passes(pass_id,primary_token_hash,plus_one_token_hash) VALUES(?1,?2,?3)").bind("cohort-"+String(i).padStart(2,"0"),await sha256Hex("primary-"+i),await sha256Hex("plus-one-"+i)).run();
 }
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM house_interlude_invite_passes").get()?.n,12);
 const extraPrimary=await sha256Hex("primary-13"),extraPlusOne=await sha256Hex("plus-one-13");
 await assert.rejects(async()=>db.prepare("INSERT INTO house_interlude_invite_passes(pass_id,primary_token_hash,plus_one_token_hash) VALUES(?1,?2,?3)").bind("cohort-13",extraPrimary,extraPlusOne).run());
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM house_interlude_invite_passes").get()?.n,12);
});
