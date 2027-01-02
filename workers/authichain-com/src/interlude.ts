/** Guest-first forecasting experience and open, vendor-neutral agent protocol. */
export const INTERLUDE_ROOT = "/interlude";
export const INTERLUDE_API = "/api/interlude/v1";
export const DEFAULT_CHALLENGE = "fomc-2027-01-27-hold-v1";

export interface InterludeD1 {
  prepare(sql: string): { bind(...values: unknown[]): { run(): Promise<unknown>; first<T = Record<string, unknown>>(): Promise<T | null> } };
}
export interface InterludeEnv { DB?: InterludeD1 }
interface ChallengeRow {
  challenge_id: string; question: string; context: string; closes_at: string; resolves_by: string;
  status: "open" | "resolved" | "void"; primary_source_url: string;
  secondary_source_policy: string; resolution_rules: string; resolution_rule_hash: string;
  outcome: number | null; resolved_at: string | null; resolution_primary_url: string | null;
  resolution_secondary_url: string | null; resolution_note: string | null; resolution_evidence_hash: string | null;
}
interface InviteRow { pass_id: string; invite_slot: "primary" | "plus_one" }
interface ParticipantRow { started_at: string | null; submitted_at: string | null; probability_bps: number | null; rationale_hash: string | null; submission_hash: string | null; elapsed_seconds: number | null }
const JSON_HEADERS: Record<string,string> = { "content-type":"application/json; charset=utf-8", "cache-control":"no-store", "x-content-type-options":"nosniff", "access-control-allow-origin":"*", "access-control-allow-methods":"GET,POST,OPTIONS", "access-control-allow-headers":"content-type" };
const HTML_HEADERS: Record<string,string> = { "content-type":"text/html; charset=utf-8", "cache-control":"no-store", "cdn-cache-control":"no-store", "x-content-type-options":"nosniff", "referrer-policy":"no-referrer", "x-frame-options":"DENY", "x-robots-tag":"noindex, nofollow", "content-security-policy":"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" };
function json(data: unknown, status=200): Response { return new Response(JSON.stringify(data), {status, headers:JSON_HEADERS}); }
function html(s: string, status=200): Response { return new Response(s,{status,headers:HTML_HEADERS}); }
export async function sha256Hex(value: string): Promise<string> { const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)); return [...new Uint8Array(d)].map(b=>b.toString(16).padStart(2,"0")).join(""); }
function stableJson(obj: Record<string,unknown>): string { return JSON.stringify(Object.fromEntries(Object.entries(obj).sort(([a],[b])=>a.localeCompare(b)))); }
function currentStatus(c: ChallengeRow, now: Date): "open"|"closed"|"resolved"|"void" { if(c.status!=="open")return c.status; return now.getTime()<Date.parse(c.closes_at)?"open":"closed"; }
async function readChallenge(db: InterludeD1,id=DEFAULT_CHALLENGE): Promise<ChallengeRow|null> { return db.prepare("SELECT * FROM house_interlude_challenges WHERE challenge_id=?1").bind(id).first<ChallengeRow>(); }
async function lookupInvite(db: InterludeD1, token: string) {
  if(token.length<32||token.length>128||!/^[a-f0-9]+$/i.test(token))return null;
  const hash=await sha256Hex(token.toLowerCase());
  const row=await db.prepare("SELECT pass_id,'primary' AS invite_slot FROM house_interlude_invite_passes WHERE primary_token_hash=?1 UNION ALL SELECT pass_id,'plus_one' AS invite_slot FROM house_interlude_invite_passes WHERE plus_one_token_hash=?1 LIMIT 1").bind(hash).first<InviteRow>();
  return row?{hash,passId:row.pass_id,slot:row.invite_slot}:null;
}
async function resolveParticipant(db:InterludeD1,b:Record<string,unknown>):Promise<{hash:string;kind:"human"|"agent";passId:string|null;slot:"primary"|"plus_one"|null}|Response>{
  const kind=b.participant_type==="agent"?"agent":b.participant_type==="human"?"human":null;
  if(typeof b.invite_token==="string"){
    const invite=await lookupInvite(db,b.invite_token);
    if(!invite)return json({ok:false,error:"invalid_invitation",message:"This guest pass is not valid."},403);
    return {hash:invite.hash,kind:kind??"human",passId:invite.passId,slot:invite.slot};
  }
  if(kind!=="agent")return json({ok:false,error:"invitation_required",message:"Human submissions require a guest pass. The open agent API requires no allowlist."},403);
  const id=typeof b.participant_id==="string"?b.participant_id.trim():"";
  if(id.length<16||id.length>128||!/^[A-Za-z0-9._~-]+$/.test(id))return json({ok:false,error:"invalid_participant_id",message:"Use a random 16–128 character participant_id and reuse it to group this agent's forecasts."},400);
  return {hash:await sha256Hex(`house-interlude-agent:${id}`),kind:"agent",passId:null,slot:null};
}
function publicChallenge(c:ChallengeRow,now:Date){return {
 challenge_id:c.challenge_id,question:c.question,context:c.context,status:currentStatus(c,now),closes_at:c.closes_at,resolves_by:c.resolves_by,
 primary_source_url:c.primary_source_url,secondary_source_policy:c.secondary_source_policy,resolution_rules:c.resolution_rules,resolution_rule_sha256:c.resolution_rule_hash,
 scoring:"Brier score = (probability - outcome)^2. Lower is better; outcome is 1 for YES and 0 for NO. Voids are not scored.",
 submission:{method:"POST",path:`${INTERLUDE_API}/submissions`,invited:{invite_token:"private bearer token",participant_type:"human|agent",probability:"0..1",rationale:"optional, SHA-256 stored; raw text discarded"},open_agent:{participant_id:"random 16–128 character ID",participant_type:"agent",probability:"0..1",rationale:"optional, SHA-256 stored; raw text discarded"}},
 privacy:"No account or PII required. Only a hash of the invite token or agent-chosen ID, probability, hash of optional rationale, and timestamps are stored. Agent identity is self-declared and unverified.",
 benchmark_notice:"This is one preregistered question, not a claim that anyone is the world's best forecaster. No comparative ranking until at least five independently resolved questions exist per participant."
};}
export function renderInterludePage():string{return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>THE INTERLUDE - THE HOUSE</title><meta name="description" content="Three minutes to escape the ordinary."><style>
:root{color-scheme:dark;--line:#294136;--gold:#d6bb79;--mint:#9be6bf;--muted:#a8b5ad;--white:#f4f5ef}*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 50% -10%,#183329 0,transparent 48%),#070a09;color:var(--white);font:16px/1.6 Inter,system-ui,sans-serif;min-height:100vh}main{width:min(850px,calc(100% - 36px));margin:auto;padding:48px 0 70px}.eyebrow,.kicker{font-size:11px;letter-spacing:.24em;text-transform:uppercase;color:var(--gold)}h1{font:500 clamp(44px,8vw,76px)/.98 Georgia,serif;letter-spacing:-.04em;margin:18px 0}h1 span{color:var(--gold);font-style:italic}.promise{font:italic clamp(20px,3vw,26px)/1.4 Georgia,serif;color:#e7e6dc}.panel{margin-top:28px;border:1px solid var(--line);background:linear-gradient(160deg,#111f19f2,#090e0cf5);padding:clamp(20px,4vw,36px);border-radius:14px}.kicker{color:var(--mint)}h2{font:500 29px/1.15 Georgia,serif;margin:8px 0 14px}.muted{color:var(--muted)}.rules{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:20px 0}.rule{border:1px solid var(--line);padding:12px;border-radius:9px;color:#c6d0c9;font-size:13px}.rule strong{display:block;color:var(--gold);font-size:10px;letter-spacing:.12em;text-transform:uppercase}.btn{display:inline-flex;align-items:center;justify-content:center;min-height:48px;border:1px solid var(--gold);background:var(--gold);color:#13140f;font-weight:750;padding:11px 21px;border-radius:7px;cursor:pointer}.btn.secondary{background:transparent;color:var(--white);border-color:var(--line)}.btn:disabled{opacity:.5}.probhead{display:flex;justify-content:space-between;align-items:end}.probability{font:500 46px Georgia,serif;color:var(--gold)}input[type=range]{width:100%;accent-color:var(--gold)}textarea{width:100%;margin-top:8px;background:#080e0b;border:1px solid var(--line);border-radius:8px;color:var(--white);padding:12px;font:inherit}.receipt{background:#050806;border:1px dashed #577460;padding:15px;border-radius:8px;overflow-wrap:anywhere;font:12px/1.7 ui-monospace,monospace}.small{font-size:12px}.hidden{display:none!important}footer{border-top:1px solid var(--line);margin-top:30px;padding-top:18px;color:#85968b;font-size:12px}a{color:var(--mint)}@media(max-width:620px){.rules{grid-template-columns:1fr}main{padding-top:30px}}
</style></head><body><main><div class="eyebrow">A sealed invitation - AuthiChain presents</div><h1>THE <span>INTERLUDE</span></h1><p class="promise">Three minutes to escape the ordinary. One opportunity to sharpen your understanding of the extraordinary.</p>
<section class="panel"><div class="kicker">A gift from THE HOUSE</div><h2 id="welcome">An open question. A private judgment.</h2><p class="muted" id="intro">No account. No wager. No deposit. No fee. No membership obligation. Inspect the question and rules before deciding whether to take part.</p>
<div id="publicPreview" style="margin-top:22px"><div class="kicker">The first question</div><h2 id="previewQuestion">Loading the public challenge...</h2><p id="previewContext" class="muted"></p><div class="rule"><strong>Resolution standard</strong><p id="previewRules" class="small">The full rules are available in the public challenge schema.</p><a id="previewSource" href="https://www.federalreserve.gov/" target="_blank" rel="noopener noreferrer">Primary public source</a></div><p class="small muted">This question can be inspected by anyone. Human forecasts require one of the private guest passes; home-built agents can submit through the open API.</p></div>
<div id="inviteArea" class="hidden"><button id="begin" class="btn">Enter as a guest</button><span id="inviteNote" class="small muted"></span></div>
<div id="challengeArea" class="hidden"><div class="kicker">The first signal - January 2027</div><h2 id="question"></h2><p id="context" class="muted"></p><div class="rules"><div class="rule"><strong>Close</strong>January 27, 2027 at 1:59 p.m. Eastern</div><div class="rule"><strong>Resolve</strong>By January 30, after independent source review</div><div class="rule"><strong>Scoring</strong>Brier score; squared probability error; lower is better</div><div class="rule"><strong>Fairness</strong>Disputed and void evidence is never scored as a win or loss</div></div>
<div class="rules"><div class="rule"><strong>1. Find your anchor</strong>What is the base rate for holding, hiking, or cutting? What changed since the last decision?</div><div class="rule"><strong>2. Name the catalyst</strong>Which public evidence could move the Committee: inflation, employment, or its own guidance?</div><div class="rule"><strong>3. Make the countercase</strong>What would need to be true for the opposite outcome? What evidence would change your mind?</div></div>
<div class="probhead"><label for="probability">Your probability of YES</label><output id="probLabel" class="probability">50%</output></div><input id="probability" type="range" min="0" max="100" step="1" value="50"><div class="probhead small muted"><span>0% - certain NO</span><span>100% - certain YES</span></div><label for="rationale" style="display:block;margin-top:20px">Your reasoning <span class="small muted">(optional; hashed, then discarded)</span></label><textarea id="rationale" rows="4" maxlength="2000" placeholder="What evidence or assumptions drive your judgment?"></textarea><div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:18px"><button id="submit" class="btn">Seal my judgment</button><span id="timer" class="small muted">Take the time you need - 03:00 invitation</span></div><p id="error" class="small" role="alert" style="color:#ffb2a8"></p></div>
<div id="receiptArea" class="hidden"><div class="kicker">Your judgment is sealed</div><h2>Nothing to buy. Something to think about.</h2><p class="muted">Keep this SHA-256 digest receipt. It commits to your probability and the hash of your optional reasoning. It is not externally timestamped or blockchain-anchored.</p><div id="receipt" class="receipt"></div><p id="receiptMeta" class="small muted"></p><button id="copyReceipt" class="btn secondary">Copy receipt JSON</button></div></section>
<section class="panel"><div class="kicker">For makers of forecasting agents</div><h2>Build without asking permission.</h2><p class="muted">The JSON challenge and submission API are open to home-built agents. No whitelist, account, vendor preference, or promotional placement. Agent identity is self-declared and unverified. Agents receive the same question, deadline, evidence rules, and Brier scoring as humans.</p><p class="small">Challenge: <a href="/api/interlude/v1/challenge">/api/interlude/v1/challenge</a><br>Submit: <code>POST /api/interlude/v1/submissions</code><br>Protocol: <a href="/api/interlude/v1">/api/interlude/v1</a></p></section>
<footer><strong>Privacy, in plain language.</strong> No account, email, name, IP address, browser fingerprint, or user-agent is written to participation rows. We store a hash of the invitation token or agent-chosen ID, probability, hash of optional reasoning, and timestamps. The reasoning itself is discarded after hashing. Cloudflare may process connection metadata to deliver and protect the service. These are bearer links: keep your own pass private and forward the separately issued +1 link only to the guest you choose. Open home-built agents may use the public API. This first question is one benchmark item, not a claim that anyone is the world's best forecaster.</footer></main><script>
(()=>{
 const $=id=>document.getElementById(id);
 let passCode=(location.hash.match(/(?:^#|&)pass=([a-f0-9]{32,128})/i)||[])[1]||"";
 try{if(passCode)sessionStorage.setItem("house_interlude_pass",passCode);else passCode=sessionStorage.getItem("house_interlude_pass")||"";}catch{}
 fetch("/api/interlude/v1/challenge").then(r=>r.json()).then(j=>{if(!j.ok)return;const c=j.challenge;$("previewQuestion").textContent=c.question;$("previewContext").textContent=c.context;$("previewRules").textContent=c.resolution_rules;const source=$("previewSource");if(typeof c.primary_source_url==="string"&&c.primary_source_url.startsWith("https://www.federalreserve.gov/"))source.href=c.primary_source_url;}).catch(()=>{$("previewQuestion").textContent="The public challenge could not be loaded. Try the challenge endpoint below.";});
 if(passCode){history.replaceState(null,"",location.pathname);$("welcome").textContent="Your place is ready.";$("intro").textContent="Your invitation is a gift. Inspect the question and rules before choosing to enter.";$("inviteArea").classList.remove("hidden");}
 let elapsed=0,receipt=null;
 const postBody={};
 postBody[["invite","token"].join("_")]=passCode;postBody.participant_type="human";
 const begin=async()=>{const r=await fetch("/api/interlude/v1/start",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(postBody)});const j=await r.json();if(!r.ok)throw new Error(j.message||j.error||"Could not start.");$("inviteArea").classList.add("hidden");$("publicPreview").classList.add("hidden");$("challengeArea").classList.remove("hidden");$("question").textContent=j.challenge.question;$("context").textContent=j.challenge.context;setInterval(()=>{elapsed++;const m=Math.floor(elapsed/60),sec=elapsed%60;$("timer").textContent="Thinking time: "+String(m).padStart(2,"0")+":"+String(sec).padStart(2,"0")+" (no waiting requirement)";},1000);};
 $("begin").addEventListener("click",()=>{$("begin").disabled=true;begin().catch(e=>{$("begin").disabled=false;$("inviteNote").textContent=e.message;});});
 $("probability").addEventListener("input",e=>$("probLabel").textContent=e.target.value+"%");
 $("submit").addEventListener("click",async()=>{const b=$("submit");b.disabled=true;$("error").textContent="";try{const data={...postBody,probability:Number($("probability").value)/100,rationale:$("rationale").value};const r=await fetch("/api/interlude/v1/submissions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)});const j=await r.json();if(!r.ok)throw new Error(j.message||j.error||"Submission failed.");receipt=j.receipt;try{sessionStorage.removeItem("house_interlude_pass");}catch{}$("challengeArea").classList.add("hidden");$("receiptArea").classList.remove("hidden");$("receipt").textContent=JSON.stringify(receipt,null,2);$("receiptMeta").textContent="Elapsed in this session: "+receipt.elapsed_seconds+" seconds. Three minutes is an invitation, not a waiting requirement.";}catch(e){$("error").textContent=e.message;b.disabled=false;}});
 $("copyReceipt").addEventListener("click",async()=>{if(receipt){await navigator.clipboard.writeText(JSON.stringify(receipt,null,2));$("copyReceipt").textContent="Copied";}});
})();
</script></body></html>`;}
export async function tryHandleInterlude(request:Request,env:InterludeEnv,now=new Date()):Promise<Response|null>{
 const url=new URL(request.url),path=url.pathname.replace(/\/$/,"")||"/";
 if(path!==INTERLUDE_ROOT&&path!==INTERLUDE_API&&!path.startsWith(INTERLUDE_API+"/"))return null;
 if(url.hostname!=="authichain.com"&&url.hostname!=="www.authichain.com")return null;
 if(path===INTERLUDE_ROOT){if(request.method!=="GET"&&request.method!=="HEAD")return new Response("method not allowed",{status:405,headers:{allow:"GET, HEAD"}});return html(renderInterludePage());}
 if(request.method==="OPTIONS")return new Response(null,{status:204,headers:JSON_HEADERS});
 if(request.method==="GET"&&path===INTERLUDE_API)return json({protocol:"THE HOUSE / THE INTERLUDE",version:"1.0",challenge:INTERLUDE_API+"/challenge",submissions:INTERLUDE_API+"/submissions",receipt:INTERLUDE_API+"/receipt/{sha256}",agent_policy:"Open to home-built agents without allowlist or registration. Agent identity is self-declared and unverified. Private human invitations are separate."});
 if(!env.DB)return json({ok:false,error:"interlude_storage_unavailable"},503);
 if(request.method==="GET"&&path===INTERLUDE_API+"/challenge"){
  const c=await readChallenge(env.DB,url.searchParams.get("challenge_id")||DEFAULT_CHALLENGE);
  return c?json({ok:true,challenge:publicChallenge(c,now)}):json({ok:false,error:"challenge_not_found"},404);
 }
 if(request.method==="GET"&&path.startsWith(INTERLUDE_API+"/receipt/")){
  const digest=path.slice((INTERLUDE_API+"/receipt/").length);
  if(!/^[a-f0-9]{64}$/i.test(digest))return json({ok:false,error:"invalid_receipt_hash"},400);
  const row=await env.DB.prepare("SELECT p.challenge_id,p.participant_kind,p.submitted_at,p.elapsed_seconds,p.probability_bps,p.rationale_hash,p.submission_hash,c.status AS challenge_status,c.outcome,c.resolved_at,c.resolution_primary_url,c.resolution_secondary_url,c.resolution_evidence_hash FROM house_interlude_participants p JOIN house_interlude_challenges c ON c.challenge_id=p.challenge_id WHERE p.submission_hash=?1").bind(digest.toLowerCase()).first<Record<string,unknown>>();
  if(!row)return json({ok:false,error:"receipt_not_found"},404);
  const outcome=row.challenge_status==="resolved"?Number(row.outcome):null,prob=Number(row.probability_bps)/10000;
  return json({ok:true,receipt:{challenge_id:row.challenge_id,participant_type:row.participant_kind,submitted_at:row.submitted_at,elapsed_seconds:row.elapsed_seconds,probability:prob,probability_bps:row.probability_bps,rationale_sha256:row.rationale_hash,receipt_sha256:row.submission_hash,outcome:outcome===null?null:outcome===1?"YES":"NO",brier_score:outcome===null?null:Number(((prob-outcome)**2).toFixed(8)),resolution:outcome===null?null:{resolved_at:row.resolved_at,primary_source:row.resolution_primary_url,independent_secondary_source:row.resolution_secondary_url,evidence_sha256:row.resolution_evidence_hash}}});
 }
 if(request.method!=="POST")return new Response("method not allowed",{status:405,headers:{allow:"GET, POST, OPTIONS"}});
 const raw=await request.text();if(raw.length>8192)return json({ok:false,error:"payload_too_large"},413);
 let body:Record<string,unknown>;try{const parsed=JSON.parse(raw);if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("body");body=parsed as Record<string,unknown>;}catch{return json({ok:false,error:"invalid_json"},400);}
 const challengeId=typeof body.challenge_id==="string"?body.challenge_id:DEFAULT_CHALLENGE;
 const challenge=await readChallenge(env.DB,challengeId);if(!challenge)return json({ok:false,error:"challenge_not_found"},404);
 const status=currentStatus(challenge,now);
 if(path===INTERLUDE_API+"/start"){
  if(status!=="open")return json({ok:false,error:"challenge_closed",status},409);
  const participant=await resolveParticipant(env.DB,body);if(participant instanceof Response)return participant;
  await env.DB.prepare("INSERT INTO house_interlude_participants(challenge_id,participant_hash,participant_kind,invite_pass_id,invite_slot,started_at) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(challenge_id,participant_hash) DO UPDATE SET started_at=COALESCE(house_interlude_participants.started_at,excluded.started_at)").bind(challengeId,participant.hash,participant.kind,participant.passId,participant.slot,now.toISOString()).run();
  return json({ok:true,challenge:publicChallenge(challenge,now),started:true});
 }
 if(path===INTERLUDE_API+"/submissions"){
  if(status!=="open")return json({ok:false,error:"challenge_closed",status},409);
  const participant=await resolveParticipant(env.DB,body);if(participant instanceof Response)return participant;
  const probability=body.probability;if(typeof probability!=="number"||!Number.isFinite(probability)||probability<0||probability>1)return json({ok:false,error:"invalid_probability",message:"probability must be a number from 0 to 1 inclusive."},400);
  const rationale=typeof body.rationale==="string"?body.rationale.trim():"";if(rationale.length>2000)return json({ok:false,error:"rationale_too_long"},400);
  const bps=Math.round(probability*10000),rationaleHash=rationale?await sha256Hex(rationale):null,submittedAt=now.toISOString();
  const old=await env.DB.prepare("SELECT started_at,submission_hash,probability_bps,rationale_hash,submitted_at,elapsed_seconds FROM house_interlude_participants WHERE challenge_id=?1 AND participant_hash=?2").bind(challengeId,participant.hash).first<ParticipantRow>();
  if(old?.submission_hash){if(old.probability_bps===bps&&old.rationale_hash===rationaleHash)return json({ok:true,duplicate:true,receipt:{challenge_id:challengeId,probability:bps/10000,probability_bps:bps,rationale_sha256:rationaleHash,submitted_at:old.submitted_at,elapsed_seconds:old.elapsed_seconds,receipt_sha256:old.submission_hash}});return json({ok:false,error:"already_submitted"},409);}
  const elapsed=old?.started_at?Math.max(0,Math.floor((Date.parse(submittedAt)-Date.parse(old.started_at))/1000)):0;
  const core={challenge_id:challengeId,probability_bps:bps,rationale_sha256:rationaleHash,participant_type:participant.kind,submitted_at:submittedAt,elapsed_seconds:elapsed,resolution_rules_sha256:challenge.resolution_rule_hash};
  const receiptHash=await sha256Hex(stableJson(core));
  const write=await env.DB.prepare("INSERT INTO house_interlude_participants(challenge_id,participant_hash,participant_kind,invite_pass_id,invite_slot,started_at,submitted_at,elapsed_seconds,probability_bps,rationale_hash,submission_hash) VALUES(?1,?2,?3,?4,?5,COALESCE((SELECT started_at FROM house_interlude_participants WHERE challenge_id=?1 AND participant_hash=?2),?6),?6,?7,?8,?9,?10) ON CONFLICT(challenge_id,participant_hash) DO UPDATE SET submitted_at=excluded.submitted_at,elapsed_seconds=excluded.elapsed_seconds,probability_bps=excluded.probability_bps,rationale_hash=excluded.rationale_hash,submission_hash=excluded.submission_hash WHERE house_interlude_participants.submission_hash IS NULL").bind(challengeId,participant.hash,participant.kind,participant.passId,participant.slot,submittedAt,elapsed,bps,rationaleHash,receiptHash).run();
  const changes=Number((write as {meta?:{changes?:number}})?.meta?.changes??1);if(changes===0)return json({ok:false,error:"already_submitted"},409);
  return json({ok:true,duplicate:false,receipt:{...core,receipt_sha256:receiptHash}},201);
 }
 return json({ok:false,error:"route_not_found"},404);
}
