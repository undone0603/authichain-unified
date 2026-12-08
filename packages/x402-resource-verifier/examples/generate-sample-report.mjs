import { writeFile } from "node:fs/promises";
import { assessResource,createManifest,preserveEvidence,renderCustomerReport } from "../index.mjs";
const reviewedAt="2026-12-07T00:00:00.000Z";
const evidence=preserveEvidence([
  {id:"owner",kind:"maintainer_authorization",content:JSON.stringify({repository:"acme/service",permissions:{admin:true},checkedCommit:"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"})},
  {id:"docs",kind:"official_documentation",sourceUrl:"https://docs.example",content:"sample docs snapshot"},
  {id:"repo",kind:"commit_history",content:"sample repo activity"},
  {id:"ci",kind:"ci_run",content:"sample exact-head CI"}
],reviewedAt);
const submission={
  name:"Sample x402 resource",url:"https://service.example",
  source:{repositoryUrl:"https://github.com/acme/service",commitSha:"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",ownershipEvidenceIds:["owner"]},
  documentation:{urls:["https://docs.example"],evidenceIds:["docs"]},
  activity:{evidenceIds:["repo","ci"],ciConclusion:"success",testedCommitSha:"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
  network:{networkName:"Base",chainId:8453,transactionHash:"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",rpcEvidenceId:"not-collected"},
  settlementClaimed:true,measurementDefinition:"Finalized x402 protocol settlements",
  settlementClaims:[{id:"sample-unverified",measurementType:"protocol_settlement",protocolVerified:false,finalized:false,chainId:8453,transactionHash:"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",asset:"USDC",amount:"0.05",paymentRequestId:"sample-request",receiptEvidenceId:"not-collected"}]
};
const assessment=assessResource(submission,evidence,{reviewedAt,verifyEvidence:()=>true});
const manifest=createManifest(assessment);
const report=renderCustomerReport(manifest);
await writeFile(new URL("./sample-customer-report.md",import.meta.url),report,"utf8");
process.stdout.write("Wrote deterministic synthetic report: "+manifest.digest+"\n");
