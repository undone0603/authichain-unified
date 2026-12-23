# AgentZ 2.0 release gate

**Status: HOLD — not released.**  
**Assessment date:** 2026-12-22  
**Release candidate:** PR #2951 stacked on PR #2948

## Product definition

AgentZ 2.0 is an evidence-governed autonomous agent runtime. It combines a local-only planner, typed evidence inventory, uncertainty-preserving appraisal, owner-issued delegated authority, a separately hosted execution broker, trusted action adapters, durable replay protection, and independently verifiable outcome receipts.

It is not a newly trained foundation model. The LLM proposes plans; it does not create authority, verify its own claims, or declare external outcomes accepted.

## Required execution loop

1. **Plan:** produce a versioned DAG of exact operation/target/mode contracts, assumptions, unknowns, evidence requirements, dependencies, and expected outputs.
2. **Authorize:** validate owner signature, principal/agent identity, delegation chain, audience, expiry, revocation, budget, approval, and action digest.
3. **Dispatch:** send every effectful operation to the independent broker. The broker rechecks authority at the effect boundary, consumes an atomic replay key, and invokes only a code-owned handler.
4. **Acquire:** capture source artifacts, execution traces, receipts, signatures, timestamps, and external read-backs.
5. **Appraise:** validate artifact bytes and hashes, signatures, provenance, freshness, source independence, contradictions, and claim support. A hash proves integrity, not truth; a signature proves key control under a trust model, not authorization or delivery.
6. **Resolve uncertainty:** HOLD for invalid authority or policy; INDETERMINATE for insufficient, stale, or contradictory evidence; never convert missing data into zero or PASS.
7. **Reconcile:** independently read back consequential effects and preserve separate states for execution, reproduction, external acceptance, settlement, and fulfillment.
8. **Learn:** use independently verified outcomes to improve future plans without allowing the agent to change trust roots, grant itself authority, or relax policy.

## Release blockers

| Gate | Live evidence | Status | Required closure |
|---|---|---|---|
| Independent broker | Cloudflare inspection found no remote SI broker relationship for authichain-agentz; the Python broker is in-process reference code. Supabase Edge Functions receive the project service-role key by default, so a broker Edge Function alone would not isolate database authority from legacy functions. | HOLD | Deploy a separate Cloudflare SI broker Worker using Hyperdrive and a custom least-privilege Postgres login. Keep its database credential and trust roots in that Worker only; do not use the project-wide service-role key. |
| Production runtime factory | Branch now makes in-process construction test-only. | UNVERIFIED | Run exact-head unit/negative tests; prove production construction fails and AgentZ calls only the remote broker. |
| Supabase authority state | Live QRON-v2 has si_task_nonces and si_delegation_revocations, RLS enabled, service_role SELECT/INSERT only, append-only UPDATE/DELETE triggers, and TRUNCATE-blocking triggers. Both tables have zero rows. Because service_role is a default Edge Function secret, any function holding it can still insert fake revocations or consume nonces; these tables are not broker-exclusive. | PARTIAL | Reconcile source migration 20261222143000_si_authority_runtime.sql with applied migration history version 20261223002258; verify deployable migration history and broker-only secret placement. |
| Receipt ledger isolation | agent_action_receipts has 239 rows; chain verifier returned no findings; zero SI: receipts. service_role and authichain_app have broad privileges including TRUNCATE, and the table has no TRUNCATE-blocking trigger. | CRITICAL HOLD | Do not use the shared ledger as the exclusive SI authority. Revoke service_role and application-role access to SI authority tables; create a dedicated SI execution receipt table with append-only/no-truncate enforcement and a custom least-privilege Postgres login used only by the separate broker. |
| Legacy API bypasses | The branch now places a fail-closed broker-HOLD dependency on 19 identified FastAPI side-effect routes and adds route-dependency tests. This is source-only containment; no remote broker dispatch exists and the change is not deployed. | PARTIAL HOLD | Run exact-head tests, verify every side-effect route, and keep them held until remote broker dispatch replaces the HOLD. |
| Legacy Edge Functions | agentZ-approve, agentZ-ph-post, and agentZ-ph-tracker are active with gateway JWT verification disabled; source inspection found state-changing approval/outbound actions and hard-coded third-party credentials. agentZ-batch-outreach also requires review. | CRITICAL HOLD | Rotate/revoke exposed provider credentials; disable or replace legacy endpoints with authenticated broker-backed handlers; verify deployed versions. |
| Independent appraisal | AVA/appraisal service and distinct production appraisal key are not established. | HOLD | Deploy independent appraiser; prove key separation from owner and AgentZ; verify signed appraisals bind exact plan, evidence, and request digests. |
| Agent identity and mandate | AgentZ runtime key possession and owner-signed standing mandate are not provisioned in the deployed runtime. | HOLD | Provision key material safely; verify proof of possession and a zero-spend, low-risk, read-only mandate with revocation and expiry. |
| Exact-head CI | Latest PR head has no completed workflow run. | UNVERIFIED | Run all focused tests and full CI on the exact final SHA; retain logs and artifacts. |
| Branch integration | PR #2951 is stacked on an older #2948 base and currently reports non-mergeable. | HOLD | Rebase/resolve against the current #2948 head, then rerun exact-head CI and independent review. |
| Novelty and superiority | FAVA, AGATE, Praxa, PACE, ToolFence, AuthGraph, EBTE, Sauron, and other work overlap key parts of the proposal. | NO FIRST CLAIM | Publish the comparative benchmark and independent reproduction before any superiority claim. |

