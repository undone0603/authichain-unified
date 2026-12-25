/**
 * AgentZ Task Execution v0.1 — isolated, synthetic-only acceptance harness.
 *
 * No network APIs, environment credentials, production bindings, payments,
 * outbound messages, deployments, or runtime controls are used here.
 * The durable action record is the existing founder-exit action ledger.
 */
import {
  createHash,
  createPublicKey,
  randomUUID,
  sign,
  verify,
} from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";

const {
  attemptAction,
  beginExecution,
  FileContinuityLog,
  recover,
} = await import("../../src/lib/founder-exit/ledger.ts");

export const TASK_EXECUTION_V01 = "agentz-task-execution-v0.1";
export const SYNTHETIC_CAPABILITY = "inspect";
export const MAX_QUEUE_ACTIVE = 1;
export const MAX_GRANT_LIFETIME_MS = 10 * 60 * 1000;
export const LEASE_TTL_MS = 15 * 1000;

const PLAN_STEPS = Object.freeze([
  "validate_inline_records",
  "summarize_records",
  "independently_recompute",
]);
const GRANT_KEYS = Object.freeze([
  "version",
  "issuer",
  "audience",
  "task_id",
  "goal_sha256",
  "agent_id",
  "agent_identity_version",
  "agent_public_key_sha256",
  "plan_sha256",
  "capability",
  "resource_scope",
  "nonce",
  "issued_at",
  "expires_at",
  "max_attempts",
  "financial_limit_usd",
  "network_access",
  "production_access",
  "runtime_switch_over",
]);

function sortCanonical(value) {
  if (Array.isArray(value)) return value.map(sortCanonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, sortCanonical(value[key])])
    );
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(sortCanonical(value));
}

export function sha256(value) {
  const bytes = typeof value === "string" ? value : canonicalJson(value);
  return createHash("sha256").update(bytes, "utf8").digest("hex");
}

export function publicKeyFingerprint(publicKeyPem) {
  const key = createPublicKey(publicKeyPem);
  return createHash("sha256")
    .update(key.export({ type: "spki", format: "der" }))
    .digest("hex");
}

function exactKeys(value, keys) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    canonicalJson(Object.keys(value).sort()) === canonicalJson([...keys].sort());
}

function parseTime(value, name) {
  if (typeof value !== "string") throw new Error("invalid_" + name);
  const result = Date.parse(value);
  if (!Number.isFinite(result)) throw new Error("invalid_" + name);
  return result;
}

function validateGoalAndPlan(goal, plan) {
  if (!exactKeys(goal, ["id", "description", "acceptance_criteria"]) ||
      typeof goal.id !== "string" || !/^[a-z0-9][a-z0-9._-]{2,100}$/.test(goal.id) ||
      typeof goal.description !== "string" || goal.description.length < 10 ||
      goal.description.length > 500 ||
      !Array.isArray(goal.acceptance_criteria) ||
      goal.acceptance_criteria.length === 0 ||
      goal.acceptance_criteria.some((item) => typeof item !== "string" || item.length > 200)) {
    throw new Error("invalid_goal");
  }
  if (!exactKeys(plan, ["version", "task_id", "steps", "max_attempts"]) ||
      plan.version !== 1 || plan.task_id !== goal.id ||
      canonicalJson(plan.steps) !== canonicalJson(PLAN_STEPS) ||
      plan.max_attempts !== 2) {
    throw new Error("invalid_plan");
  }
  return sha256(plan);
}

