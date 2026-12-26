# Dual-release acceptance matrix

Updated 2026-11-29. This is a release contract and evidence register, not blanket production authorization.

## Shared release invariants

Every production deployment must:
1. Start from the exact current protected `main` commit, supplied as a full 40-character `expected_sha`.
2. Verify `expected_sha == github.sha == git rev-parse HEAD` and independently read back current protected `main`.
3. Pass the repository's required CircleCI contexts through `scripts/ci/autonomous-release-gate.mjs`.
4. Use the protected `production-cloudflare` environment (or a stricter dedicated environment) and its existing owner-review policy.
5. Build or run the site's own tests before publishing.
6. Preserve a deployment/version receipt and run target-specific public smoke checks after promotion.
7. Fail closed on missing credentials, missing test evidence, stale main, or incomplete smoke results.

The generic `deploy-workers.yml` route is restricted to one explicitly named worker per dispatch. It cannot deploy AuthiChain's dedicated `authichain-com`, `authichain-edge-router`, or `authichain-verify-worker` paths, and it cannot deploy AgentZ.

## Site-by-site acceptance

| Product / site | Existing release workflow | Exact-main / protection | Site-specific preflight | Current decision |
|---|---|---|---|---|
| AuthiChain public Worker | `deploy-authichain-com.yml` | Existing exact-SHA, CircleCI, protected environment gate | DPP routes and full routing tests; version promotion and smoke | Eligible only after protected preflight and approval |
| AuthiChain app | `deploy-authichain-app.yml` | Existing exact-main and environment gates | Runtime DB attestation, DPP release policy, app bundle checks | HOLD until its own release-mode gates pass |
| AuthiChain edge router | `deploy-authichain-edge-router.yml` | Existing exact-main, 8 CircleCI contexts, dedicated protected environment | Worker bundle, JWKS, rollback and public-route smoke | Eligible only after exact-head preflight and approval |
| AuthiChain Verify Worker | `deploy-authichain-verify-worker-protected.yml` | Existing exact-main and dedicated environment gate | Independent token-policy and Cloudflare evidence | HOLD; never use generic worker deployment |
| QRON Space | `deploy-qron-space.yml` | Added exact-main, shared policy and protected environment | `pnpm --filter qron-space test`, post-publish HTTP check | Pending new CI evidence |
| QRON AI API | `deploy-qron-ai-api.yml` | Added exact-main, shared policy and protected environment | Typecheck and Wrangler dry run | Pending new CI evidence |
| StrainChain | `deploy-workers.yml`, worker `strainchain-io` | Added single-target exact-main, shared policy and protected environment | `pnpm --filter strainchain-io test`, post-deploy smoke | Pending new CI evidence |
| GovChain public site | `deploy-workers.yml`, worker `govchain-us` | Added single-target exact-main, shared policy and protected environment | `pnpm --filter govchain-us test`, post-deploy smoke | Pending new CI evidence |
| Verifier Web | `deploy-verifier-web.yml` | Push publishing removed; added exact-main and protected environment | Production build and public-route smoke | Pending new CI evidence |
| Manufacturer Status | `deploy-manufacturer-status.yml` | Added exact-main, shared policy and protected environment | Required credential preflight and Wrangler dry run | NOT ACCEPTED until independent live endpoint check is recorded |
| First Dollar Desk | `deploy-first-dollar-desk.yml` | Added exact-main, shared policy and protected environment | Wrangler dry run; legacy source has no dedicated automated test suite | NOT ACCEPTED until source/test coverage and live behavior are independently established |
| GovChain NFT contract | `deploy-govchain-nft-base.yml` | Separate chain/transaction lane; not part of Worker rollout | Compile/ABI and `getCode`; dry-run defaults true | No live transaction authorization granted |

## AgentZ — separate operational lane

AgentZ is not part of the Cloudflare sister-site matrix. The latest host checkpoint observes the port-8000 listener/container association, but the deployed artifact-to-protected-source match and owner-bound, revocable delegation remain unproven. Keep the existing #2537 HOLD. Do not deploy AgentZ through `deploy-workers.yml`.

## Evidence required to change a decision

A green CI result alone is not release acceptance. For each target, retain:
- exact source SHA and protected environment decision;
- site-specific test and build output;
- deployment ID and Worker version ID (where applicable);
- independent post-deploy HTTP/behavior checks;
- evidence of rollback target and rollback result if rollback is invoked.

No production release is authorized by this matrix itself. A site becomes eligible only when its own exact-head gate, owner approval, deployment receipt, and independent live checks are all satisfied.
