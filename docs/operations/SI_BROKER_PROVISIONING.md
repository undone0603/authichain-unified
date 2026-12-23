# SI production runtime provisioning

## Authority and storage

The current runtime in `agentz/core/si_runtime.py` is an **in-process reference broker** inside the AgentZ container. It uses the existing AuthiChain Supabase project and the hash-chained `public.agent_action_receipts` table. It is not an independent trust boundary: code in the same AgentZ process can bypass it, and placing the Supabase service-role key in AgentZ would let the agent write directly to the database. **Do not provision the service-role key in AgentZ for production.** A separate AuthiChain-controlled broker service must use a dedicated least-privilege Postgres login, never the project-wide service-role key, to perform replay, revocation, appraisal, and receipt writes. The AgentZ runtime must become a remote broker client.

The reference runtime's source migration was reconciled to `supabase/migrations/20261223002258_si_authority_runtime.sql`, which creates `public.si_task_nonces` and `public.si_delegation_revocations`. The base migration supplies revocation and nonce tables; the new least-privilege migration adds the broker receipt and one-use dispatch ledgers and removes service-role table access.

The base migrations `20261223002258_si_authority_runtime` and `20261223002659_si_authority_acl_hardening` are present in the connected live migration history. They do not provide the dedicated broker-only database boundary. The new migration `20261223003100_si_remote_broker_least_privilege.sql` is source-only and **has not been applied**. Do not enable live dispatch until that migration is separately approved, applied to the correct project, and its effective grants, RLS, unique constraints, and append-only behavior are independently checked.

## Required bindings for the eventual split runtime

The current in-process reference runtime expects these values, but its factory refuses production initialization by default; only tests may opt in. A separate source-only Worker package now exists at `workers/si-authority-broker/`; it uses a dedicated Postgres login over Hyperdrive rather than a Supabase service-role key. The production split must keep broker-only trust roots and database credentials outside AgentZ. The AgentZ container should receive only its published identity key, signed standing envelopes, bounded objective/evidence inputs, and a remote broker URL/public verification key once that client exists. The following table defines the intended placement:

| Binding | Where it belongs | Purpose | Secret/public |
|---|---|---|
| `SUPABASE_URL` | AgentZ legacy reference only | Existing AuthiChain project URL | Public endpoint |
| `HYPERDRIVE` | Separate broker Worker only | Cloudflare Hyperdrive binding to the dedicated broker login | Secret connection binding |
| `SI_BROKER_DB_LOGIN` | Separate broker Hyperdrive only | Least-privilege Postgres login mapped to `si_broker_runtime` | Secret — never in AgentZ |
| `SI_BROKER_PRIVATE_KEY` | Separate broker only | Sign broker decisions, dispatch acknowledgements, and revocation receipts | Secret — never in AgentZ |
| `SI_BROKER_PUBLIC_KEY` | Broker + AgentZ | Verify broker-signed decisions and acknowledgements | Public key |
| `SI_OWNER_SUBJECT` | Separate broker only | Exact owner principal subject | Public identity metadata |
| `SI_OWNER_ISSUER` | Separate broker only | Exact owner issuer | Public identity metadata |
| `SI_OWNER_KEY_ID` | Separate broker only | Owner DID/key identifier derived from the public key | Public identity metadata |
| `SI_OWNER_PUBLIC_KEY` | Separate broker only | Owner Ed25519 public key | Public key |
| `SI_AGENT_SUBJECT`, `SI_AGENT_ISSUER`, `SI_AGENT_KEY_ID`, `SI_AGENT_PUBLIC_KEY` | Separate broker only | Pin the AgentZ execution identity | Public identity/key metadata |
| `SI_BROKER_KEY_ID` | Separate broker only | Broker signing-key DID | Public identity metadata |
| `SI_AUDIENCE` | Separate broker only | Agent identity audience (`agentz`) | Public identity metadata |
| `AGENTZ_KEY_DIR` | AgentZ container | Read-only directory containing the published AgentZ private key file | Sensitive path; key remains protected |
| `SI_APPRAISER_PUBLIC_KEY` | Separate broker only | Separate AuthiChain appraiser Ed25519 public key | Public key |
| `SI_APPRAISER_KEY_ID` | Separate broker only | Appraiser key identifier | Public identity metadata |
| `SI_APPRAISER_SUBJECT` | Separate broker only | Independent appraiser subject | Public identity metadata |
| `SI_CYCLE_ENVELOPE_JSON` | AgentZ container | Owner-signed standing Governor cycle envelope | Signed authority artifact |
| `SI_TASK_ENVELOPES_JSON` | AgentZ container | JSON object mapping workflow IDs to owner-signed standing task envelopes | Signed authority artifacts |
| `SI_EVIDENCE_INVENTORY_JSON` | AgentZ container | Optional explicit evidence inventory; omitted to use hashed repository source evidence | Evidence metadata |
| `SI_OBJECTIVE` | AgentZ container | Optional bounded objective for local SI planning | Non-secret |
| `SI_REASONING_PLAN_JSON` | AgentZ container | Optional precomputed plan; otherwise local-only planner generates one | Non-secret |
| `SI_BROKER_URL` | AgentZ container | Remote authoritative broker endpoint | Public endpoint |

