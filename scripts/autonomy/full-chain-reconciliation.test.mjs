import test from "node:test";
import assert from "node:assert/strict";
import { reconcileFullChain, exactProduct, normalizeFounderEmails } from "./full-chain-reconciliation.mjs";

const SID="cs_live_fixture", PI="pi_fixture", CH="ch_fixture", EVT="evt_fixture";
const now=Date.parse("2026-12-05T12:00:00Z");
const session=(extra={})=>({id:SID,created:Math.floor(now/1000)-3600,status:"complete",
  payment_status:"paid",amount_total:29900,currency:"usd",livemode:true,mode:"payment",
  customer:"cus_fixture",customer_details:{email:"buyer@example.com"},payment_intent:PI,metadata:{},...extra});
const event={id:EVT,type:"checkout.session.completed",livemode:true,created:Math.floor(now/1000)-3500,
  data:{object:{object:"checkout.session",id:SID}}};
const lineItems={data:[{quantity:1,description:"EU DPP Workspace",price:{id:"price_1TwmD8GqTruSqV8TpAF8dfyA",active:true,livemode:true,currency:"usd",
  product:{id:"prod_dpp_fixture",name:"EU DPP Workspace"}}}]};
const profile={id:"profile_fixture",user_id:"user_fixture",email:"buyer@example.com",
  stripe_customer_id:"cus_fixture",subscription_plan:"dpp_readiness",subscription_status:"active",
  generations_limit:50,generations_used:2,last_grant_session_id:SID};
function fakeFetch({receipt=true,profileRow=profile,activation=true,settlement="available",sessions=[session()]}={}) {
  const calls=[];
  const fetchImpl=async(url,init={})=>{
    calls.push({url:String(url),method:init.method});
    const u=new URL(String(url)), path=u.pathname;
    let data=[];
    if(path.endsWith("/checkout/sessions")) data=sessions;
    else if(path.endsWith("/events")) data=u.searchParams.get("types[]")==="checkout.session.completed"?[event]:[];
    else if(path.endsWith("/line_items")) data=lineItems;
    else if(path.endsWith("/payment_intents/"+PI)) data={id:PI,livemode:true,status:"succeeded",amount:29900,amount_received:29900,currency:"usd",latest_charge:CH};
    else if(path.endsWith("/charges/"+CH)) data={id:CH,livemode:true,payment_intent:PI,status:"succeeded",paid:true,
      amount:29900,amount_captured:29900,currency:"usd",balance_transaction:"txn_fixture",
      refunded:false,amount_refunded:0,disputed:false};
    else if(path.endsWith("/balance_transactions/txn_fixture")) data={id:"txn_fixture",livemode:true,source:CH,
      amount:29900,currency:"usd",status:settlement,fee:900,net:29000,payout:null};
    else if(path.endsWith("/stripe_events")) data=receipt?[{event_id:EVT,event_type:event.type,status:"success",
      session_id:SID,http_status:200,processed_at:"2026-12-05T11:02:00Z"}]:[];
    else if(path.endsWith("/profiles")) data=profileRow?[profileRow]:[];
    else if(path.endsWith("/funnel_events")) data=activation?[{id:"funnel_fixture",event_type:"dpp_loop:merchant_activated",
      timestamp:"2026-12-05T11:03:00Z",metadata:{stripe_session_id:SID}}]:[];
    const isList=path.endsWith("/checkout/sessions")||path.endsWith("/events");
    const body=path.endsWith("/line_items")?lineItems:(isList?{data,has_more:false}:data);
    return new Response(JSON.stringify(body),{status:200});
  };
  return {fetchImpl,calls};
}
const run=async opts=>{
  const mock=fakeFetch(opts);
  const result=await reconcileFullChain({stripeKey:"rk_live_readonly_fixture",supabaseUrl:"https://nhdnkzhtadfkkluiulhs.supabase.co",
    supabaseKey:"service-role-fixture",founderEmails:["owner@example.com","@authichain.test"],days:30,now,fetchImpl:mock.fetchImpl});
  return {result,calls:mock.calls};
};

test("exact one-time DPP purchase passes every evidence gate; all requests are GET",async()=>{
  const {result,calls}=await run();
  assert.equal(result.orders[0].classification,"VERIFIED_CUSTOMER_REVENUE");
  assert.equal(result.verifiedCustomerRevenueCount,1);
  assert.equal(result.totalsByCurrency.usd.grossCents,29900);
  assert.equal(result.orders[0].webhook.eventId,EVT);
  assert.equal(result.orders[0].delivery.timestamp,"2026-12-05T11:03:00Z");
  assert.ok(calls.length>=8);
  assert.ok(calls.every(c=>c.method==="GET"));
});

