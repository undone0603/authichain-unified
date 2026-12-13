# Autonomous action ledger

`src/lib/founder-exit/ledger.ts` is the continuity record for agent work. Economic records stay where they already are:

- Payment delivery: `public.stripe_events` (`claimStripeEvent`).
- Entitlement: `public.profiles.last_grant_session_id` and `generations_limit`.
- Loop stages: `public.funnel_events`.
- Cash: `classifyRevenue` in `scripts/revenue-operator.ts`.

Do not write a revenue total into this ledger.

## Identity and lifecycle

Each action has `action_id`, `idempotency_key`, `action_type`, `agent_id`, `agent_identity_version`, `parent_action_id`, `delegation_chain`, timestamps, `policy_version`, evidence refs, lease fields, retry fields, and an append-only `history`.

Creating the same `idempotency_key` returns the original row.

States:

`queued → authorized → running → awaiting_external_result → succeeded`

Other terminals and holds: `retryable_failure`, `permanent_failure`, `blocked`, `cancelled`, `denied`, `reconciliation_required`.

`running` holds `lease_owner` and `lease_expires_at`. A second worker cannot take a live lease. History entries are appended. A completion patch cannot erase earlier entries.

These flags stay separate: `request_submitted`, `request_accepted`, `external_completed`, `result_independently_verified`, `result_reconciled`. None of them alone means the action succeeded.

## Authorization

Policy version `founder-exit-2026-10-13`.

Autonomous when the agent is not revoked and holds the capability or `operate_internal`:

- `inspect`, `reconcile`, `draft`, `retry_idempotent`, `collect_evidence`, `measure`

Blocked pending standing approval plus capability:

- `deploy`, `migrate`, `send_outbound`, `charge`, `refund`, `transfer`, `bind_commitment`, `rotate_credential`, `destroy`

A missing secret blocks the action with `error_class` `secret_unavailable` and leaves it visible. The module does not invent a secret. Error text passed through `redactDetail` strips `sk_live`, `rk_live`, `pk_live`, `pk_test`, and `whsec` tokens.

## Storage

`MemoryActionLedger` and `FileContinuityLog` are covered by `src/lib/founder-exit/ledger.test.ts`. The file store writes a JSON snapshot with `rename`. A commit hook that throws rolls the in-memory row back to the previous state. A `database_timeout` before the row is stored leaves the previous row in place.

`PostgresContinuityLog` is the Node store used by the replica drill. The apex webhook has no `DATABASE_URL`, so `fulfillDppPaidSession` writes through `src/lib/founder-exit/supabase-log.ts` and the Supabase service client. It inserts the `running` row before `provisionPurchase`, inserts the grant idempotency key after a non-failed grant, then updates that same action to `succeeded`. A failed grant throws before the success row. This does not recognize revenue.

Migration `supabase/migrations/20261013232408_founder_exit_action_ledger.sql` creates `public.founder_exit_actions` and `public.founder_exit_side_effects`. It is applied on production Supabase `nhdnkzhtadfkkluiulhs` and recorded as version `20261013232408`. The tables were empty after that apply. This is not a D1 migration.

## Execution, verification, and acceptance are separate

`completeVerified` records only the executor's completion. The executor cannot set `verification_status` to `verified` or set `result_independently_verified`; a generic ledger transition rejects either attempt. Completion stores output evidence references and SHA-256 hashes while leaving the result `observed_unverified` (or another non-verified evidence class).

Independent verification requires a separate `VerificationReceipt` signed with Ed25519. The receipt binds the action ID, verifier identity and key ID, exact output SHA-256 hashes, policy version, issue/expiry timestamps, and the `verified` result. `recordIndependentVerification` checks that the verifier differs from the executor, its key is present and not revoked in the supplied trusted-key registry, the receipt is current and action/policy-bound, the hashes exactly match the execution output, and the signature is valid. The validated receipt is stored on the action and is immutable in the additive schema migration.

The trusted-key registry supplied to this domain function must come from a separately protected owner-controlled source; this patch does not establish that production trust anchor or the database-atomic broker. Until those exist and are independently tested, the receipt API is not production authorization. A fixture key in unit tests is not independent custody or acceptance.

A recovered idempotency side effect proves only that the side effect was observed once. Recovery sets `external_completed` and `result_reconciled`, but leaves `verification_status` as `observed_unverified`, `result_independently_verified` false, and the verifier receipt empty. Buyer acceptance and third-party custody remain separate evidence and are not inferred from verification.

## Measurement

`verification_status` is one of `verified`, `observed_unverified`, `estimated`, `simulated`, `blocked`, `unknown`. A `verified` result is possible only after a distinct trusted verifier receipt validates against non-empty, exact SHA-256 output hashes. A simulated result cannot be independently verified.

`classifyEconomicEvidence` keeps payment, entitlement, activation, and recognized revenue apart. Recognized revenue from this function is always `blocked`. A demo or zero amount is `simulated`. A founder charge is not qualifying revenue. An entitlement flag without a verified non-founder payment is `blocked`.

The additive migration `supabase/migrations/20261212170000_founder_exit_verification_receipts.sql` adds output-hash and signed-receipt persistence, downgrades legacy unsigned `verified` flags with an audit event, and protects the receipt from later modification. It is part of the review patch only and has not been applied.
