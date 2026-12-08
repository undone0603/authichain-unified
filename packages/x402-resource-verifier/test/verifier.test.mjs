import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { preserveEvidence, assessResource, createManifest, signManifest, verifyManifestSignature, approveListing, detectRecheckTriggers, renderCustomerReport } from "../index.mjs";

const assess = (s,e,options={}) => assessResource(s,e,{...options,verifyEvidence:()=>true});

function fixture() {
  const evidence = preserveEvidence([
    {id:"owner",kind:"maintainer_authorization",content:JSON.stringify({repository:"example/service",permissions:{admin:true},checkedCommit:"a".repeat(40)})},
    {id:"docs",kind:"official_documentation",sourceUrl:"https://docs.example.test",content:"official docs snapshot"},
    {id:"repo",kind:"commit_history",content:"commit history"},
    {id:"ci",kind:"ci_run",content:"successful exact-head CI"},
    {id:"rpc",kind:"rpc_observation",content:JSON.stringify({chainId:8453,blockNumber:100,transactionHash:"b".repeat(64)})},
    {id:"receipt",kind:"protocol_settlement_receipt",content:JSON.stringify({protocol:"x402",status:"settled",finalized:true,chainId:8453,transactionHash:"b".repeat(64),asset:"USDC",amount:"0.05",paymentRequestId:"req-1"})}
  ],"2026-12-07T00:00:00.000Z");
  const submission = {
    name:"Example x402 service",url:"https://example.test",category:"payment-service",
    source:{repositoryUrl:"https://github.com/example/service",commitSha:"a".repeat(40),ownershipEvidenceIds:["owner"]},
    documentation:{urls:["https://docs.example.test"],evidenceIds:["docs"]},
    activity:{evidenceIds:["repo","ci"],ciConclusion:"success",testedCommitSha:"a".repeat(40)},
    network:{networkName:"Base",chainId:8453,transactionHash:"b".repeat(64),rpcEvidenceId:"rpc"},
    settlementClaimed:true,measurementDefinition:"Finalized x402 protocol settlements",
    settlementClaims:[{id:"settlement-1",measurementType:"protocol_settlement",protocolVerified:true,finalized:true,
      chainId:8453,transactionHash:"b".repeat(64),asset:"USDC",amount:"0.05",paymentRequestId:"req-1",receiptEvidenceId:"receipt"}]
  };
  return {evidence,submission};
}

test("preserves evidence bytes and computes SHA-256",()=>{
  const [item]=preserveEvidence([{id:"a",kind:"source",content:"abc"}]);
  assert.equal(item.sha256,"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(Buffer.from(item.contentBase64,"base64").toString(),"abc");
});
test("rejects a supplied digest that does not match preserved bytes",()=>{
  assert.throws(()=>preserveEvidence([{id:"a",kind:"source",content:"abc",sha256:"0".repeat(64)}]),/evidence_hash_mismatch/);
});
test("passes all five domains only with evidence for every gate",()=>{
  const {evidence,submission}=fixture(); const a=assess(submission,evidence);
  assert.equal(a.score,100); assert.equal(a.status,"verified_eligible");
});
test("rejects wallet transfers and API request counts as settlement proof",()=>{
  const {evidence,submission}=fixture(); submission.settlementClaims[0].measurementType="wallet_transfer";
  const a=assess(submission,evidence); assert.equal(a.domains.settlementClaims.status,"fail");
});
test("rejects settlement claims without a preserved protocol receipt",()=>{
  const {evidence,submission}=fixture(); submission.settlementClaims[0].receiptEvidenceId="missing";
  assert.equal(assess(submission,evidence).domains.settlementClaims.status,"fail");
});
test("requires Ed25519 signature and independent appraisal before listing",()=>{
  const {evidence,submission}=fixture(), a=assess(submission,evidence);
  const m=createManifest(a,{repository:submission.source.repositoryUrl,commit:submission.source.commitSha});
  const keys=generateKeyPairSync("ed25519");
  const privateKeyPem=keys.privateKey.export({type:"pkcs8",format:"pem"}).toString();
  const publicKeyPem=keys.publicKey.export({type:"spki",format:"pem"}).toString();
  const signed=signManifest(m,{privateKeyPem,keyId:"test-key-1"});
  assert.equal(verifyManifestSignature(signed,publicKeyPem),true);
  assert.equal(approveListing(signed,{reviewerId:"independent-reviewer",independentOfOperator:true,decision:"approve",manifestDigest:signed.digest},publicKeyPem).publishable,true);
  assert.equal(approveListing(signed,{reviewerId:"operator",independentOfOperator:false,decision:"approve",manifestDigest:signed.digest},publicKeyPem).publishable,false);
});
test("detects source, network and settlement changes for recheck",()=>{
  const p={source:{commitSha:"a"},network:{chainId:1},settlementClaims:[{id:"one"}]};
  const c={source:{commitSha:"b"},network:{chainId:8453},settlementClaims:[{id:"two"}]};
  const r=detectRecheckTriggers(p,c);
  assert.equal(r.recheckRequired,true); assert.deepEqual(r.changedDomains,["source","network","settlement"]);
});
test("detects evidence digest changes and requires a fresh appraisal",()=>{
  const previous={evidence:[{id:"rpc",sha256:"a".repeat(64)}],collectorConfiguration:{rpcVersion:"1"}};
  const current={evidence:[{id:"rpc",sha256:"b".repeat(64)}],collectorConfiguration:{rpcVersion:"2"}};
  const result=detectRecheckTriggers(previous,current);
  assert.equal(result.recheckRequired,true);
  assert.deepEqual(result.changedDomains,["evidence","collector_configuration"]);
});
test("renders a customer report with domain results and limitations",()=>{
  const {evidence,submission}=fixture(), m=createManifest(assess(submission,evidence));
  const report=renderCustomerReport(m);
  assert.match(report,/AuthiChain x402 Resource Verification Report/);
  assert.match(report,/Settlement assessment/); assert.match(report,/not a security audit/);
});
