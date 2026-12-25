#!/usr/bin/env node
// Read-only, fail-closed Stripe -> Checkout -> webhook -> entitlement -> delivery audit.
const DPP_PRICE_ID = "price_1TwmD8GqTruSqV8TpAF8dfyA";
const DPP_INTRO_PRICE_ID = "price_1UovQpGqTruSqV8TZ6DEwjSI";
const DPP_PRICE_IDS = new Set([DPP_PRICE_ID, DPP_INTRO_PRICE_ID]);
const PAYMENT_EVENTS = new Set(["checkout.session.completed", "checkout.session.async_payment_succeeded"]);
const SUCCESS_RECEIPTS = new Set(["success", "processed", "handled"]);
const INTERNAL_TYPES = new Set(["founder", "internal", "demo"]);
const emailOf = v => String(v ?? "").trim().toLowerCase();

function isInternal(s, founders) {
  const md = s.metadata ?? {}, email = emailOf(s.customer_details?.email ?? s.customer_email);
  const purpose = String(md.purpose ?? "").toLowerCase();
  return s.livemode !== true || md.is_demo === "true" || md.is_demo === true || Boolean(md.test_payment && md.test_payment !== "false") ||
    INTERNAL_TYPES.has(String(md.buyer_type ?? "").toLowerCase()) ||
    /(^|[_-])(smoke|test|demo)([_-]|$)/.test(purpose) ||
    founders.some(f => email === f || (f.startsWith("@") && email.endsWith(f)));
}
function paramsOf(values) {
  const p = new URLSearchParams();
  for (const [k,v] of Object.entries(values ?? {})) {
    if (Array.isArray(v)) v.forEach(x => p.append(k,String(x)));
    else if (v !== undefined && v !== null) p.set(k,String(v));
  }
  return p;
}
async function getJson(url, headers, fetchImpl, source="data source") {
  const r = await fetchImpl(url,{method:"GET",redirect:"error",headers});
  if (!r.ok) {
    if (source === "Stripe" && (r.status === 401 || r.status === 403)) {
      throw new Error("Stripe read authorization failed (HTTP " + r.status +
        "); verify STRIPE_FULFILLMENT_READ_KEY is live and grants Read access to Checkout Sessions, Events, Payment Intents, Charges and Refunds, Balance, Payouts, Products, and Prices. No secret-key fallback is permitted.");
    }
    throw new Error(`${source} read request failed: HTTP ${r.status}`);
  }
  return r.json();
}
async function stripeList({key,path,query,fetchImpl,maxPages=100}) {
  const rows=[]; let cursor;
  for(let page=0;page<maxPages;page++){
    const p=paramsOf({...query,limit:100,...(cursor?{starting_after:cursor}:{})});
    const b=await getJson(`https://api.stripe.com/v1/${path}?${p}`,{Authorization:`Bearer ${key}`},fetchImpl,"Stripe");
    if(!Array.isArray(b.data)||typeof b.has_more!=="boolean") throw new Error(`Stripe ${path}: invalid page`);
    rows.push(...b.data); if(!b.has_more)return rows;
    cursor=b.data.at(-1)?.id; if(!cursor)throw new Error(`Stripe ${path}: missing cursor`);
  }
  throw new Error(`Stripe ${path}: pagination cap reached`);
}
async function stripeGet({key,path,query={},fetchImpl}) {
  const p=paramsOf(query);
  return getJson(`https://api.stripe.com/v1/${path}${p.size?`?${p}`:""}`,{Authorization:`Bearer ${key}`},fetchImpl,"Stripe");
}
async function dbRows({base,key,table,select,filters,fetchImpl}) {
  const p=paramsOf({select,...filters}), url=`${base.replace(/\/$/,"")}/rest/v1/${table}?${p}`;
  const rows=await getJson(url,{apikey:key,Authorization:`Bearer ${key}`},fetchImpl,"Supabase");
  if(!Array.isArray(rows))throw new Error(`Supabase ${table}: invalid response`);
  return rows;
}
const inFilter=ids=>`in.(${ids.map(x=>String(x).replace(/[(),]/g,"")).join(",")})`;
export function normalizeFounderEmails(founderEmails) {
  if (!Array.isArray(founderEmails) || founderEmails.length === 0) {
    throw new Error("founder exclusion list is required");
  }
  const normalized = founderEmails.map(emailOf);
  if (normalized.some(value => !value)) {
    throw new Error("founder exclusion list contains an empty value");
  }
  return [...new Set(normalized)];
}
export function exactProduct(items) {
  const a=items?.data??[];
  return a.length===1&&a[0]?.quantity===1&&DPP_PRICE_IDS.has(a[0]?.price?.id)&&
    a[0]?.price?.active===true&&a[0]?.price?.livemode===true&&
    Boolean(a[0]?.price?.product?.id||a[0]?.price?.product);
}
function identityMatches(s,p) {
  const c=typeof s.customer==="string"?s.customer:s.customer?.id;
  const e=emailOf(s.customer_details?.email??s.customer_email);
  if(c&&(!p.stripe_customer_id||p.stripe_customer_id!==c))return false;
  if(e&&(!p.email||emailOf(p.email)!==e))return false;
  return Boolean(c||e);
}

