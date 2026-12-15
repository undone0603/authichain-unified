# Change, CI, and release gates

Status: operational guidance only. This document does not configure GitHub rulesets, CircleCI project settings, credentials, deployments, or release permissions.

## Repository-control snapshot

Observed 2026-12-15 against `main` at `70d142a92c14e771eabcc1457f00e9eb90a8d56d`. Recheck controls at the time of each change; this snapshot is not a durable attestation.

- `main` is protected and requires pull requests.
- The active repository rulesets include `main-no-direct-push`, `main-no-direct-push-no-bypass`, and `main-require-circleci-quality-gate`.
- The two pull-request rulesets reported no configured bypass actors and `current_user_can_bypass=never`. The required-status ruleset uses strict status checks and requires exactly `ci/circleci: main-quality-gate`.
- The pull-request rulesets report **zero required approving reviews** and do not require code-owner approval. Thread resolution is required by the no-bypass ruleset. Therefore, protected-branch status alone does not prove that an independent human reviewer approved a change.

The current `.circleci/config.yml` is the authoritative pipeline definition. It has bounded quality, typecheck, worker-test, other-test, build, extras, AgentZ, AgentZ buyer-response, and isolated runtime-PostgreSQL jobs, with separate AuthiChain and AgentZ gates feeding `main-quality-gate`. `.circleci/quality-check.sh` checks that checkout `HEAD` equals `CIRCLE_SHA1`, falls back to the full task when scope detection fails, and allows a scoped skip only when the repository's scope script identifies the task as unaffected. The configured task deadline fails the job on expiry; automatic retries are not part of this gate.

The source configuration declares Docker-based test executors, synthetic PostgreSQL credentials for the test sidecar, and no production deployment job or attached production context. **This source-level inspection does not verify CircleCI project-level environment variables, contexts, SSH/checkout keys, OIDC trust, fork policies, or the provider's actual execution settings.** Those settings remain unverified until an authorized operator inspects them directly. Never infer credential isolation solely from the YAML.

## Classify by behavior, not filename

### Tier A — documentation-only

Scope: wording, comments, examples, and documentation with no executable behavior, permission, policy, or security consequence.

Acceptance: maintainer reviews the diff and performs any relevant link, formatting, or documentation checks. A separate security approval is not a blanket requirement.

### Tier B — ordinary source and non-privilege-expanding CI

Scope: ordinary application code, tests, and CI maintenance that stays within an already verified, credential-isolated execution boundary.

Acceptance: relevant checks pass on the exact candidate SHA; any new aggregate is verified; an authorized maintainer records acceptance; and the actual protected-branch rules are satisfied.

A CI change is Tier B only after the executor and credential boundary have been verified. A source-only review or green job does not establish the provider's project settings.

### Tier C — trust, authority, money, or production boundary

Scope: authentication, signatures, authorization, secret or token scope, runner trust/routing, checkout permissions, OIDC trust, branch-rule bypass, automatic merge, customer-data access, payments, or production configuration/deployment.

Acceptance: exact-head regression and security checks; verified executor and credential isolation; attributable approval from a qualified independent human reviewer; and separate owner/operator authorization for any live payment, production, signing, or outbound action.

If the change's privilege impact or execution boundary is uncertain, hold it at Tier C until resolved. A change is classified by its actual effects, not by whether it is a YAML or documentation-only diff.

## CI evidence and execution boundary

- Do not run untrusted pull-request code on persistent or self-hosted runners that can access production credentials, signing material, privileged host mounts, broad write tokens, or production networks.
- Do not attach production contexts, payment credentials, signing secrets, or broad repository-write credentials to ordinary PR test jobs. If source checkout requires a key, prefer a dedicated, single-repository, read-only credential and independently verify its actual scope.
- Independently inventory CircleCI project variables, contexts, checkout keys, SSH keys, OIDC trust, fork-trigger policy, and executor type before declaring the provider environment credential-isolated. Never record secret values in the evidence packet.
- Require the status for the exact candidate commit. A different-SHA pass, stale result, local run, simulated result, cancelled run, queued/pending job, or unexplained skip is not a pass. A documented scope skip is acceptable only when the exact-head scope script proves the task is unaffected; record that reason.
- Do not remove, rename, or weaken an enforced required check to make a merge green. Do not add automatic retries that can hide an intermittent failure or turn an unknown result into acceptance.
- Keep CI credential-free and non-deploying. Use a separate, explicitly authorized release workflow for production actions.

## Merge is not release

A merge requires the change's tier-specific acceptance, exact-head required checks, and compliance with the actual enforced repository rules. Since the observed main rulesets do not require an approving review, record independent human approval separately whenever Tier C requires it; do not claim that branch protection supplies that approval.

A successful merge does not authorize deployment, signing, payment activation, charges, customer communications, or unattended outbound actions. Those require distinct explicit authorization, the appropriate protected release path, post-action evidence, and rollback controls. Preserve existing human holds and production-send restrictions.

## Evidence record

For each candidate, record:

- PR and exact 40-character head SHA; changed paths; tier and behavior-based rationale.
- Provider, executor class, source-commit identity, and verified credential/trust boundary (or explicit unknowns).
- Relevant test and aggregate results, links to provider logs, and any scope-based skips or unavailable checks.
- Attributable maintainer acceptance and, for Tier C, qualified independent human approval.
- Separate owner/operator authorization for production, payment, signing, or outbound activity.

Do not include secret values, private keys, raw customer records, or privileged URLs. Reuse evidence only while its commit, provider settings, and trust boundary remain applicable.