The Worker code forwards only explicitly configured bindings. Read-only inspection of the currently deployed `authichain-agentz` Worker showed `AGENT_SECRET` and `SUPABASE_URL`; the service-role key, SI trust roots, AgentZ key directory, and signed envelope bundle were not configured. Preserve the absence of the service-role key in AgentZ. The in-process runtime factory must fail closed until replaced by the remote broker client.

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
- The broker permits an appraisal-free standing read only when the owner-signed envelope explicitly sets `metadata.standing_plan_scope=true` and `metadata.risk_level=low`. All other `read`/`analyze` actions require an independent appraisal bound to the exact action digest and plan digest. High/critical plan steps are also held by the AgentZ adapter without the signed appraisal artifact. Mutations, external communication, payment, deployment, credential changes, and irreversible operations are not included in the standing profile.

The owner-signed envelopes are not currently configured. Their signatures must be produced locally with the existing owner signing process. The AgentZ model cannot create or modify owner authority. The current in-process runtime remains a reference implementation only; owner signatures and a Supabase receipt table do not make an in-process policy check an independent broker.

## Independent appraisal

The appraiser public key must be cryptographically distinct from the owner and AgentZ keys and controlled by an independent AuthiChain appraisal service. AVA is not currently established as a deployed independent appraiser. Do not configure AgentZ's own key or the owner key as the appraiser. Without a valid appraisal, high/critical, write, execute, payment, and dependency-sensitive steps HOLD.

## Activation checklist

1. Review the source Worker at `workers/si-authority-broker/`; confirm a $0 Hyperdrive/database path before any provisioning. The broker uses a dedicated database login, not `service_role`.
2. The source branch now routes `get_production_runtime()` through the remote broker client; verify the exact head and its tests before any activation. AgentZ cannot write replay/revocation/receipt tables directly.
3. Review and explicitly authorize `20261223003100_si_remote_broker_least_privilege.sql`; do not apply it without separate authorization.
4. Apply it through the owner-controlled migration process (not from the broker login); verify that service_role has no table access, the dedicated login has only the documented grants, RLS is effective, replay consumption is unique, revocation is serialized, and the receipt chain is append-only.
5. Provision the owner public key and metadata in the broker; confirm the fingerprint pin and derived DID.
6. Provision the published AgentZ key read-only and verify key possession against the existing DID.
7. Provision the independent appraiser key and service; verify it cannot self-grant or share AgentZ/owner identity.
8. Create and sign the narrow standing cycle envelope and read-only child envelopes locally.
9. Configure only the broker URL and broker verification public key in AgentZ; keep service-role and appraiser private keys outside AgentZ.
10. Run local model health, SI dry-run, negative authorization tests, and one controlled read-only broker execution.
11. Independently verify the broker decision, durable replay row, hash-chained receipt, one-use dispatch redemption, and exact action result before enabling more workflows.

No migration, secret provisioning, Worker deployment, merge, or live execution is performed by this document. The remote broker Worker and AgentZ client source exist but are not deployed or provisioned. The canonical workflow runner is integrated in source; all 19 original direct side-effect routes plus TinyFish-backed /agentz/research remain HTTP 503/HOLD (20 routes total).

## Direct API routes still outside this broker path

The FastAPI surface has additional agent-facing or mutating routes that are not automatically wrapped by `runner.execute()` or `LaunchGovernor.run_cycle()`. PR #2951 enumerates 19 direct routes including product/scan/redeem operations, credential updates, notary operations, GitHub dispatch/proposal/PR operations, and gift/purchase/mandate flows. These routes currently fail closed with HTTP 503 through `require_remote_si_broker()`.

Existing `AGENT_SECRET`, operator tokens, or endpoint-specific approval checks are not substitutes for the SI broker. These routes must be individually migrated to an SI request envelope and broker receipt, or disabled for autonomous callers. Until that work is completed, the autonomous SI profile must not call these endpoints and overall AgentZ/API compliance must remain HOLD.
