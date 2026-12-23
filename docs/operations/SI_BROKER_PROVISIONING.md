# SI production runtime provisioning

## Authority and storage

The production runtime in `agentz/core/si_runtime.py` uses the existing AuthiChain Supabase project and the hash-chained `public.agent_action_receipts` table. It requires the migration `supabase/migrations/20261222143000_si_authority_runtime.sql`, which creates `public.si_task_nonces` and `public.si_delegation_revocations`.

The migration is present in source but **has not been applied**. Do not enable live dispatch until it is applied to the correct project and its ACLs, unique constraints, and append-only behavior are independently checked.

## Required container bindings

The following values are required by the production runtime:

| Binding | Purpose | Secret/public |
|---|---|---|
| `SUPABASE_URL` | Existing AuthiChain project URL | Public endpoint |
| `SUPABASE_SERVICE_ROLE_KEY` | Service-role DB access for atomic replay, revocation, and receipt operations | Secret |
| `SI_OWNER_SUBJECT` | Exact owner principal subject | Public identity metadata |
| `SI_OWNER_ISSUER` | Exact owner issuer | Public identity metadata |
| `SI_OWNER_KEY_ID` | Owner DID/key identifier derived from the public key | Public identity metadata |
| `SI_OWNER_PUBLIC_KEY` | Owner Ed25519 public key | Public key |
| `AGENTZ_KEY_DIR` | Read-only directory containing the published AgentZ private key file | Sensitive path; key remains protected |
| `SI_APPRAISAL_PUBLIC_KEY` | Separate AuthiChain appraiser Ed25519 public key | Public key |
| `SI_APPRAISAL_KEY_ID` | Appraiser key identifier | Public identity metadata |
| `SI_APPRAISER_SUBJECT` | Independent appraiser subject | Public identity metadata |
| `SI_CYCLE_ENVELOPE_JSON` | Owner-signed standing Governor cycle envelope | Signed authority artifact |
| `SI_TASK_ENVELOPES_JSON` | JSON object mapping workflow IDs to owner-signed standing task envelopes | Signed authority artifacts |
| `SI_EVIDENCE_INVENTORY_JSON` | Optional explicit evidence inventory; omitted to use hashed repository source evidence | Evidence metadata |
| `SI_OBJECTIVE` | Optional bounded objective for local SI planning | Non-secret |

The Worker code forwards only explicitly configured bindings. Read-only inspection of the currently deployed `authichain-agentz` Worker showed `AGENT_SECRET` and `SUPABASE_URL`; the service-role key, SI trust roots, AgentZ key directory, and signed envelope bundle were not configured. Therefore the production runtime factory must fail closed.

## Owner key pin

The owner public key is pinned in source to:

`SHA256:EtU+0KFzTQ9hL1Sty5tsVcNAFm3I58x5yPquQrlPjHg`

The runtime compares SHA-256 fingerprints over the raw 32-byte Ed25519 key, SPKI DER, and OpenSSH wire-format blob. At least one must match the pin, and the derived `did:key` must also match `SI_OWNER_KEY_ID`. A mismatch is a hard HOLD.

The owner private key remains on the owner's device under DPAPI CurrentUser protection. Never upload it, paste it into ChatGPT, place it in the container image, or put it in a Worker environment variable.

## Standing read-only autonomy profile

The reusable profile is intentionally narrow:

- Zero spend; `payment_authorized=false`.
- Cycle envelope permits exactly `agentz.launch_governor.orchestrate | launch_governor | orchestrate`, with `delegation.orchestration_allowed=true`.
- Both cycle and child envelopes set `metadata.standing_plan_scope=true`.
- Child envelopes permit only exact low-risk read-only actions such as `agentz.workflow.read | launch_observe | read` and `agentz.workflow.read | launch_score_prospects | read`.
- The child envelope's `replay_guard` has a unique JTI and nonce; for standing read-only use, leave its request digest unset. The broker derives a replay key from the exact action digest, so distinct read requests are permitted while an exact repeated action is rejected.
- The Governor generates a fresh SI plan locally. Standing scope is accepted only when every plan step is `mode=read` and `risk_level=low`, and every step still matches a reviewed workflow contract and owner-permitted action.
- High/critical read-only gates require independent appraisal. Mutations, external communication, payment, deployment, credential changes, and irreversible operations are not included in the standing profile.

The owner-signed envelopes are not currently configured. Their signatures must be produced locally with the existing owner signing process. The AgentZ model cannot create or modify owner authority.

## Independent appraisal

The appraiser public key must be cryptographically distinct from the owner and AgentZ keys and controlled by an independent AuthiChain appraisal service. AVA is not currently established as a deployed independent appraiser. Do not configure AgentZ's own key or the owner key as the appraiser. Without a valid appraisal, high/critical, write, execute, payment, and dependency-sensitive steps HOLD.

## Activation checklist

1. Review and explicitly authorize the Supabase migration.
2. Apply it to the correct Supabase project; verify RLS, service-role-only access, unique replay consumption, revocation, and receipt-chain behavior.
3. Provision the owner public key and metadata; confirm the fingerprint pin and derived DID.
4. Mount the published AgentZ key read-only; verify the key possession check against the existing DID.
5. Provision the independent appraiser key and service; verify it cannot self-grant or share AgentZ/owner identity.
6. Create and sign the narrow standing cycle envelope and read-only child envelopes locally.
7. Configure the Worker bindings, then restart the AgentZ container.
8. Run local model health, SI dry-run, negative authorization tests, and one controlled read-only broker execution.
9. Independently verify the broker decision, durable replay row, hash-chained receipt, and exact action result before enabling more workflows.

No migration, secret provisioning, Worker deployment, merge, or live execution is performed by this document.

## Direct API routes still outside this broker path

The FastAPI surface has additional agent-facing or mutating routes that are not automatically wrapped by `runner.execute()` or `LaunchGovernor.run_cycle()`. The current source inventory includes product/scan/redeem operations, credential updates, browser task/navigation operations, notary operations, GitHub dispatch/proposal/PR operations, and gift/purchase/mandate flows.

Existing `AGENT_SECRET`, operator tokens, or endpoint-specific approval checks are not substitutes for the SI broker. These routes must be individually migrated to an SI request envelope and broker receipt, or disabled for autonomous callers. Until that work is completed, the autonomous SI profile must not call these endpoints and overall AgentZ/API compliance must remain HOLD.