export function classify(s, ev, now, graceMs) {
  const row={sessionId:s.id,createdAt:new Date(s.created*1000).toISOString(),amountCents:s.amount_total??0,
    currency:String(s.currency??"").toLowerCase(),livemode:s.livemode===true,mode:s.mode,
    checkoutStatus:s.status,paymentStatus:s.payment_status,product:ev.product,payment:ev.payment,
    settlement:ev.settlement,webhook:ev.webhook,entitlement:ev.entitlement,
    productAccess:ev.productAccess,delivery:ev.delivery,evidenceGaps:[]};
  if(s.status==="expired"){row.classification="EXPIRED_UNPAID";return row;}
  if(s.status==="open"){row.classification="OPEN_PENDING";return row;}
  if(s.status!=="complete"||s.payment_status!=="paid"||!(s.amount_total>0)){
    row.classification=s.status==="complete"?"COMPLETE_UNPAID_OR_ZERO":"UNRESOLVED_CHECKOUT";return row;
  }
  if(isInternal(s,ev.founders)){row.classification="EXCLUDED_TEST_OR_INTERNAL";return row;}
  if(!ev.product?.matches){row.classification="NON_DPP_PRODUCT";return row;}
  const gates=[
    ["payment",ev.payment?.verified,"PAYMENT_LINK_UNVERIFIED"],
    ["settlement",ev.settlement?.verified,"SETTLEMENT_UNVERIFIED"],
    ["webhook",ev.webhook?.verified,"WEBHOOK_UNVERIFIED"],
    ["entitlement",ev.entitlement?.verified,"ENTITLEMENT_UNVERIFIED"],
    ["productAccess",ev.productAccess?.verified,"PRODUCT_ACCESS_UNVERIFIED"],
    ["delivery",ev.delivery?.verified,"DELIVERY_UNVERIFIED"]];
  for(const [,ok,gap] of gates)if(!ok)row.evidenceGaps.push(gap);
  if(ev.payment?.refunded||ev.payment?.disputed)row.classification="REFUNDED_OR_DISPUTED";
  else if(!row.evidenceGaps.length)row.classification="VERIFIED_CUSTOMER_REVENUE";
  else if(now-s.created*1000>=graceMs&&ev.payment?.verified)row.classification="PAID_UNFULFILLED";
  else row.classification="UNRESOLVED";
  return row;
}
const chunk=(a,n=40)=>Array.from({length:Math.ceil(a.length/n)},(_,i)=>a.slice(i*n,(i+1)*n));
function assertReadCredentials(stripeKey,dbKey,supabaseUrl) {
  if(!/^rk_live_/.test(stripeKey??""))throw new Error("STRIPE_FULFILLMENT_READ_KEY must be a live restricted key");
  if(!dbKey)throw new Error("Supabase read credential missing");
  let u;
  try { u=new URL(supabaseUrl); } catch { throw new Error("Supabase project URL is invalid"); }
  if(u.origin!=="https://nhdnkzhtadfkkluiulhs.supabase.co"||u.pathname!=="/"||u.search||u.hash)
    throw new Error("Supabase URL is outside the configured project origin");
}