export function validateSyntheticRecords(records) {
  if (!Array.isArray(records) || records.length < 1 || records.length > 20) {
    throw new Error("invalid_synthetic_records");
  }
  const seen = new Set();
  for (const row of records) {
    if (!exactKeys(row, ["id", "kind"]) ||
        typeof row.id !== "string" || !/^[a-z0-9][a-z0-9_-]{1,40}$/.test(row.id) ||
        typeof row.kind !== "string" || !["document", "observation"].includes(row.kind) ||
        seen.has(row.id)) {
      throw new Error("invalid_synthetic_record");
    }
    seen.add(row.id);
  }
  return records.map((row) => ({ id: row.id, kind: row.kind }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function summarizeSyntheticRecords(records) {
  const normalized = validateSyntheticRecords(records);
  const counts = {};
  for (const row of normalized) counts[row.kind] = (counts[row.kind] ?? 0) + 1;
  return {
    record_count: normalized.length,
    record_ids: normalized.map((row) => row.id),
    counts_by_kind: Object.fromEntries(Object.entries(counts).sort()),
    source_records_sha256: sha256(normalized),
  };
}

export function verifyOwnerGrant({
  grant,
  signature,
  ownerPublicKeyPem,
  goal,
  expectedPlanSha256,
  agent,
  agentPublicKeyPem,
}) {
  if (!exactKeys(grant, GRANT_KEYS) || grant.version !== 1 ||
      grant.issuer !== "owner-synthetic-fixture" ||
      grant.audience !== TASK_EXECUTION_V01 ||
      grant.task_id !== goal?.id ||
      grant.goal_sha256 !== sha256(goal) ||
      grant.plan_sha256 !== expectedPlanSha256 ||
      grant.agent_id !== agent.agent_id ||
      grant.agent_identity_version !== agent.identity_version ||
      grant.agent_public_key_sha256 !== publicKeyFingerprint(agentPublicKeyPem) ||
      grant.capability !== SYNTHETIC_CAPABILITY ||
      grant.resource_scope !== "inline_fixture_only" ||
      !/^[A-Za-z0-9_-]{16,128}$/.test(grant.nonce) ||
      grant.max_attempts !== 2 ||
      grant.financial_limit_usd !== 0 ||
      grant.network_access !== false ||
      grant.production_access !== false ||
      grant.runtime_switch_over !== false ||
      agent.revoked !== false ||
      !Array.isArray(agent.capabilities) ||
      !agent.capabilities.includes(SYNTHETIC_CAPABILITY)) {
    throw new Error("owner_grant_scope_or_binding_invalid");
  }

  const issuedAt = parseTime(grant.issued_at, "issued_at");
  const expiresAt = parseTime(grant.expires_at, "expires_at");
  // Authorization expiry always uses the process wall clock. Caller-supplied
  // ledger/simulation timestamps must never extend an owner's grant.
  const nowMs = Date.now();
  if (issuedAt > nowMs + 30_000 || expiresAt <= nowMs ||
      expiresAt <= issuedAt || expiresAt - issuedAt > MAX_GRANT_LIFETIME_MS) {
    throw new Error("owner_grant_expired_or_time_invalid");
  }

  if (typeof signature !== "string" ||
      Buffer.from(signature, "base64").toString("base64") !== signature) {
    throw new Error("owner_grant_signature_encoding_invalid");
  }
  const valid = verify(
    null,
    Buffer.from(canonicalJson(grant)),
    createPublicKey(ownerPublicKeyPem),
    Buffer.from(signature, "base64")
  );
  if (!valid) throw new Error("owner_grant_signature_invalid");

  return {
    grant_sha256: sha256(grant),
    goal_sha256: sha256(goal),
    plan_sha256: expectedPlanSha256,
    owner_key_sha256: publicKeyFingerprint(ownerPublicKeyPem),
    agent_key_sha256: grant.agent_public_key_sha256,
  };
}

/**
 * One-slot adapter over the existing durable action ledger.
 * Idempotency and leases are delegated to ledger primitives, not reimplemented.
 */
export class BoundedActionQueue {
  constructor(log, capacity = MAX_QUEUE_ACTIVE) {
    if (!Number.isInteger(capacity) || capacity !== MAX_QUEUE_ACTIVE) {
      throw new Error("v0.1_queue_capacity_must_be_one");
    }
    this.log = log;
    this.capacity = capacity;
  }

  enqueue(input, now) {
    const existing = this.log.ledger.findByIdempotency(input.idempotency_key);
    if (existing) return { action: existing, created: false };

    const activeStates = new Set([
      "queued",
      "blocked",
      "authorized",
      "running",
      "awaiting_external_result",
      "retryable_failure",
      "reconciliation_required",
    ]);
    const active = this.log.ledger.list()
      .filter((row) => activeStates.has(row.state)).length;
    if (active >= this.capacity) throw new Error("queue_capacity_exceeded");

    if (input.action_type !== SYNTHETIC_CAPABILITY) {
      throw new Error("v0.1_only_inspect_action_permitted");
    }
    return attemptAction(this.log, input, now);
  }

  claim(actionId, agent, now, ttlMs = LEASE_TTL_MS) {
    if (!Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > 60_000) {
      throw new Error("invalid_lease_ttl");
    }
    const current = this.log.ledger.get(actionId);
    if (!current) throw new Error("missing_action");
    if (current.state === "running") {
      const leaseIsActive =
        current.lease_owner &&
        current.lease_expires_at &&
        current.lease_expires_at > now.toISOString();
      throw new Error(leaseIsActive ? "lease_held" : "recovery_required");
    }
    if (current.state !== "authorized") throw new Error("not_dispatchable");
    return beginExecution(this.log, actionId, agent, now, ttlMs);
  }
}

function makeExecutionReceipt({ goal, planSha, records, output, agent, completedAt }) {
  const normalized = validateSyntheticRecords(records);
  return {
    schema: TASK_EXECUTION_V01 + ".execution",
    task_id: goal.id,
    goal_sha256: sha256(goal),
    plan_sha256: planSha,
    executor_id: agent.agent_id,
    executor_identity_version: agent.identity_version,
    input_sha256: sha256(normalized),
    output,
    output_sha256: sha256(output),
    execution_mode: "synthetic_local_only",
    network_access: false,
    production_access: false,
    financial_authority: false,
    external_side_effects: [],
    completed_at: completedAt.toISOString(),
  };
}

export function executeSyntheticTask({
  goal,
  plan,
  records,
  agent,
  executorPrivateKeyPem,
  completedAt = new Date(),
}) {
  const planSha = validateGoalAndPlan(goal, plan);
  if (!agent || agent.revoked || !agent.capabilities?.includes(SYNTHETIC_CAPABILITY)) {
    throw new Error("executor_not_authorized");
  }
  const output = summarizeSyntheticRecords(records);
  const receipt = makeExecutionReceipt({
    goal,
    planSha,
    records,
    output,
    agent,
    completedAt,
  });
  const signature = sign(
    null,
    Buffer.from(canonicalJson(receipt)),
    executorPrivateKeyPem
  ).toString("base64");
  return { receipt, signature };
}

export function independentlyVerifyExecution({
  goal,
  plan,
  records,
  grant,
  ownerSignature,
  ownerPublicKeyPem,
  agent,
  executorPublicKeyPem,
  executionReceipt,
  executionSignature,
  verifierId,
  verifierPublicKeyPem,
  verifierPrivateKeyPem,
  verifiedAt = new Date(),
}) {
  const planSha = validateGoalAndPlan(goal, plan);
  const normalized = validateSyntheticRecords(records);
  const authorization = verifyOwnerGrant({
    grant,
    signature: ownerSignature,
    ownerPublicKeyPem,
    goal,
    expectedPlanSha256: planSha,
    agent,
    agentPublicKeyPem: executorPublicKeyPem,
  });
  if (!exactKeys(executionReceipt, [
    "schema",
    "task_id",
    "goal_sha256",
    "plan_sha256",
    "executor_id",
    "executor_identity_version",
    "input_sha256",
    "output",
    "output_sha256",
    "execution_mode",
    "network_access",
    "production_access",
    "financial_authority",
    "external_side_effects",
    "completed_at",
  ])) {
    throw new Error("execution_receipt_schema_invalid");
  }

  const executorSignatureValid = verify(
    null,
    Buffer.from(canonicalJson(executionReceipt)),
    createPublicKey(executorPublicKeyPem),
    Buffer.from(executionSignature, "base64")
  );
  const expectedOutput = summarizeSyntheticRecords(normalized);
  const safeScope =
    executionReceipt.schema === TASK_EXECUTION_V01 + ".execution" &&
    executionReceipt.task_id === goal.id &&
    executionReceipt.goal_sha256 === sha256(goal) &&
    executionReceipt.plan_sha256 === planSha &&
    executionReceipt.executor_id === agent.agent_id &&
    executionReceipt.executor_identity_version === agent.identity_version &&
    executionReceipt.input_sha256 === sha256(normalized) &&
    executionReceipt.output_sha256 === sha256(executionReceipt.output) &&
    executionReceipt.execution_mode === "synthetic_local_only" &&
    executionReceipt.network_access === false &&
    executionReceipt.production_access === false &&
    executionReceipt.financial_authority === false &&
    canonicalJson(executionReceipt.external_side_effects) === "[]";

  if (!executorSignatureValid) throw new Error("executor_signature_invalid");
  if (!safeScope || canonicalJson(executionReceipt.output) !== canonicalJson(expectedOutput)) {
    throw new Error("independent_recomputation_failed");
  }

  const verifierKeyHash = publicKeyFingerprint(verifierPublicKeyPem);
  const derivedVerifierPublicKey = createPublicKey(verifierPrivateKeyPem);
  const derivedVerifierKeyHash = createHash("sha256")
    .update(derivedVerifierPublicKey.export({ type: "spki", format: "der" }))
    .digest("hex");
  if (
    typeof verifierId !== "string" ||
    verifierId.trim().length === 0 ||
    verifierId === agent.agent_id ||
    verifierKeyHash !== derivedVerifierKeyHash ||
    verifierKeyHash === publicKeyFingerprint(executorPublicKeyPem)
  ) {
    throw new Error("verifier_identity_or_key_not_independent");
  }

  const verificationReceipt = {
    schema: TASK_EXECUTION_V01 + ".verification",
    task_id: goal.id,
    execution_receipt_sha256: sha256(executionReceipt),
    executor_signature_valid: true,
    authorization_signature_valid: authorization.grant_sha256 === sha256(grant),
    source_digest_recomputed: true,
    output_recomputed: true,
    synthetic_scope_only: true,
    network_calls: 0,
    production_side_effects: 0,
    financial_actions: 0,
    status: "PASS_SYNTHETIC_ONLY",
    verifier_id: verifierId,
    verified_at: verifiedAt.toISOString(),
  };
  const verificationSignature = sign(
    null,
    Buffer.from(canonicalJson(verificationReceipt)),
    verifierPrivateKeyPem
  ).toString("base64");

  return { verificationReceipt, verificationSignature };
}

function rejectLinkedArtifactPath(filePath) {
  try {
    const entry = lstatSync(filePath);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) {
      throw new Error("task_execution_artifact_must_be_unlinked_regular_file");
    }
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
}

function validatePrivateTemporaryPaths(ledgerPath, receiptPath) {
  const ledger = resolve(ledgerPath);
  const receipt = resolve(receiptPath);
  if (ledger === receipt || dirname(ledger) !== dirname(receipt)) {
    throw new Error("ledger_and_receipt_must_share_private_directory");
  }

  const tempRoot = realpathSync(tmpdir());
  const rawParent = dirname(ledger);
  const rawParentStat = lstatSync(rawParent);
  if (rawParentStat.isSymbolicLink() || !rawParentStat.isDirectory()) {
    throw new Error("task_execution_paths_must_be_under_private_temp_directory");
  }
  const parent = realpathSync(rawParent);
  const relativeParent = relative(tempRoot, parent);
  if (
    !relativeParent ||
    relativeParent === ".." ||
    relativeParent.startsWith(".." + sep) ||
    isAbsolute(relativeParent)
  ) {
    throw new Error("task_execution_paths_must_be_under_private_temp_directory");
  }
  const parentStat = statSync(parent);
  if (
    !parentStat.isDirectory() ||
    (parentStat.mode & 0o077) !== 0 ||
    (typeof process.getuid === "function" && parentStat.uid !== process.getuid())
  ) {
    throw new Error("task_execution_temp_directory_must_be_mode_0700");
  }
  const safeLedger = join(parent, basename(ledger));
  const safeReceipt = join(parent, basename(receipt));
  rejectLinkedArtifactPath(safeLedger);
  rejectLinkedArtifactPath(safeReceipt);
  return { ledgerPath: safeLedger, receiptPath: safeReceipt };
}

function persistReceiptAtomically(receiptPath, bundle) {
  const parent = dirname(receiptPath);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const temporary = receiptPath + "." + process.pid + "." + randomUUID() + ".tmp";
  const bytes = Buffer.from(JSON.stringify(bundle, null, 2) + "\n", "utf8");
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    closeSync(fd);
    linkSync(temporary, receiptPath); // atomic create-if-absent; never overwrite
    unlinkSync(temporary);
    const dirFd = openSync(parent, "r");
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  } catch (error) {
    try { closeSync(fd); } catch {}
    try { unlinkSync(temporary); } catch {}
    throw error;
  }
  return sha256(bytes.toString("utf8"));
}

function buildReusableSkill(actionId, recovery) {
  const skill = {
    schema: TASK_EXECUTION_V01 + ".skill",
    skill_id: "skill.synthetic-evidence-summary.v0.1",
    task_kind: "synthetic_evidence_summary",
    derived_from_action_id: actionId,
    recovery_fingerprint: sha256({
      task_kind: "synthetic_evidence_summary",
      error_class: "interrupted_before_side_effect",
    }),
    trigger: "A worker lease expires before any side effect is submitted.",
    preconditions: [
      "The task is idempotent.",
      "The action ledger shows no submitted external request.",
      "The prior lease has expired.",
      "The owner grant remains valid.",
    ],
    procedure: [
      "Reopen the existing action ledger.",
      "Run bounded recovery against the expired lease.",
      "Wait until next_retry_at before reauthorization.",
      "Resume the same action ID and idempotency key.",
      "Execute the local task and request independent verification.",
    ],
    regression_cases: [
      "expired lease before side effect is retryable",
      "duplicate idempotency key returns the original action",
      "expired or revoked authority blocks dispatch",
      "ambiguous external outcome is quarantined, never blindly retried",
    ],
    recovery_requeued_count: recovery.requeued,
    scope: "synthetic_local_only",
    status: "validated_candidate",
  };
  return { ...skill, skill_sha256: sha256(skill) };
}

export async function runSyntheticCycle(options) {
  const {
    goal,
    plan,
    records,
    grant,
    ownerSignature,
    ownerPublicKeyPem,
    agent,
    executorPrivateKeyPem,
    executorPublicKeyPem,
    verifierId,
    verifierPrivateKeyPem,
    verifierPublicKeyPem,
    ledgerPath,
    receiptPath,
    startedAt = new Date(),
  } = options;

  const planSha = validateGoalAndPlan(goal, plan);
  const normalizedRecords = validateSyntheticRecords(records);
  const isolatedPaths = validatePrivateTemporaryPaths(ledgerPath, receiptPath);
  const authorization = verifyOwnerGrant({
    grant,
    signature: ownerSignature,
    ownerPublicKeyPem,
    goal,
    expectedPlanSha256: planSha,
    agent,
    agentPublicKeyPem: executorPublicKeyPem,
  });

  const log = new FileContinuityLog(isolatedPaths.ledgerPath);
  const queue = new BoundedActionQueue(log, MAX_QUEUE_ACTIVE);
  const idempotencyKey = "synthetic-v0.1:" + goal.id + ":" + planSha;
  const created = queue.enqueue({
    action_id: goal.id,
    idempotency_key: idempotencyKey,
    action_type: SYNTHETIC_CAPABILITY,
    agent,
    correlation_id: "corr:" + goal.id,
    trace_id: "trace:" + goal.id,
    measurement_definition: "synthetic inline fixture summary; no external side effects",
    input_evidence_refs: ["sha256:" + sha256(normalizedRecords)],
    retry_count: 0,
  }, startedAt);
  if (!created.created || created.action.state !== "authorized") {
    throw new Error("task_not_newly_authorized");
  }

  // Revalidate at the first dispatch boundary; enqueue-time approval alone is
  // not sufficient when the agent has since been revoked or the grant expired.
  verifyOwnerGrant({
    grant,
    signature: ownerSignature,
    ownerPublicKeyPem,
    goal,
    expectedPlanSha256: planSha,
    agent,
    agentPublicKeyPem: executorPublicKeyPem,
  });

  // Dispatch once, then simulate process interruption before any side effect.
  queue.claim(goal.id, agent, startedAt, LEASE_TTL_MS);
  const afterInterruption = new FileContinuityLog(ledgerPath);
  const recoveryAt = new Date(startedAt.getTime() + LEASE_TTL_MS + 1);
  const firstRecovery = recover(afterInterruption, recoveryAt, {
    actor: "isolated-recovery",
    maxRetries: 1,
    rng: () => 0,
  });
  const retryable = afterInterruption.ledger.get(goal.id);
  if (firstRecovery.requeued !== 1 || retryable?.state !== "retryable_failure") {
    throw new Error("interrupted_task_not_safely_recovered");
  }

  const retryDueAt = new Date(Date.parse(retryable.next_retry_at) + 1);
  const secondRecovery = recover(afterInterruption, retryDueAt, {
    actor: "isolated-recovery",
    maxRetries: 1,
    rng: () => 0,
  });
  const ready = afterInterruption.ledger.get(goal.id);
  if (secondRecovery.requeued !== 1 || ready?.state !== "authorized") {
    throw new Error("interrupted_task_not_reauthorized");
  }

  // Revalidate the owner grant at the actual dispatch boundary after recovery.
  const resumedAuthorization = verifyOwnerGrant({
    grant,
    signature: ownerSignature,
    ownerPublicKeyPem,
    goal,
    expectedPlanSha256: planSha,
    agent,
    agentPublicKeyPem: executorPublicKeyPem,
  });

  // Resume the same action, retaining its original idempotency key.
  const resumedQueue = new BoundedActionQueue(afterInterruption, MAX_QUEUE_ACTIVE);
  resumedQueue.claim(goal.id, agent, retryDueAt, LEASE_TTL_MS);
  const execution = executeSyntheticTask({
    goal,
    plan,
    records: normalizedRecords,
    agent,
    executorPrivateKeyPem,
    completedAt: new Date(retryDueAt.getTime() + 1),
  });

  const independent = independentlyVerifyExecution({
    goal,
    plan,
    records: normalizedRecords,
    grant,
    ownerSignature,
    ownerPublicKeyPem,
    agent,
    executorPublicKeyPem,
    executionReceipt: execution.receipt,
    executionSignature: execution.signature,
    verifierId,
    verifierPublicKeyPem,
    verifierPrivateKeyPem,
    verifiedAt: new Date(retryDueAt.getTime() + 2),
  });
  const verifierSignatureValid = verify(
    null,
    Buffer.from(canonicalJson(independent.verificationReceipt)),
    createPublicKey(verifierPublicKeyPem),
    Buffer.from(independent.verificationSignature, "base64")
  );
  if (!verifierSignatureValid ||
      independent.verificationReceipt.status !== "PASS_SYNTHETIC_ONLY") {
    throw new Error("independent_verifier_receipt_invalid");
  }

  const recovery = {
    simulated_process_restart: true,
    interrupted_before_side_effect: true,
    first_recovery: firstRecovery,
    second_recovery: secondRecovery,
    retry_count: ready.retry_count,
    same_action_id_resumed: ready.action_id === goal.id,
    same_idempotency_key: ready.idempotency_key === idempotencyKey,
    request_submitted: ready.request_submitted,
  };
  const reusableSkill = buildReusableSkill(goal.id, recovery);
  const bundle = {
    schema: TASK_EXECUTION_V01 + ".durable-receipt",
    classification: "simulated",
    task: { goal, plan, records: normalizedRecords },
    authorization: {
      grant,
      signature: ownerSignature,
      owner_public_key_pem: ownerPublicKeyPem,
      verification: authorization,
      verification_at_dispatch: resumedAuthorization,
    },
    execution: {
      receipt: execution.receipt,
      signature: execution.signature,
      executor_public_key_pem: executorPublicKeyPem,
    },
    independent_verification: {
      receipt: independent.verificationReceipt,
      signature: independent.verificationSignature,
      verifier_public_key_pem: verifierPublicKeyPem,
      signature_rechecked: verifierSignatureValid,
    },
    recovery,
    reusable_skill: reusableSkill,
    limitations: [
      "Synthetic fixture only; not evidence of real-world task success.",
      "Owner, executor and verifier keys are ephemeral test keys.",
      "No external network, credentials, payments, production APIs or runtime changes.",
      "File-backed ledger is an isolated acceptance adapter, not production queue storage.",
    ],
  };

  const receiptSha = persistReceiptAtomically(isolatedPaths.receiptPath, bundle);
  const currentLog = new FileContinuityLog(ledgerPath);
  const current = currentLog.ledger.get(goal.id);
  if (current?.state !== "running" || current.lease_owner !== agent.agent_id) {
    throw new Error("action_lease_changed_before_completion");
  }
  const completed = currentLog.ledger.transition(
    goal.id,
    "succeeded",
    {
      verification_status: "simulated",
      result_independently_verified: false,
      result_reconciled: false,
      external_completed: false,
      output_evidence_refs: ["sha256:" + receiptSha],
      measurement_result: "PASS_SYNTHETIC_ONLY; not real-world verification",
      lease_owner: null,
      lease_expires_at: null,
      recovery_instruction: null,
    },
    "independent-verifier:" + verifierId,
    "separate verifier signed the synthetic-only acceptance receipt",
    new Date(retryDueAt.getTime() + 3)
  );

  return {
    action: completed,
    receipt_path: isolatedPaths.receiptPath,
    receipt_sha256: receiptSha,
    recovery,
    reusable_skill: reusableSkill,
    classification: "simulated",
    production_side_effects: false,
    network_calls: 0,
    financial_actions: 0,
    runtime_switch_over: false,
  };
}
