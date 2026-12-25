# AgentZ Task Execution v0.1

**Status:** isolated synthetic acceptance prototype; not production execution authority.

## Objective

Exercise one complete local-only task lifecycle using the existing founder-exit action ledger:

1. Observe a supplied synthetic goal and validate its acceptance criteria.
2. Produce a fixed, versioned plan and content digest.
3. Verify an Ed25519 owner grant bound to the canonical digest of the complete goal (ID, description and acceptance criteria), plan, AgentZ identity/key, one capability and one inline-only resource scope.
4. Enqueue and claim the action through a one-slot adapter over the existing FileContinuityLog and action-ledger lifecycle.
5. Execute a deterministic transformation over inline synthetic records.
6. Have a separate verifier verify the executor signature, independently recompute the output, and sign its own receipt.
7. Persist the public-key-only evidence bundle atomically and link its SHA-256 into the action record.
8. Simulate interruption before any side effect, reopen the file-backed ledger, recover the expired lease and resume the same action/idempotency key.
9. Extract a reusable, synthetic-only recovery skill candidate.

## Run

Validated with Node.js 24.22.0 in the local runner and Node.js 22.23.3 in CircleCI; both provide built-in TypeScript stripping for the existing action-ledger module:

    node --experimental-strip-types --test agentz/autonomy/task_execution_v01.test.mjs

No third-party package installation is required by this test command.

## Boundaries

- Inline synthetic records only; no network client is imported or invoked.
- No environment-variable credential lookup.
- No production API, database, D1, Supabase, Stripe, wallet, mail, DNS, deploy or runtime access.
- financial_limit_usd is signed as 0; financial, production, network and runtime-switch-over authority are all explicitly false.
- The owner, executor and verifier test keypairs are ephemeral fixtures. Private keys are never included in the receipt bundle.
- Queue capacity is exactly one. The adapter delegates action idempotency, leases and recovery to the existing action ledger.
- The file-backed ledger is used only as an isolated restart/recovery adapter. It is not a replacement for the production D1 queue, and this PR does not add a new D1 task kind or deploy a scheduler.
- An uncertain submitted operation is quarantined by the existing ledger recovery path; it is not blindly retried.
- Existing completeVerified() is not used to self-assert verification. The v0.1 runner records the result as simulated, leaves result_independently_verified=false, and stores the separate verifier-signed synthetic acceptance receipt as evidence.

## Acceptance semantics

A passing run means only that the deterministic synthetic fixture passed its local cryptographic, state-machine, persistence and recovery checks. The verifier receipt status is PASS_SYNTHETIC_ONLY. The action ledger classification remains simulated; it is not a real-world verified task, runtime attestation, customer delivery or economic event.

The recovered skill is a validated_candidate, not an automatically trusted or generally enabled skill. Its regression cases must be preserved and rerun before any future reuse.

## Adversarial regression coverage

The v0.1 suite includes 16 cases. In addition to the end-to-end acceptance cycle, it checks: replay against a reopened persisted ledger; duplicate idempotency keys; a one-slot queue under competing asynchronous submissions on the same event loop; competing lease claims and repeat claims by the same worker; rejection when a lease has expired but recovery has not run; revocation between admission and dispatch; revocation before independent appraisal; grant expiry including a backdated synthetic start, task mismatch, goal description/acceptance-criteria tampering and scope tampering; tampered execution receipts; uncertain-submission quarantine; malformed inputs; and refusal to write artifacts outside a private temporary directory.

The queue contention tests exercise synchronous ledger mutations reached from competing asynchronous callers in one process. They do **not** prove cross-process locking, atomic D1 claims, multi-host races or production queue safety. The signed owner grant includes `goal_sha256`, which is recomputed from the canonical complete goal object and compared at admission, initial dispatch, resumed dispatch and independent appraisal. Grant expiry is checked against the process wall clock (`Date.now()`) at every authorization boundary; caller-controlled `startedAt`, recovery timestamps and receipt timestamps are never accepted as an authorization clock. Reusing a grant after changing the description or acceptance criteria is rejected before a ledger or receipt is created. The replay regression uses the same persisted local ledger file; it does not establish global nonce consumption or replay prevention across separate stores. Existing ledger and receipt paths are also rejected when the directory entries are symlinks or hard links, so a private parent directory cannot be used to point the file adapter at an outside inode. Revocation tests use a synthetic in-memory agent identity and prove admission/appraisal rejection at the tested boundaries; they do not prove interruption of already-running work by an external revocation authority.

The Node test is explicitly wired into the GitHub Actions unassigned node:test runner and the CircleCI AgentZ task. The repository node:test registration guard remains enabled; it is not bypassed or weakened.

## Current gaps deliberately not claimed as solved

- Real owner signing identity and deployed AgentZ key possession.
- Execution-boundary revocation against real in-flight work, process restart and alternate dispatch routes.
- Cross-process concurrency and database-enforced queue claims for general task types.
- Independent host observer evidence and runtime attribution under #2537.
- A production-grade verifier service or durable key custody.
- Production scheduling, uptime, customer operations, payment authority or economic activity.

## Next acceptance gates

After this isolated prototype passes, the next separate engineering slices should address: (1) adversarial tests for grant replay/revocation and concurrent dispatch; (2) a genuinely independent verifier boundary and append-only signed receipt verification; (3) a narrow read-only canary only after the existing runtime identity and owner-delegation gates pass. No live AgentZ runtime change is implied by this prototype.