## Security containment required before release

The deployed legacy Edge Function source contains hard-coded third-party credentials. Treat the affected credentials as exposed. Rotation/revocation must happen at the issuing providers, then the functions must be replaced or disabled and the deployed versions re-read. Do not copy secrets into this repository or AgentZ. Supabase Edge Functions receive project-level database credentials by default, including SUPABASE_DB_URL and the secret/service-role keys. Because multiple legacy functions use these values, a broker Edge Function in the same project would not isolate its database authority from those functions. Supabase's named secret keys improve independent rotation but still bypass RLS; they do not replace least-privilege database roles. Keep the custom SI broker database login in a separate Cloudflare Worker/Hyperdrive binding, and revoke service_role/application-role grants on SI tables. See https://supabase.com/docs/guides/functions/secrets, https://supabase.com/docs/guides/database/postgres/roles, and https://supabase.com/docs/guides/getting-started/api-keys.

Gateway JWT verification being disabled is not automatically a vulnerability if a function implements a complete cryptographic request-authentication protocol internally. The inspected legacy approval and Product Hunt functions do not provide the SI broker's owner-signature, task-scope, replay, and independent-appraisal guarantees. Their current behavior must not be treated as authorized AgentZ 2.0 execution.

## Target deployment boundary

- **AgentZ Worker/container:** local-only planner, AgentZ identity key, signed bounded task scopes, remote broker URL and broker public verification key. No Supabase service-role key, owner private key, appraisal private key, or unrestricted credentials.
- **AuthiChain broker service:** a separate Cloudflare Worker, Hyperdrive connection, owner/appraiser public trust roots, and a custom Postgres login role with only the required SI table privileges. No project-wide service-role key. Use a dedicated SI execution receipt ledger with append-only and no-truncate protections.
- **Independent appraiser:** separate identity and key; verifies claims and artifacts, not its own authorization.
- **Evidence store:** immutable artifact references and digests with issuer, retrieval time, provenance, verifier/version, and limitations.
- **External systems:** every write, message, purchase, payment, deployment, or other consequential effect is brokered and independently read back.

## Acceptance tests

The release suite must prove, on the exact deployed revisions:

- forged, expired, wrong-audience, wrong-target, over-budget, revoked, and out-of-scope envelopes are denied;
- delegation cannot expand scope; child tasks attenuate authority and require broker validation;
- replay is denied across processes and survives restart/crash;
- parameter rewriting and prompt injection cannot change recipient, destination, amount, resource, or effect beyond the signed action;
- a handler cannot execute when the intent receipt cannot be committed;
- every execution and denial is attributable to principal, agent, task, policy version, exact request digest, and evidence;
- missing or contradictory evidence returns INDETERMINATE, not PASS;
- the broker's trusted registry rejects arbitrary handler names, URLs, and code supplied by the model;
- direct FastAPI, Edge Function, scheduler, queue, callback, and Worker entry points cannot bypass the broker;
- independent read-back reconciles the requested effect with the external system state;
- zero-spend standing autonomy cannot contact prospects, send messages, purchase, settle, deploy, rotate secrets, or mutate protected business data.

## Novelty position

Do not claim "world's first." The current implementation is a proposed integrated architecture over an existing model, not a new trained reasoning model. Prior work already covers formal authorization, source-to-sink provenance, parameter-level authorization, brokered execution, evidence-first verification, and external effect reconciliation. The defensible next claim is a narrow, benchmarked contribution only after a reproducible comparison and independent review.

## Spending and release controls

- Discretionary spend: **USD 0**.
- No paid model fallback or Firecrawl credits while the account balance is zero.
- No external contact, payment, deployment, secret rotation, or irreversible mutation without the required explicit authorization.
- Merging, deploying, and public release are separate gates. A passing test or merged PR does not prove deployed behavior or independent acceptance.