test("missing webhook receipt, entitlement, or delivery fails closed as paid but unfulfilled",async()=>{
  for(const opts of [{receipt:false},{profileRow:null},{activation:false},{settlement:"pending"}]){
    const {result}=await run(opts);
    assert.equal(result.orders[0].classification,"PAID_UNFULFILLED");
    assert.equal(result.verifiedCustomerRevenueCount,0);
  }
});

test("customer identity mismatch blocks entitlement and revenue attribution",async()=>{
  const {result}=await run({profileRow:{...profile,email:"other@example.com"}});
  assert.equal(result.orders[0].entitlement.verified,false);
  assert.equal(result.orders[0].productAccess.verified,false);
  assert.equal(result.orders[0].classification,"PAID_UNFULFILLED");
});

test("owner smoke, expired, open, and complete-unpaid sessions are separated",async()=>{
  const sessions=[
    session({metadata:{purpose:"paid_smoke_10"}}),
    session({id:"cs_expired",status:"expired",payment_status:"unpaid"}),
    session({id:"cs_open",status:"open",payment_status:"unpaid"}),
    session({id:"cs_unpaid",status:"complete",payment_status:"unpaid"}),
  ];
  const {result}=await run({sessions});
  assert.equal(result.counts.excludedTestOrInternal,1);
  assert.equal(result.counts.expiredUnpaid,1);
  assert.equal(result.counts.openPending,1);
  assert.equal(result.counts.completeUnpaid,1);
  assert.equal(result.verifiedCustomerRevenueCount,0);
});

test("exact product matching rejects another price and invalid lookalike",()=>{
  assert.equal(exactProduct(lineItems),true);
  assert.equal(exactProduct({data:[{quantity:1,price:{id:"price_wrong",active:true,livemode:true,currency:"usd",product:"prod_wrong"}}]}),false);
  assert.equal(exactProduct({data:[{quantity:2,price:{id:"price_1TwmD8GqTruSqV8TpAF8dfyA",active:true,livemode:true,currency:"usd",product:"prod_x"}}]}),false);
});

test("founder exclusions are mandatory and normalized before any network request", async () => {
  assert.deepEqual(
    normalizeFounderEmails([" Owner@Example.com ", "@AuthiChain.com", "owner@example.com"]),
    ["owner@example.com", "@authichain.com"],
  );
  assert.throws(() => normalizeFounderEmails([]), /founder exclusion list is required/);
  const mock = fakeFetch();
  await assert.rejects(
    () => reconcileFullChain({
      stripeKey:"rk_live_readonly_fixture",
      supabaseUrl:"https://nhdnkzhtadfkkluiulhs.supabase.co",
      supabaseKey:"service-role-fixture", days:30, now, fetchImpl:mock.fetchImpl,
    }),
    /founder exclusion list is required/,
  );
  assert.equal(mock.calls.length, 0);
});

test("Stripe 401 fails closed with a scoped-read-permission diagnostic", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({error:{type:"authentication_error"}}), {status:401});
  await assert.rejects(
    () => reconcileFullChain({
      stripeKey:"rk_live_readonly_fixture",
      supabaseUrl:"https://nhdnkzhtadfkkluiulhs.supabase.co",
      supabaseKey:"service-role-fixture", founderEmails:["owner@example.com"], days:30, now, fetchImpl,
    }),
    /STRIPE_FULFILLMENT_READ_KEY.*Read access.*No secret-key fallback/,
  );
});

test("requires a restricted live Stripe key and bounded event-retention window",async()=>{
  await assert.rejects(()=>reconcileFullChain({stripeKey:"sk_live_broad",supabaseUrl:"https://nhdnkzhtadfkkluiulhs.supabase.co",
    supabaseKey:"db",days:30,now,fetchImpl:async()=>new Response("[]")}),/restricted key/);
  await assert.rejects(()=>reconcileFullChain({stripeKey:"rk_live_x",supabaseUrl:"https://nhdnkzhtadfkkluiulhs.supabase.co",
    supabaseKey:"db",founderEmails:["owner@example.com"],days:31,now,fetchImpl:async()=>new Response("[]")}),/1–30 days/);
  await assert.rejects(()=>reconcileFullChain({stripeKey:"rk_live_x",supabaseUrl:"https://attacker.example",
    supabaseKey:"db",days:30,now,fetchImpl:async()=>new Response("[]")}),/outside the configured project origin/);
});
