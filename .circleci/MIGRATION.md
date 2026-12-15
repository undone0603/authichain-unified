# CircleCI quality pipeline

Status: reconciled against `main` at `70d142a92c14e771eabcc1457f00e9eb90a8d56d` on 2026-12-15.

This runbook describes the repository-owned CircleCI quality pipeline. It is not an attestation of CircleCI account settings, GitHub branch protection, or hosted-runner isolation. See [change and release gates](../.github/CHANGE_RELEASE_GATES.md) for the acceptance policy.

## Source of truth

- `.circleci/config.yml` defines executors, bounded jobs, workflow dependencies, and aggregate gates.
- `.circleci/quality-check.sh` defines the task commands and the exact-revision check.
- `scripts/ci/ci-scope.mjs` and its tests define the fail-closed path-scope fast path.

Do not restore the earlier six-job draft or copy its retry behavior. The current pipeline has distinct AuthiChain and AgentZ job groups, plus a PostgreSQL attestation job and a final aggregate gate.

## Current workflow shape

The `quality-gate` workflow is organized as follows:

1. `test-workers` runs first.
2. AuthiChain checks fan out after it: `quality`, `typecheck-ratchet`, `test-other`, `build`, `extras`, and `runtime-db-attestation-postgres`.
3. AgentZ checks run in their own lane: `agentz` and the focused `agentz-buyer-response` suite.
4. `authichain-quality-gate` waits for the AuthiChain checks; `agentz-quality-gate` waits for both AgentZ checks.
5. `main-quality-gate` waits for both product gates.

The aggregate jobs are dependency gates, not substitute test suites. The task scripts and the provider-reported job results remain the evidence for the work actually executed.

## Exact revision, deadlines, and scope

Repository-code-executing tasks verify that the checkout commit equals `CIRCLE_SHA1`. The bounded-check command applies a single wall-clock deadline to setup and task execution; the focused AgentZ buyer-response and PostgreSQL attestation jobs also impose explicit timeouts. A timeout or failed command is a failure, not a reason to retry automatically or relabel the result.

The scope helper is deliberately fail-closed:

- `quality`, `main`, unknown task/branch/SHA metadata, and scope-calculation errors run the full task.
- Archive/changelog-only changes may take the explicit scoped fast path.
- AuthiChain tasks may skip only when the changed paths are proven AgentZ-only.
- The AgentZ task may skip only when the changed paths are proven AuthiChain-app-only.
- Shared roots such as `workers/`, `protocol/`, `scripts/`, `docs/`, and repository-level configuration are not treated as product-private.

Record an explicit scoped fast path as **not applicable to this diff**, not as an executed test pass. On `main`, the scope helper selects the full path.

## Credential and executor boundary

The checked-in configuration uses Docker executors and does not declare production contexts or add SSH keys to jobs. That source review is useful, but it does not prove the settings of the CircleCI project or organization.

Before treating PR execution as credential-isolated, an authorized operator must verify, in the provider settings:

- the actual executor/resource class is hosted and ephemeral, not a persistent or self-hosted machine;
- project environment variables, contexts, SSH keys, checkout credentials, and debug access;
- the checkout key is limited to the required repository-read operation and has no write or deployment authority;
- OIDC trust, fork/PR execution policy, and any connected cloud or repository integrations;
- no Stripe, Cloudflare, database, signing, production GitHub, or equivalent privileged secret is reachable from untrusted PR jobs.

If the executor or credential boundary cannot be verified, hold PR execution that would cross that boundary. Do not infer provider settings from YAML, a green build, or a successful checkout.

## Cost and operational limits

Check current CircleCI plan eligibility and available credits before a material run. Preserve the operator's 5,000-credit reserve. Do not authorize a paid overage, automatic upgrade, credit purchase, or repeated full-suite run without explicit owner approval. A reserve is not spending authorization.

This quality pipeline does not deploy, sign, charge, or send production messages. It does not authorize a merge, production release, payment activation, or outbound action. Preserve `humanHold=true` and `production_send=false` unless a separate protected decision explicitly authorizes a change.

## Candidate evidence checklist

For each candidate, record:

- branch and exact tested commit SHA;
- CircleCI pipeline/workflow identity and provider-reported job results;
- the required AuthiChain and AgentZ job outcomes, including the final `main-quality-gate`;
- any explicit scoped fast paths, with the reason they were not applicable;
- relevant test output/artifacts and any unavailable, queued, cancelled, or failed check;
- the independent review and owner/operator decisions required by the change tier.

A green aggregate is necessary CI evidence for the candidate; it is not independent security acceptance and does not authorize deployment.

## Recovery

If the pipeline configuration is found to be unsafe or incorrect, prepare a reviewed revert or correction through the protected PR path, then validate the resulting exact head. Do not remove, rename, weaken, or bypass a required check merely to obtain a green merge.
