#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const policyPath = resolve(here, "../../docs/governance/assurance-policy.v1.json");
const policy = JSON.parse(readFileSync(policyPath, "utf8"));

const failures = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
};
const unique = values =>
  Array.isArray(values) && new Set(values).size === values.length;
const required = (values, expected) =>
  Array.isArray(values) && expected.every(value => values.includes(value));

check(policy.charter_id === "urn:authichain:assurance-charter:1.0", "unexpected charter_id");
check(policy.version === "1.0.0", "unexpected policy version");
check(
  policy.publication_state === "proposed_pending_owner_merge",
  "policy must remain proposed until owner adoption",
);
check(
  policy.enforcement_state === "repository_code_added_not_production_deployed",
  "policy must distinguish repository code from production deployment",
);

const domains = policy.authority_domains || [];
check(domains.length === 2, "exactly two authority domains are required");
check(
  unique(domains.map(domain => domain.id)),
  "authority domain IDs must be unique",
);
check(
  domains.some(domain => domain.id === "authichain-root") &&
    domains.some(domain => domain.id === "agentz-assurance"),
  "AuthiChain and AgentZ authority domains must both be declared",
);
check(
  domains.find(domain => domain.id === "agentz-assurance")?.signing_identity?.separate_custody_established === false,
  "AgentZ key custody must remain explicitly unproven",
);
check(
  domains.find(domain => domain.id === "agentz-assurance")?.signing_identity?.distinct_from_authichain_issuer_key === true,
  "AgentZ signing identity must remain distinct from the AuthiChain issuer key",
);

const roles = policy.role_separation || {};
check(unique(roles.roles), "role names must be unique");
for (const pair of roles.prohibited_role_combinations_within_one_case || []) {
  check(pair.length === 2 && pair[0] !== pair[1], "invalid prohibited role pair");
  check(
    pair.every(role => roles.roles.includes(role)),
    "prohibited role pair references an undeclared role",
  );
}
check(
  roles.distinct_authichain_and_agentz_signing_keys_required === true,
  "distinct authority keys are mandatory",
);
check(
  roles.shared_control_disclosure_required === true,
  "shared control must be disclosed",
);
check(
  roles.common_control_prevents_independent_third_party_claim === true,
  "common control must block an unsupported independence claim",
);

const evaluator = policy.evaluator_authority || {};
check(
  required(evaluator.agentz_may || [], [
    "execute_authorized_tests",
    "collect_and_hash_evidence",
    "publish_signed_evaluation_records",
    "refuse_or_hold_out_of_scope_or_unsafe_tests",
  ]),
  "AgentZ evaluator permissions are incomplete",
);
check(
  required(evaluator.agentz_may_not || [], [
    "self_grant_new_authority",
    "alter_original_evidence",
    "claim_accreditation_without_scope_evidence",
    "issue_independent_certification_for_related_party_subjects",
    "act_as_appeal_authority_for_its_own_decision",
  ]),
  "AgentZ evaluator prohibitions are incomplete",
);

const independence = policy.independence_policy || {};
check(
  independence.authichain_assessing_own_product === "first_party_self_assessment",
  "AuthiChain self-assessment must be labelled first-party",
);
check(
  independence.agentz_assessing_authichain_product_under_common_or_unproven_separate_control ===
    "related_party_self_assessment",
  "AgentZ/AuthiChain related-party assessment label is required",
);
check(
  independence.independent_certification_when_conflict_unresolved === "blocked",
  "unresolved conflicts must block independent certification",
);

check(
  required(policy.claim_levels || [], [
    "registered",
    "issuer_attested",
    "cryptographically_verified",
    "lifecycle_current",
    "evidence_assessed",
    "independently_reproduced",
    "conformity_certified",
    "accredited_assessment",
    "externally_recognized",
  ]),
  "claim-level vocabulary is incomplete",
);

const targetLifecycle = policy.certificate_lifecycle_target || [];
const v01Lifecycle = policy.current_attestation_lifecycle_supported_by_v0_1 || [];
check(unique(targetLifecycle), "target certificate lifecycle values must be unique");
check(unique(v01Lifecycle), "v0.1 lifecycle values must be unique");
check(
  required(v01Lifecycle, ["active", "revoked", "expired", "superseded"]),
  "v0.1 lifecycle support must remain explicitly represented",
);
check(
  targetLifecycle.includes("contested") && targetLifecycle.includes("under_review"),
  "target certificate lifecycle must include contest and review states",
);
check(
  !v01Lifecycle.includes("contested") && !v01Lifecycle.includes("under_review"),
  "do not imply v0.1 already implements the broader certificate workflow",
);

const publication = policy.publication_rules || {};
for (const name of [
  "registration_is_not_attestation",
  "signature_is_not_truth",
  "signature_is_not_physical_authenticity",
  "missing_record_is_not_counterfeit",
  "public_status_requires_durable_status_source",
  "registry_outage_fails_closed_for_required_checks",
  "historical_events_are_append_only",
]) {
  check(publication[name] === true, "mandatory publication rule missing: " + name);
}

const recognition = policy.external_recognition || {};
check(recognition.opt_in_and_scope_specific === true, "recognition must be scope-specific");
check(
  recognition.accreditation_claim_requires_current_scope_evidence === true,
  "accreditation requires current scope evidence",
);
check(
  recognition.body_name_alone_is_insufficient === true,
  "an accreditation body's name alone is insufficient",
);
const operations = policy.assessment_operations || {};
check(operations.api_mounted_in_repository === true, "AgentZ assurance API is not declared");
check(operations.public_intake_enabled_by_default === false, "public intake must be disabled by default");
check(operations.external_checkpointing === "not implemented", "external event-chain checkpoint status must be explicit");
check(operations.production_deployment === "not performed", "production deployment must not be implied");
check(
  typeof operations.reviewer_assignment === "string" &&
    operations.reviewer_assignment.includes("signs exact-case and exact-scope acceptance"),
  "reviewer nomination must require a signed exact-scope acceptance",
);
check(operations.appeal_requires_accepted_role === true, "appeal decisions must require a signed accepted role");
check(
  required(recognition.required_fields || [], [
    "recognizing_party",
    "recognized_issuer",
    "credential_type",
    "scheme_id",
    "scheme_version",
    "activity_scope",
    "valid_from",
    "valid_until",
    "withdrawal_mechanism",
  ]),
  "external-recognition record fields are incomplete",
);

check(
  required(policy.adoption_gates || [], [
    "owner_merge_of_charter_and_policy",
    "distinct_public_authority_identifiers",
    "distinct_key_custody_and_dual_adoption_signatures",
    "published_role_and_conflict_register",
    "runtime_enforcement_and_tests",
    "independent_reproduction_and_appeal_capacity",
  ]),
  "adoption gates are incomplete",
);

if (failures.length) {
  for (const failure of failures) process.stderr.write("FAIL: " + failure + "\n");
  process.exitCode = 1;
} else {
  process.stdout.write("PASS: assurance policy invariants validated (reference policy only; runtime not bound)\n");
}
