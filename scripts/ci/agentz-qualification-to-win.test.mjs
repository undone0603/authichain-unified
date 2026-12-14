import test from 'node:test';
import assert from 'node:assert/strict';
import { PRICES, qualifyBuyer, quoteReadiness, reconcilePaidFulfillment, evidenceDigest } from './agentz-qualification-to-win.mjs';
const e=(id,more={})=>({id,evidenceUrl:'https://evidence.example/'+id,observedAt:'2026-11-12T18:00:00Z',verifiedBy:'operator_and_source',...more});
const buyer={buyerCompany:'Synthetic Example',buyerContact:'Synthetic Buyer',humanReply:e('reply',{kind:'human',expressedNeed:true}),budgetEvidence:e('budget',{approved:true,currency:'USD',approvedCents:150000}),authorityEvidence:e('authority',{canCommit:true}),suppressionCheckedAt:'2026-11-12',doNotContact:false};
const paid={packageId:'mcp_a2a_build',buyerAuthorization:e('buyer',{accepted:true,buyerId:'nonfounder'}),checkoutEvidence:e('session',{status:'complete',payment_status:'paid',amount_total:150000,payment_intent:'pi_1'}),paymentIntentEvidence:e('pi',{id:'pi_1',status:'succeeded',amount_received:150000,latest_charge:'ch_1'}),balanceTransactionEvidence:e('balance',{source:'ch_1',status:'available',amount:145000}),nonFounderEvidence:e('outside',{independentBuyer:true,buyerId:'nonfounder'}),fulfillmentEvidence:e('delivery',{accepted:true,artifactSha256:'sha256:'+'a'.repeat(64)}),payoutEvidence:e('payout',{status:'paid',reconciledToBank:true,amount:145000})};
const pilotBuyer={...buyer,buyerCompany:'Synthetic Listing Buyer',budgetEvidence:e('pilot-budget',{approved:true,currency:'USD',approvedCents:7500})};
const pilotPaid={packageId:'public_mcp_x402_listing_verification_pilot',buyerAuthorization:e('pilot-buyer',{accepted:true,buyerId:'external-pilot-buyer'}),checkoutEvidence:e('pilot-session',{status:'complete',payment_status:'paid',amount_total:7500,payment_intent:'pi_pilot'}),paymentIntentEvidence:e('pilot-pi',{id:'pi_pilot',status:'succeeded',amount_received:7500,latest_charge:'ch_pilot'}),balanceTransactionEvidence:e('pilot-balance',{source:'ch_pilot',status:'available',amount:7200}),nonFounderEvidence:e('pilot-outside',{independentBuyer:true,buyerId:'external-pilot-buyer'}),fulfillmentEvidence:e('pilot-delivery',{accepted:true,artifactSha256:'sha256:'+'b'.repeat(64)}),payoutEvidence:e('pilot-payout',{status:'paid',reconciledToBank:true,amount:7200})};

test('missing evidence is unverified',()=>assert.equal(qualifyBuyer().status,'UNVERIFIED'));
test('bot ack is not human interest',()=>assert.equal(qualifyBuyer({...buyer,humanReply:e('auto',{kind:'automated',expressedNeed:true})}).status,'UNVERIFIED'));
test('qualified evidence passes',()=>assert.equal(qualifyBuyer(buyer).status,'EVIDENCE_CONSISTENT_UNATTESTED'));
test('insufficient budget rejected',()=>assert.equal(qualifyBuyer({...buyer,budgetEvidence:e('low',{approved:true,currency:'USD',approvedCents:149999})}).status,'UNVERIFIED'));
test('DNC rejected',()=>assert.equal(qualifyBuyer({...buyer,doNotContact:true}).status,'UNVERIFIED'));
test('agent self-claim rejected',()=>assert.equal(qualifyBuyer({...buyer,authorityEvidence:e('a',{canCommit:true,verifiedBy:'agent_claim_only'})}).status,'UNVERIFIED'));
test('missing authority rejected',()=>assert.equal(qualifyBuyer({...buyer,authorityEvidence:null}).status,'UNVERIFIED'));
test('operator hold prevents quote release',()=>assert.equal(quoteReadiness({buyerEvidence:buyer,packageId:'mcp_a2a_build',priceCents:150000}).status,'HOLD'));
test('quote review never creates payment',()=>assert.equal(quoteReadiness({buyerEvidence:buyer,packageId:'mcp_a2a_build',priceCents:150000,scopeVersion:'v1',sowAcceptance:e('sow',{accepted:true,scopeVersion:'v1'}),operatorHoldReleased:true,productionSendEnabled:true}).createsCharge,false));
test('wrong price rejected',()=>assert.equal(quoteReadiness({buyerEvidence:buyer,packageId:'mcp_a2a_build',priceCents:0}).status,'HOLD'));
test('complete synthetic outside payment passes only with bank proof',()=>{const r=reconcilePaidFulfillment(paid);assert.equal(r.win,false);assert.equal(r.status,'EVIDENCE_CONSISTENT_UNATTESTED');assert.equal(r.automaticCrmClose,false)});
test('zero dollar paid session not sale',()=>assert.equal(reconcilePaidFulfillment({...paid,checkoutEvidence:e('free',{status:'complete',payment_status:'paid',amount_total:0,payment_intent:null})}).win,false));
test('open unpaid session not sale',()=>assert.equal(reconcilePaidFulfillment({...paid,checkoutEvidence:e('unpaid',{status:'open',payment_status:'unpaid',amount_total:150000})}).win,false));
test('founder payment not sale',()=>assert.equal(reconcilePaidFulfillment({...paid,nonFounderEvidence:e('outside',{independentBuyer:false,buyerId:'nonfounder'})}).win,false));
test('no delivery not win',()=>assert.equal(reconcilePaidFulfillment({...paid,fulfillmentEvidence:null}).win,false));
test('paid Stripe payout without bank matching not win',()=>assert.equal(reconcilePaidFulfillment({...paid,payoutEvidence:e('payout',{status:'paid',reconciledToBank:false,amount:145000})}).win,false));
test('wrong payment intent not win',()=>assert.equal(reconcilePaidFulfillment({...paid,paymentIntentEvidence:e('pi',{id:'pi_wrong',status:'succeeded',amount_received:150000,latest_charge:'ch_1'})}).win,false));
test('stable evidence digest',()=>assert.equal(evidenceDigest({a:1}),evidenceDigest({a:1})));
test('forged human need, budget, and authority never enable outbound send',()=>{const q=qualifyBuyer(buyer);assert.equal(q.sendAuthorized,false);assert.equal(q.paymentAuthorized,false);assert.equal(q.status,'EVIDENCE_CONSISTENT_UNATTESTED')});
test('even complete claimed quote cannot authorize payment',()=>{const q=quoteReadiness({buyerEvidence:buyer,packageId:'mcp_a2a_build',priceCents:150000,scopeVersion:'v1',sowAcceptance:e('sow',{accepted:true,scopeVersion:'v1'}),operatorHoldReleased:true,productionSendEnabled:true});assert.equal(q.status,'HOLD');assert.equal(q.createsCharge,false)});