export async function reconcileFullChain({stripeKey,supabaseUrl,supabaseKey,founderEmails,days=30,
  graceMs=15*60_000,now=Date.now(),fetchImpl=fetch}) {
  assertReadCredentials(stripeKey,supabaseKey,supabaseUrl);
  const founders = normalizeFounderEmails(founderEmails);
  if(!Number.isInteger(days)||days<1||days>30)throw new Error("lookback must be 1–30 days (Stripe event retention)");
  const since=Math.floor(now/1000)-days*86400;
  const [sessions,completed,asyncPaid]=await Promise.all([
    stripeList({key:stripeKey,path:"checkout/sessions",query:{"created[gte]":since},fetchImpl}),
    stripeList({key:stripeKey,path:"events",query:{"created[gte]":since,"types[]":"checkout.session.completed"},fetchImpl}),
    stripeList({key:stripeKey,path:"events",query:{"created[gte]":since,"types[]":"checkout.session.async_payment_succeeded"},fetchImpl})]);
  const stripeEvents=[...completed,...asyncPaid].filter(e=>PAYMENT_EVENTS.has(e.type));
  const paidDpp=[];
  for(const s of sessions) {
    if(s.status!=="complete"||s.payment_status!=="paid"||!(s.amount_total>0)||isInternal(s,founders))continue;
    const li=await stripeGet({key:stripeKey,path:`checkout/sessions/${encodeURIComponent(s.id)}/line_items`,
      query:{limit:100,"expand[]":"data.price.product"},fetchImpl});
    if(exactProduct(li))paidDpp.push({...s,__lineItems:li});
  }
  const ids=paidDpp.map(s=>s.id), eventsBySession=new Map();
  for(const e of stripeEvents) {
    const sid=e.data?.object?.object==="checkout.session"?e.data.object.id:null;
    if(sid&&ids.includes(sid)){const a=eventsBySession.get(sid)??[];a.push(e);eventsBySession.set(sid,a);}
  }
  const eventIds=[...new Set([...eventsBySession.values()].flat().map(e=>e.id))], receipts=[], profiles=[], activations=[];
  for(const group of chunk(eventIds))receipts.push(...await dbRows({base:supabaseUrl,key:supabaseKey,
    table:"stripe_events",select:"event_id,event_type,status,session_id,http_status,processed_at",
    filters:{event_id:inFilter(group)},fetchImpl}));
  for(const group of chunk(ids))profiles.push(...await dbRows({base:supabaseUrl,key:supabaseKey,
    table:"profiles",select:"id,user_id,email,stripe_customer_id,subscription_plan,subscription_status,generations_limit,generations_used,last_grant_session_id",
    filters:{last_grant_session_id:inFilter(group)},fetchImpl}));
  for(const group of chunk(ids))activations.push(...await dbRows({base:supabaseUrl,key:supabaseKey,
    table:"funnel_events",select:"id,event_type,timestamp,metadata",
    filters:{"metadata->>stripe_session_id":inFilter(group)},fetchImpl}));
  const orders=[];
  for(const s of paidDpp) {
    const piId=typeof s.payment_intent==="string"?s.payment_intent:s.payment_intent?.id;
    let pi=null,charge=null,bt=null,payout=null;
    if(piId)pi=await stripeGet({key:stripeKey,path:`payment_intents/${encodeURIComponent(piId)}`,fetchImpl});
    const chargeId=typeof pi?.latest_charge==="string"?pi.latest_charge:pi?.latest_charge?.id;
    if(chargeId)charge=await stripeGet({key:stripeKey,path:`charges/${encodeURIComponent(chargeId)}`,fetchImpl});
    const btId=typeof charge?.balance_transaction==="string"?charge.balance_transaction:charge?.balance_transaction?.id;
    if(btId)bt=await stripeGet({key:stripeKey,path:`balance_transactions/${encodeURIComponent(btId)}`,fetchImpl});
    const payoutId=typeof bt?.payout==="string"?bt.payout:bt?.payout?.id;
    if(payoutId)payout=await stripeGet({key:stripeKey,path:`payouts/${encodeURIComponent(payoutId)}`,fetchImpl});
    const paymentVerified=Boolean(pi?.id===piId&&pi?.livemode===true&&pi?.status==="succeeded"&&pi.amount===s.amount_total&&pi.amount_received===s.amount_total&&
      String(pi.currency).toLowerCase()===String(s.currency).toLowerCase()&&charge?.payment_intent===piId&&charge?.livemode===true&&charge?.status==="succeeded"&&charge.paid===true&&
      charge.amount===s.amount_total&&charge.amount_captured===s.amount_total&&
      String(charge.currency).toLowerCase()===String(s.currency).toLowerCase());
    const refunded=Boolean(charge?.refunded||Number(charge?.amount_refunded??0)>0);
    const disputed=charge?.disputed===true;
    const settlementVerified=Boolean(paymentVerified&&bt?.livemode===true&&bt.source===charge.id&&
      bt.amount===charge.amount&&String(bt.currency).toLowerCase()===String(charge.currency).toLowerCase()&&
      bt.status==="available"&&(!payoutId||(payout?.livemode===true&&payout?.status==="paid")));
    const stripeEventsForSession=eventsBySession.get(s.id)??[];
    const eventReceipts=stripeEventsForSession.filter(e=>PAYMENT_EVENTS.has(e.type)&&e.livemode===true).map(event=>{
      const row=receipts.find(r=>r.event_id===event.id&&r.event_type===event.type&&(!r.session_id||r.session_id===s.id));
      const ok=Boolean(row&&SUCCESS_RECEIPTS.has(String(row.status??"").toLowerCase())&&
        (row.http_status==null||(row.http_status>=200&&row.http_status<300)));
      return {event,row,ok};
    });
    const selected=eventReceipts.find(x=>x.ok)??eventReceipts[0];
    const matchedEvent=selected?.event;
    const receipt=selected?.ok?selected.row:null;
    const matches=profiles.filter(p=>p.last_grant_session_id===s.id);
    const profile=matches.length===1?matches[0]:null;
    const identityOk=Boolean(profile&&identityMatches(s,profile));
    const entitlementOk=Boolean(identityOk&&profile.last_grant_session_id===s.id);
    const accessOk=Boolean(entitlementOk&&profile.subscription_plan==="dpp_readiness"&&
      profile.subscription_status==="active"&&Number(profile.generations_limit)>Number(profile.generations_used??0));
    const acts=activations.filter(a=>a.metadata?.stripe_session_id===s.id&&
      ["dpp_loop:provisioned","dpp_loop:merchant_activated"].includes(a.event_type))
      .sort((a,b)=>String(a.timestamp).localeCompare(String(b.timestamp)));
    const activation=acts.at(-1), product=s.__lineItems.data[0].price.product;
    const ev={
      founders,
      product:{matches:s.mode==="payment"&&String(s.__lineItems.data[0].price.currency).toLowerCase()===String(s.currency).toLowerCase(),
        priceId:s.__lineItems.data[0].price.id,productId:product.id||product,
        name:s.__lineItems.data[0].description??null,quantity:s.__lineItems.data[0].quantity},
      payment:{verified:paymentVerified,paymentIntentId:piId,chargeId:charge?.id??null,
        amountReceived:pi?.amount_received??null,amountCaptured:charge?.amount_captured??null,
        refunded,amountRefunded:charge?.amount_refunded??0,disputed},
      settlement:{verified:settlementVerified,balanceTransactionId:bt?.id??null,
        status:bt?.status??"MISSING",amount:bt?.amount??null,fee:bt?.fee??null,net:bt?.net??null,
        payoutId:payoutId??null,payoutStatus:payout?.status??null,bankPayoutReconciled:false},
      webhook:{verified:Boolean(receipt),eventId:matchedEvent?.id??null,eventType:matchedEvent?.type??null,
        eventCreated:matchedEvent?new Date(matchedEvent.created*1000).toISOString():null,
        receiptStatus:receipt?.status??null,receiptHttpStatus:receipt?.http_status??null,
        processedAt:receipt?.processed_at??null},
      entitlement:{verified:entitlementOk,profileId:profile?.id??null,
        stripeCustomerId:typeof s.customer==="string"?s.customer:s.customer?.id??null,
        plan:profile?.subscription_plan??null,status:profile?.subscription_status??null,
        sessionGrant:profile?.last_grant_session_id===s.id,identityMatched:identityOk},
      productAccess:{verified:accessOk,rule:"active DPP plan, exact session grant, remaining quota",
        generationsLimit:profile?.generations_limit??null,generationsUsed:profile?.generations_used??null},
      delivery:{verified:Boolean(activation&&activation.timestamp&&Number.isFinite(Date.parse(activation.timestamp))),
        eventId:activation?.id??null,eventType:activation?.event_type??null,
        timestamp:activation?.timestamp??null,source:"funnel_events exact session; provisioned or merchant_activated"},
    };
    orders.push(classify(s,ev,now,graceMs));
  }
  const checkoutSessions=sessions.map(s=>({sessionId:s.id,status:s.status,paymentStatus:s.payment_status,
    amountCents:s.amount_total??0,currency:s.currency??null,livemode:s.livemode===true,
    createdAt:s.created?new Date(s.created*1000).toISOString():null,excludedInternal:isInternal(s,founders)}));
  const counts={
    expiredUnpaid:checkoutSessions.filter(s=>s.status==="expired"&&s.paymentStatus!=="paid").length,
    openPending:checkoutSessions.filter(s=>s.status==="open"&&s.paymentStatus!=="paid").length,
    completeUnpaid:checkoutSessions.filter(s=>s.status==="complete"&&s.paymentStatus!=="paid").length,
    excludedTestOrInternal:checkoutSessions.filter(s=>s.excludedInternal).length,
    paidDppCandidates:orders.length,
    nonDppPaidPositive:Math.max(0,sessions.filter(s=>s.status==="complete"&&s.payment_status==="paid"&&
      s.amount_total>0&&!isInternal(s,founders)).length-orders.filter(o=>o.product?.matches).length)};
  const verified=orders.filter(o=>o.classification==="VERIFIED_CUSTOMER_REVENUE");
  const totalsByCurrency={};
  for(const o of verified) {
    const t=totalsByCurrency[o.currency]??={count:0,grossCents:0,feeCents:0,netCents:0};
    t.count++;t.grossCents+=o.amountCents;t.feeCents+=(o.settlement.fee??0);t.netCents+=(o.settlement.net??0);
  }
  return {
    schemaVersion:2,generatedAt:new Date(now).toISOString(),
    windowStart:new Date(since*1000).toISOString(),windowEnd:new Date(now).toISOString(),
    mode:"read-only-report-only",counts,totalsByCurrency,
    verifiedCustomerRevenueCount:verified.length,
    orders,checkoutSessions,bankPayoutReconciled:false,
    limitations:[
      "Stripe balance availability is not bank payout reconciliation.",
      "The profile access predicate is a read-only state check, not a live authenticated HTTP request.",
      "Activation/provisioning funnel events are delivery records, not proof of email inbox receipt."
    ]
  };
}
