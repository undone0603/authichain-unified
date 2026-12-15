# Risk-based change, CI, and release gates

Updated 2026-12-15. This document is operational guidance. It does **not** configure or prove GitHub branch protection, required checks, CircleCI account settings, credential scopes, deployment approvals, or production controls. The effective repository rules and explicit owner-held approvals remain authoritative. If this guidance conflicts with an enforced rule or an owner hold, follow the stricter requirement.

## Non-negotiable trust boundaries

- Never execute untrusted pull-request code on a persistent or self-hosted runner that has production credentials, write-capable deployment keys, broad repository tokens, host mounts, privileged network access, or other production authority. Use an eligible hosted ephemeral executor with least privilege, or hold execution until the trust boundary is established.
- Never expose Stripe, Cloudflare, database, signing, production GitHub, or equivalent privileged credentials to pull-request tests. Audit provider-side project variables, contexts, checkout credentials, SSH keys, OIDC trust, fork policy, runner type, and workflow source before describing an executor as credential-isolated.
- A workflow file that omits a secret or context does not prove that project-level credentials are absent. A Docker executor declaration does not, by itself, prove that the hosted execution environment is ephemeral or isolated.
- Do not bypass pull-request protection with administrator overrides, deploy keys, or automation identities. A deploy-key bypass is a permission boundary to audit, not a substitute for reviewed merge controls.
- Preserve financial and production holds, including `humanHold=true` and `production_send=false`. No test, check, merge, or documentation change authorizes a payment, signature, production deployment, or outbound action.

## Exact-commit evidence

- Record the candidate commit SHA. For every executed CI job, verify that the checked-out `HEAD` equals the provider's commit SHA. Keep the provider's actual job status and logs for that exact commit.
- A queued, stale, cancelled, simulated, local-shim, or different-commit result is not a passing check. A skipped job is **not executed test evidence** and must be recorded as skipped, with the reason and the scope decision that permitted it.
- The current CircleCI design uses `.circleci/config.yml` bounded checks that invoke `.circleci/quality-check.sh`; that script checks the checkout against `CIRCLE_SHA1`. Task scoping is delegated to `scripts/ci/ci-scope.mjs`, which is intended to fail closed and run the full task when its decision cannot be established. Re-check those implementations at the candidate SHA before relying on them.
- The current workflow has separate AuthiChain and AgentZ product gates, followed by `main-quality-gate`. The aggregate is a dependency marker, not a replacement for inspecting the upstream jobs. Confirm that every required upstream job actually ran or that any documented skip was legitimate; do not infer test execution from a green aggregate alone.
- Main-branch and sensitive-path changes should receive the full relevant checks. Do not weaken a required check, relabel a skip as success, or remove a gate merely because a provider is unavailable.

## Risk classification

Classify a change by its actual behavior and affected trust boundary, not its filename or title.

### Tier A — documentation-only

Scope: prose, comments, examples, and documentation links that do not alter executable behavior, policy enforcement, permissions, or operational instructions in a way that changes authority.

Acceptance: an authorized maintainer reviews the diff and completes relevant documentation or formatting checks under the repository's actual rules. A documentation-only label does not excuse inaccurate claims about security, CI, or enforcement.

### Tier B — ordinary source and non-privilege-expanding CI maintenance

Scope: application code, ordinary tests, dependency/cache maintenance, job ordering, bounded timeouts, and additions to an already isolated test pipeline, provided the change does not expand access or authority.

Acceptance:
1. Relevant tests and checks pass on the exact candidate SHA.
2. The PR-executing CI trust boundary is established from current provider settings, not inferred from YAML alone.
3. An authorized maintainer accepts the change under the effective repository rules.

A separate qualified security reviewer is not a blanket requirement for every Tier B change unless the actual diff changes a trust boundary or enforced rules require one.

### Tier C — security, money, or operational privilege boundary

Scope: authentication, signatures, authorization, permission scopes, CI runner trust or routing, secret access, branch-protection bypass, automatic merge, payment/checkout/settlement, sensitive customer-data access, and production configuration or deployment.

Acceptance: exact-head appropriate regression and security checks; verified credential and execution isolation; qualified independent human security review; and explicit owner/operator approval for any protected production, payment, or authority change. Preserve independent review as a separate evidence source; the author or executing agent cannot self-certify it.

**Escalation:** A CI change is Tier B only after evidence shows it does not add privilege, secret exposure, write access, privileged contexts, or production effects. If the boundary is uncertain, classify it as Tier C and hold the affected execution or release until the uncertainty is resolved.

## Current CircleCI implementation: what the repository proves

At the current-main snapshot reviewed for this policy, the repository configuration shows:

- Bounded CircleCI task execution through `.circleci/quality-check.sh`, with a wall-clock timeout.
- An exact-checkout revision comparison against `CIRCLE_SHA1`.
- Fail-closed diff scoping in `scripts/ci/ci-scope.mjs`.
- Separate AuthiChain and AgentZ aggregate gates, with a final `main-quality-gate`.
- An isolated synthetic PostgreSQL service for the runtime database attestation job.

These are source-level observations, not a provider security attestation. They do **not** establish CircleCI project settings, actual checkout-key permissions, whether all project credentials are absent, fork-trigger behavior, or hosted-runner isolation. Keep those facts marked **unverified** until an authorized operator or independent reviewer inspects authoritative provider settings and records the result. Do not copy the older six-job migration design or its historical key/ruleset assertions into the current configuration without a fresh review.

## Merge, release, and spend are separate decisions

- A merge requires the effective branch-protection rules, actual required exact-head checks, the applicable risk-tier acceptance, and the owner approval required by current repository policy. Branch creation or a green test run is not merge authorization.
- A successful merge does not authorize deployment, signing, payment activation, customer-data processing, or outbound messages. Production release requires its own explicit authorization, protected controls, post-release evidence, and rollback plan.
- Do not enable unattended merge or bypass protections to compensate for unavailable CI. If a required check cannot be run or verified, report it as unavailable and hold the merge.
- Maintain the no-unexpected-spend policy. No paid upgrade, overage, new infrastructure, or recurring service is authorized by this document. Check the currently designated CircleCI credit reserve before any cost-bearing run; a budget threshold is not security evidence.

## Evidence record

For each reviewable candidate, retain:

- PR and branch, exact head SHA, base SHA, and touched paths.
- Risk tier and a short behavior-based rationale.
- Executor identity and the evidence supporting its trust boundary.
- Actual test/job statuses, logs, and any skipped, unavailable, or failed checks with reasons.
- Authorized maintainer acceptance and, for Tier C, the independent reviewer and approval evidence.
- A separate deployment/payment decision, including whether it remains on HOLD.

Internal progress does not equal authorization. Test success does not equal independent acceptance. An agent's claim does not equal proof.