test('the $75 public MCP/x402 pilot is a distinct one-time price in the sales gate',()=>{
 assert.equal(PRICES.public_mcp_x402_listing_verification_pilot,7500);
});
test('the $75 pilot accepts only human buyer evidence and at least $75 approved budget',()=>{
 assert.equal(qualifyBuyer(pilotBuyer,PRICES.public_mcp_x402_listing_verification_pilot).status,'EVIDENCE_CONSISTENT_UNATTESTED');
 assert.equal(qualifyBuyer({...pilotBuyer,budgetEvidence:e('under-budget',{approved:true,currency:'USD',approvedCents:7499})},7500).status,'UNVERIFIED');
 assert.equal(qualifyBuyer({...pilotBuyer,humanReply:e('bot',{kind:'automated',expressedNeed:true})},7500).status,'UNVERIFIED');
});
test('$75 quote readiness stays on HOLD and never creates a charge',()=>{
 const r=quoteReadiness({buyerEvidence:pilotBuyer,packageId:'public_mcp_x402_listing_verification_pilot',priceCents:7500,scopeVersion:'listing-v1'});
 assert.equal(r.status,'HOLD'); assert.equal(r.createsCharge,false);
 assert.ok(r.missing.includes('accepted_sow'));
 assert.ok(r.missing.includes('outbound_authorization'));
});
test('even a complete claimed $75 quote cannot authorize a send or payment',()=>{
 const r=quoteReadiness({buyerEvidence:pilotBuyer,packageId:'public_mcp_x402_listing_verification_pilot',priceCents:7500,scopeVersion:'listing-v1',sowAcceptance:e('pilot-sow',{accepted:true,scopeVersion:'listing-v1'}),operatorHoldReleased:true,productionSendEnabled:true});
 assert.equal(r.status,'HOLD'); assert.equal(r.createsCharge,false);
});
test('claimed $75 payment plus fulfillment remains unattested until an independent verifier confirms it',()=>{
 const r=reconcilePaidFulfillment(pilotPaid);
 assert.equal(r.status,'EVIDENCE_CONSISTENT_UNATTESTED'); assert.equal(r.win,false); assert.equal(r.automaticCrmClose,false);
});
test('a zero-dollar or mispriced $75 pilot checkout is not a sale',()=>{
 const zero=reconcilePaidFulfillment({...pilotPaid,checkoutEvidence:e('zero',{status:'complete',payment_status:'paid',amount_total:0,payment_intent:'pi_pilot'}),paymentIntentEvidence:e('zero-pi',{id:'pi_pilot',status:'succeeded',amount_received:0,latest_charge:'ch_pilot'})});
 const wrong=reconcilePaidFulfillment({...pilotPaid,checkoutEvidence:e('wrong',{status:'complete',payment_status:'paid',amount_total:7501,payment_intent:'pi_pilot'}),paymentIntentEvidence:e('wrong-pi',{id:'pi_pilot',status:'succeeded',amount_received:7501,latest_charge:'ch_pilot'})});
 assert.equal(zero.win,false); assert.equal(wrong.win,false);
 assert.ok(zero.missing.includes('nonzero_checkout_linked_to_pi'));
 assert.ok(wrong.missing.includes('nonzero_checkout_linked_to_pi'));
});
test('founder payment and unaccepted delivery cannot qualify the $75 pilot',()=>{
 const founder=reconcilePaidFulfillment({...pilotPaid,nonFounderEvidence:e('founder',{independentBuyer:false,buyerId:'external-pilot-buyer'})});
 const unaccepted=reconcilePaidFulfillment({...pilotPaid,fulfillmentEvidence:e('not-accepted',{accepted:false,artifactSha256:'sha256:'+'b'.repeat(64)})});
 assert.equal(founder.win,false); assert.ok(founder.missing.includes('outside_buyer'));
 assert.equal(unaccepted.win,false); assert.ok(unaccepted.missing.includes('accepted_fulfillment_digest'));
});
