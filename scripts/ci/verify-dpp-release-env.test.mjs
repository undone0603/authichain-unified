import {test} from "node:test";
import assert from "node:assert/strict";
import {assertPolicy,verifyEnvironment} from "./verify-dpp-release-env.mjs";
const ok=()=>({name:"production-supabase",deployment_branch_policy:{protected_branches:true,custom_branch_policies:false},can_admins_bypass:false,protection_rules:[{type:"branch_policy"},{type:"required_reviewers",reviewers:[{type:"User",id:1}]}]});
test("keeps existing release preflight compatible when the API omits the bypass field",()=>{
  const env={...ok()}; delete env.can_admins_bypass;
  assert.equal(assertPolicy(env),true);
});
test("reports API-confirmed administrator bypass disabled when exposed",()=>{
  assert.equal(assertPolicy(ok()),true);
  assert.equal(assertPolicy(ok(),{}).adminBypassEvidence,"api_verified_disabled");
});
test("migration gate requires recent, hashed operator evidence when GitHub API omits the bypass field",()=>{
  const env={...ok()}; delete env.can_admins_bypass;
  assert.throws(()=>assertPolicy(env,{}),/administrator attestation/);
  const evidence={disabled:"true",evidenceSha256:"a".repeat(64),verifiedAt:"2026-12-20T10:00:00.000Z"};
  assert.equal(assertPolicy(env,evidence,new Date("2026-12-20T10:01:00.000Z")).adminBypassEvidence,"protected_admin_attestation");
  assert.throws(()=>assertPolicy(env,{...evidence,verifiedAt:"2026-11-01T00:00:00.000Z"},new Date("2026-12-20T10:01:00.000Z")),/administrator attestation/);
});
test("rejects absent, unprotected and custom branch environment",()=>{
  for(const bad of [null,{...ok(),name:"Production"},{...ok(),deployment_branch_policy:{protected_branches:false,custom_branch_policies:false}},{...ok(),deployment_branch_policy:{protected_branches:true,custom_branch_policies:true}},{...ok(),can_admins_bypass:true},{...ok(),can_admins_bypass:undefined},{...ok(),protection_rules:null},{...ok(),protection_rules:[{type:"branch_policy"}]},{...ok(),protection_rules:[{type:"required_reviewers",reviewers:[]}]}])
    assert.throws(()=>assertPolicy(bad),/production-supabase/);
});
test("reads exact GitHub environment without modifying it",async()=>{
  let url="";
  const result=await verifyEnvironment({token:"test",fetchImpl:async u=>(url=u,{ok:true,json:async()=>ok()})});
  assert.equal(result,true);
  assert.equal(url,"https://api.github.com/repos/undone0603/authichain-unified/environments/production-supabase");
  const noField={...ok()}; delete noField.can_admins_bypass;
  const releasePreflight=await verifyEnvironment({token:"test",fetchImpl:async()=>({ok:true,json:async()=>noField})});
  assert.equal(releasePreflight,true);
});
test("fails closed on unavailable environment API",async()=>{
  await assert.rejects(verifyEnvironment({token:"test",fetchImpl:async()=>({ok:false,status:403})}),/HTTP 403/);
});
