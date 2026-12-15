# Risk-based change, CI, and release gates

Status: repository policy guidance. This document does not configure or prove enforcement by GitHub, CircleCI, Cloudflare, Stripe, or another provider. Actual protected-branch rules, required checks, provider settings, and owner/operator controls remain authoritative and must be inspected independently.

For the current CircleCI job model and provider-verification checklist, see [the CircleCI quality pipeline runbook](../.circleci/MIGRATION.md).

## Non-negotiable trust boundaries

- Internal progress, local tests, and an agent's report do not establish authorization or independent acceptance. Evidence must be attributable to the actor and the exact artifact or commit being assessed.
- Never expose production, signing, financial, customer-data, or broad write credentials to untrusted pull-request code. Do not run PR code on persistent/self-hosted infrastructure with privileged host mounts, broad network access, or production credentials.
- Use least-privilege repository checkout. A read-only checkout identity is not a merge identity, deployment identity, or proof that the provider-side key is actually read-only.
- Never treat a stale, different-commit, queued, cancelled, failed, or unexecuted check as an exact-head pass. An explicit scope result may establish that a task is not applicable to a diff; record it as such rather than as an executed test.
- Do not bypass protected review or required checks with deploy keys, administrator overrides, or alternate automation identities. Inspect actual branch rules and every applicable bypass actor before relying on them.
- Keep financial and production holds in force (`humanHold=true`, `production_send=false`). A merge is not a deployment, payment, signing, customer-data, or outbound-send authorization.

## Classify by changed behavior

Classify the actual behavior and authority affected, not the filename, PR title, or whether the change looks like documentation.

### Tier A — documentation and non-executable maintenance

**Scope:** documentation, comments, examples, and test descriptions that do not change executable behavior, permissions, CI routing, release policy, or operational authority.

**Acceptance:** an authorized maintainer reviews the exact diff and completes relevant formatting or targeted checks under the repository's existing protections.

**Independent review:** not a blanket requirement.

### Tier B — ordinary source and non-privilege-expanding CI

**Scope:** ordinary product source and tests, dependency/cache/job-order maintenance, and additions to an already isolated test pipeline, provided the change does not expand privilege or move an execution boundary.

**Acceptance:** relevant exact-head tests and required aggregate checks pass; the PR-executing environment's credential isolation is verified where applicable; and an authorized maintainer records acceptance.

**Independent review:** required when the actual diff changes a trust boundary or when enforced repository rules require it. If the boundary is uncertain, escalate to Tier C.

### Tier C — security, authority, money, or production boundary

**Scope:** authentication, signatures, authorization, key custody, customer-data access, financial settlement, production configuration/deployment, CI runner or checkout identity, token/SSH/OIDC access, branch-rule bypass, automatic merge, or any change that can turn an untrusted contribution into privileged execution.

**Acceptance:** exact-head relevant regression/security checks, confirmed executor and credential isolation, qualified independent human review, and explicit owner/operator approval for any production or payment activation. Independent approval must not be supplied by the author, the agent under evaluation, or a second identity controlled by the same authority.

**Escalation:** uncertainty about privilege, scope, or enforcement defaults to Tier C until resolved.

## Exact-head CI and acceptance evidence

1. Bind CI evidence to the candidate's exact commit SHA. The current CircleCI workflow uses task-level revision checks and a final `main-quality-gate`; use provider-reported results for the relevant product gates.
2. Read the scope output. A documented out-of-scope fast path is not a test pass for that product; unknown metadata or scope errors must fail closed to full execution.
3. Do not substitute local test output, a historical green commit, a simulated check, or a skipped/queued job for required exact-head provider evidence.
4. If a required provider or check is unavailable, record the candidate as **not tested** and hold acceptance. Do not remove or relabel the requirement to force a merge.
5. A green CI run establishes only the checks that actually ran on that SHA. It does not prove provider-side secret isolation, branch-rule enforcement, independent acceptance, or safe production behavior unless those were separately verified.

## Provider and branch-protection verification

Repository YAML cannot attest the account-level configuration around it. Before accepting a CI migration or other Tier B/C execution-boundary change, an authorized operator must verify the actual CircleCI project/organization settings, executor class, project environment variables, contexts, SSH and checkout keys, OIDC trust, fork policy, and connected integrations.

Separately inspect the effective GitHub branch protection/rulesets: required checks, required reviews, bypass actors, deploy-key permissions, and whether any automation can write or merge. Record what was observed and what remains unverified. Do not describe a policy in this file as enforced until the provider configuration demonstrates it.

## Spend and release separation

Keep the no-unexpected-spend policy. Check available CI credits before costly runs, preserve the 5,000-credit reserve, and obtain explicit owner approval before any paid overage, upgrade, top-up, or material spend beyond the approved budget.

Merging code does not authorize deployment, payment activation, signing, customer-data use, or production outbound behavior. Those actions require a distinct decision with named authority, exact artifact/version, scope, and rollback controls. Keep `humanHold=true` and `production_send=false` until that separate authorization is recorded.

## Evidence record

Keep the acceptance record concise and attributable:

- PR/branch and exact candidate SHA; changed paths and behavior-based tier;
- accountable owner and required verification method;
- exact-head CI run, relevant job results, explicit out-of-scope fast paths, and unavailable checks;
- executor identity and credential/branch-protection evidence, including unresolved gaps;
- maintainer acceptance and independent review where required;
- separate owner/operator release decision, if any.

Do not collapse owner authorization, agent-generated operational evidence, and independent third-party acceptance into one claim.
