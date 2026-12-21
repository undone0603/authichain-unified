#!/usr/bin/env node
/** Fail-closed read-only GitHub environment policy probe. */
import {pathToFileURL} from "node:url";
export const REPO = "undone0603/authichain-unified";
export const ENV = "production-supabase";
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_ATTESTATION_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function assertPolicy(env, adminBypassAttestation, now = new Date()) {
  const reviewerRule = Array.isArray(env?.protection_rules)
    ? env.protection_rules.find(rule => rule?.type === "required_reviewers")
    : null;
  if(env?.name!==ENV || env?.deployment_branch_policy?.protected_branches!==true ||
     env?.deployment_branch_policy?.custom_branch_policies!==false ||
     !reviewerRule || !Array.isArray(reviewerRule.reviewers) || reviewerRule.reviewers.length===0)
    throw new Error("Protected production-supabase environment must restrict deployment to protected branches and require reviewers");

  // Existing release preflights call this helper before entering the protected
  // environment, so they cannot read environment-only attestation secrets.
  // The migration gate passes an explicit object and therefore opts into the
  // stricter fallback check whenever GitHub omits can_admins_bypass.
  if (Object.prototype.hasOwnProperty.call(env, "can_admins_bypass")) {
    if (env.can_admins_bypass !== false)
      throw new Error("Administrator bypass is enabled or not explicitly disabled for production-supabase");
    return adminBypassAttestation === undefined
      ? true
      : {adminBypassEvidence: "api_verified_disabled"};
  }
  if (adminBypassAttestation === undefined) return true;

  const attestation = adminBypassAttestation && typeof adminBypassAttestation === "object"
    ? adminBypassAttestation
    : {};
  const verifiedAt = Date.parse(attestation.verifiedAt || "");
  const evidenceSha256 = String(attestation.evidenceSha256 || "");
  if (
    attestation.disabled !== "true" ||
    !SHA256.test(evidenceSha256) ||
    !Number.isFinite(verifiedAt) ||
    verifiedAt > now.getTime() + 5 * 60 * 1000 ||
    now.getTime() - verifiedAt > MAX_ATTESTATION_AGE_MS
  ) {
    throw new Error(
      "Administrator bypass setting for production-supabase is not exposed by the environment API; a fresh protected administrator attestation and evidence SHA-256 are required"
    );
  }
  return {adminBypassEvidence: "protected_admin_attestation"};
}

export async function verifyEnvironment({
  token,
  repo = REPO,
  fetchImpl = fetch,
  adminBypassAttestation,
}) {
  if(!token||repo!==REPO)throw new Error("Missing GitHub identity");
  const res=await fetchImpl("https://api.github.com/repos/"+REPO+"/environments/"+ENV,{
    headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github+json",
             "X-GitHub-Api-Version":"2022-11-28"}
  });
  if(!res.ok)throw new Error("Protected environment read HTTP "+res.status);
  return assertPolicy(await res.json(), adminBypassAttestation);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const attestationNames = [
    "AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_DISABLED",
    "AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_EVIDENCE_SHA256",
    "AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_VERIFIED_AT",
  ];
  const hasAdminBypassAttestation = attestationNames.some(name =>
    Object.prototype.hasOwnProperty.call(process.env, name));
  verifyEnvironment({
    token:process.env.GH_TOKEN,
    repo:process.env.REPOSITORY,
    ...(hasAdminBypassAttestation ? {
      adminBypassAttestation:{
        disabled:process.env.AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_DISABLED,
        evidenceSha256:process.env.AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_EVIDENCE_SHA256,
        verifiedAt:process.env.AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_VERIFIED_AT,
      },
    } : {}),
  })
    .then(result=>console.log("Protected production-supabase environment verified:",
      JSON.stringify(result)))
    .catch(err=>{console.error("::error::"+err.message);process.exitCode=1});
}
