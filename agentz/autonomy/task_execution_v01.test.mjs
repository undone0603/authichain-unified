import test from "node:test";
import assert from "node:assert/strict";
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BoundedActionQueue,
  canonicalJson,
  executeSyntheticTask,
  independentlyVerifyExecution,
  runSyntheticCycle,
  sha256,
  verifyOwnerGrant,
} from "./task_execution_v01.mjs";

import {
  attemptAction,
  beginExecution,
  ContinuityLog,
  FileContinuityLog,
  markSubmitted,
  recover,
} from "../../src/lib/founder-exit/ledger.ts";

function keyPair() {
  const pair = generateKeyPairSync("ed25519");
  return {
    privateKeyPem: pair.privateKey.export({ type: "pkcs8", format: "pem" }),
    publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }),
  };
}

function fingerprint(pem) {
  return createHash("sha256")
    .update(createPublicKey(pem).export({ type: "spki", format: "der" }))
    .digest("hex");
}

function signGrant(grant, ownerPrivateKeyPem) {
  return sign(null, Buffer.from(canonicalJson(grant)), ownerPrivateKeyPem).toString("base64");
}

function fixture(now = new Date()) {
  const owner = keyPair();
  const executor = keyPair();
  const verifier = keyPair();
  const agent = {
    agent_id: "agentz-synthetic-v01",
    identity_version: "synthetic-test-key-v1",
    capabilities: ["inspect"],
    revoked: false,
  };
  const goal = {
    id: "synthetic-evidence-inventory",
    description: "Build a reproducible inventory from inline synthetic records.",
    acceptance_criteria: [
      "Every input record is represented exactly once.",
      "A separate verifier recomputes the output.",
      "No network, production or financial action occurs.",
    ],
  };
  const plan = {
    version: 1,
    task_id: goal.id,
    steps: [
      "validate_inline_records",
      "summarize_records",
      "independently_recompute",
    ],
    max_attempts: 2,
  };
  const records = [
    { id: "sample-02", kind: "observation" },
    { id: "sample-01", kind: "document" },
  ];
  const grant = {
    version: 1,
    issuer: "owner-synthetic-fixture",
    audience: "agentz-task-execution-v0.1",
    task_id: goal.id,
    goal_sha256: sha256(goal),
    agent_id: agent.agent_id,
    agent_identity_version: agent.identity_version,
    agent_public_key_sha256: fingerprint(executor.publicKeyPem),
    plan_sha256: sha256(plan),
    capability: "inspect",
    resource_scope: "inline_fixture_only",
    nonce: "synthetic-nonce-0123456789",
    issued_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 5 * 60 * 1000).toISOString(),
    max_attempts: 2,
    financial_limit_usd: 0,
    network_access: false,
    production_access: false,
    runtime_switch_over: false,
  };
  const ownerSignature = signGrant(grant, owner.privateKeyPem);
  return {
    now,
    owner,
    executor,
    verifier,
    agent,
    goal,
    plan,
    records,
    grant,
    ownerSignature,
  };
}

function tempWorkspace() {
  return mkdtempSync(join(tmpdir(), "agentz-task-execution-v01-"));
}

test("synthetic cycle completes through recovery and produces a reusable skill", async () => {
  const f = fixture();
  const root = tempWorkspace();
  try {
    const ledgerPath = join(root, "actions.json");
    const receiptPath = join(root, "receipt.json");
    const result = await runSyntheticCycle({
      ...f,
      startedAt: f.now,
      verifierId: "independent-fixture-verifier",
      executorPrivateKeyPem: f.executor.privateKeyPem,
      executorPublicKeyPem: f.executor.publicKeyPem,
      verifierPrivateKeyPem: f.verifier.privateKeyPem,
      verifierPublicKeyPem: f.verifier.publicKeyPem,
      ownerPublicKeyPem: f.owner.publicKeyPem,
      ledgerPath,
      receiptPath,
    });

    assert.equal(result.action.state, "succeeded");
    assert.equal(result.action.verification_status, "simulated");
    assert.equal(result.action.result_independently_verified, false);
    assert.equal(result.action.result_reconciled, false);
    assert.equal(result.action.external_completed, false);
    assert.equal(result.classification, "simulated");
    assert.equal(result.production_side_effects, false);
    assert.equal(result.network_calls, 0);
    assert.equal(result.financial_actions, 0);
    assert.equal(result.runtime_switch_over, false);
    assert.equal(result.recovery.first_recovery.requeued, 1);
    assert.equal(result.recovery.second_recovery.requeued, 1);
    assert.equal(result.recovery.same_action_id_resumed, true);
    assert.equal(result.recovery.same_idempotency_key, true);
    assert.equal(result.recovery.request_submitted, false);
    assert.equal(result.reusable_skill.status, "validated_candidate");
    assert.equal(result.reusable_skill.derived_from_action_id, f.goal.id);

    const bundle = JSON.parse(readFileSync(receiptPath, "utf8"));
    assert.equal(bundle.classification, "simulated");
    assert.equal(bundle.independent_verification.receipt.status, "PASS_SYNTHETIC_ONLY");
    assert.equal(bundle.independent_verification.signature_rechecked, true);
    assert.equal(bundle.independent_verification.receipt.network_calls, 0);
    assert.equal(bundle.reusable_skill.skill_sha256, result.reusable_skill.skill_sha256);
    assert.equal(bundle.authorization.owner_public_key_pem, f.owner.publicKeyPem);
    assert.equal(bundle.authorization.grant.goal_sha256, sha256(f.goal));
    assert.equal(bundle.execution.executor_public_key_pem, f.executor.publicKeyPem);
    assert.equal(bundle.independent_verification.verifier_public_key_pem, f.verifier.publicKeyPem);
    assert.equal(JSON.stringify(bundle).includes(f.owner.privateKeyPem), false);
    assert.equal(JSON.stringify(bundle).includes(f.executor.privateKeyPem), false);
    assert.equal(JSON.stringify(bundle).includes(f.verifier.privateKeyPem), false);
    assert.equal(statSync(receiptPath).mode & 0o777, 0o600);

    const restartedLedger = new FileContinuityLog(ledgerPath);
    const persisted = restartedLedger.ledger.get(f.goal.id);
    assert.equal(persisted.state, "succeeded");
    assert.equal(persisted.verification_status, "simulated");
    assert.deepEqual(persisted.output_evidence_refs, ["sha256:" + result.receipt_sha256]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("a persisted task grant cannot be replayed to create a second execution", async () => {
  const f = fixture();
  const root = tempWorkspace();
  try {
    const options = {
      ...f,
      startedAt: f.now,
      verifierId: "independent-fixture-verifier",
      executorPrivateKeyPem: f.executor.privateKeyPem,
      executorPublicKeyPem: f.executor.publicKeyPem,
      verifierPrivateKeyPem: f.verifier.privateKeyPem,
      verifierPublicKeyPem: f.verifier.publicKeyPem,
      ownerPublicKeyPem: f.owner.publicKeyPem,
      ledgerPath: join(root, "actions.json"),
      receiptPath: join(root, "receipt.json"),
    };
    const first = await runSyntheticCycle(options);
    const persistedBeforeReplay = new FileContinuityLog(options.ledgerPath);
    const priorHistoryLength = persistedBeforeReplay.ledger.get(f.goal.id).history.length;

    await assert.rejects(
      runSyntheticCycle({
        ...options,
        receiptPath: join(root, "replayed-receipt.json"),
      }),
      /task_not_newly_authorized/
    );

    const persistedAfterReplay = new FileContinuityLog(options.ledgerPath);
    assert.equal(persistedAfterReplay.ledger.list().length, 1);
    assert.equal(persistedAfterReplay.ledger.get(f.goal.id).state, "succeeded");
    assert.equal(
      persistedAfterReplay.ledger.get(f.goal.id).history.length,
      priorHistoryLength
    );
    assert.equal(existsSync(join(root, "replayed-receipt.json")), false);
    assert.equal(first.action.idempotency_key, persistedAfterReplay.ledger.get(f.goal.id).idempotency_key);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("two racing queue submissions and competing lease claims have one winner", async () => {
  const f = fixture();
  const log = new ContinuityLog();
  const queueA = new BoundedActionQueue(log);
  const queueB = new BoundedActionQueue(log);
  const inputA = {
    action_id: "synthetic-race-task-a",
    idempotency_key: "v01-race-idempotency-a",
    action_type: "inspect",
    agent: f.agent,
    correlation_id: "corr-race-a",
    measurement_definition: "single-slot synthetic queue admission",
  };
  const inputB = {
    ...inputA,
    action_id: "synthetic-race-task-b",
    idempotency_key: "v01-race-idempotency-b",
  };

  const admissions = await Promise.allSettled([
    Promise.resolve().then(() => queueA.enqueue(inputA, f.now)),
    Promise.resolve().then(() => queueB.enqueue(inputB, f.now)),
  ]);
  const admitted = admissions.filter((result) => result.status === "fulfilled");
  const rejected = admissions.filter((result) => result.status === "rejected");
  assert.equal(admitted.length, 1);
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].reason.message, /queue_capacity_exceeded/);

  const actionId = admitted[0].value.action.action_id;
  const workerA = { ...f.agent, agent_id: "agentz-worker-a" };
  const workerB = { ...f.agent, agent_id: "agentz-worker-b" };
  const claims = await Promise.allSettled([
    Promise.resolve().then(() => queueA.claim(actionId, workerA, f.now)),
    Promise.resolve().then(() => queueB.claim(actionId, workerB, f.now)),
  ]);
  assert.equal(claims.filter((result) => result.status === "fulfilled").length, 1);
  const losingClaim = claims.find((result) => result.status === "rejected");
  assert.match(losingClaim.reason.message, /lease_held/);

  const winningWorker = claims[0].status === "fulfilled" ? workerA : workerB;
  assert.throws(
    () => queueA.claim(actionId, winningWorker, new Date(f.now.getTime() + 1)),
    /lease_held/
  );
  assert.throws(
    () => queueA.claim(actionId, winningWorker, new Date(f.now.getTime() + 20_000)),
    /recovery_required/
  );
  assert.equal(log.ledger.get(actionId).state, "running");
});

test("revocation between admission and dispatch prevents lease acquisition", () => {
  const f = fixture();
  const log = new ContinuityLog();
  const queue = new BoundedActionQueue(log);
  const { action } = queue.enqueue({
    action_id: "synthetic-revoke-before-dispatch",
    idempotency_key: "v01-revoke-before-dispatch",
    action_type: "inspect",
    agent: f.agent,
    correlation_id: "corr-revoke-before-dispatch",
    measurement_definition: "revoked principal must not acquire an execution lease",
  }, f.now);

  f.agent.revoked = true;
  assert.throws(
    () => queue.claim(action.action_id, f.agent, f.now),
    /revoked/
  );
  assert.equal(log.ledger.get(action.action_id).state, "authorized");
  assert.equal(log.ledger.get(action.action_id).lease_owner, null);
});

test("revocation after execution but before appraisal prevents verifier acceptance", () => {
  const f = fixture();
  const execution = executeSyntheticTask({
    goal: f.goal,
    plan: f.plan,
    records: f.records,
    agent: f.agent,
    executorPrivateKeyPem: f.executor.privateKeyPem,
    completedAt: f.now,
  });
  f.agent.revoked = true;

  assert.throws(() => independentlyVerifyExecution({
    goal: f.goal,
    plan: f.plan,
    records: f.records,
    grant: f.grant,
    ownerSignature: f.ownerSignature,
    ownerPublicKeyPem: f.owner.publicKeyPem,
    agent: f.agent,
    executorPublicKeyPem: f.executor.publicKeyPem,
    executionReceipt: execution.receipt,
    executionSignature: execution.signature,
    verifierId: "independent-verifier",
    verifierPublicKeyPem: f.verifier.publicKeyPem,
    verifierPrivateKeyPem: f.verifier.privateKeyPem,
    verifiedAt: f.now,
  }), /owner_grant_scope_or_binding_invalid/);
});

test("task execution refuses artifact paths outside a private temporary directory", async () => {
  const f = fixture();
  const outsideRoot = tmpdir();
  await assert.rejects(runSyntheticCycle({
    ...f,
    startedAt: f.now,
    verifierId: "verifier",
    executorPrivateKeyPem: f.executor.privateKeyPem,
    executorPublicKeyPem: f.executor.publicKeyPem,
    verifierPrivateKeyPem: f.verifier.privateKeyPem,
    verifierPublicKeyPem: f.verifier.publicKeyPem,
    ownerPublicKeyPem: f.owner.publicKeyPem,
    ledgerPath: join(outsideRoot, "agentz-v01-ledger-outside.json"),
    receiptPath: join(outsideRoot, "agentz-v01-receipt-outside.json"),
  }));
});

test("owner signature binds the exact goal, plan, agent key and zero-authority scope", () => {
  const f = fixture();
  const result = verifyOwnerGrant({
    grant: f.grant,
    signature: f.ownerSignature,
    ownerPublicKeyPem: f.owner.publicKeyPem,
    goal: f.goal,
    expectedPlanSha256: sha256(f.plan),
    agent: f.agent,
    agentPublicKeyPem: f.executor.publicKeyPem,
  });
  assert.equal(result.plan_sha256, sha256(f.plan));
  assert.equal(result.agent_key_sha256, f.grant.agent_public_key_sha256);

  const tampered = { ...f.grant, financial_limit_usd: 1 };
  assert.throws(() => verifyOwnerGrant({
    grant: tampered,
    signature: f.ownerSignature,
    ownerPublicKeyPem: f.owner.publicKeyPem,
    goal: f.goal,
    expectedPlanSha256: sha256(f.plan),
    agent: f.agent,
    agentPublicKeyPem: f.executor.publicKeyPem,
  }), /owner_grant_scope_or_binding_invalid|owner_grant_signature_invalid/);
});


test("owner grant binds the full goal description and acceptance criteria", async () => {
  const f = fixture();
  const root = tempWorkspace();
  try {
    const common = {
      ...f,
      startedAt: f.now,
      verifierId: "independent-fixture-verifier",
      executorPrivateKeyPem: f.executor.privateKeyPem,
      executorPublicKeyPem: f.executor.publicKeyPem,
      verifierPrivateKeyPem: f.verifier.privateKeyPem,
      verifierPublicKeyPem: f.verifier.publicKeyPem,
      ownerPublicKeyPem: f.owner.publicKeyPem,
    };
    const changedGoals = [
      {
        ...f.goal,
        description: f.goal.description + " This changed after the owner signed.",
      },
      {
        ...f.goal,
        acceptance_criteria: [
          ...f.goal.acceptance_criteria,
          "An additional requirement that was not owner-approved.",
        ],
      },
    ];

    for (const [index, goal] of changedGoals.entries()) {
      const ledgerPath = join(root, "changed-goal-" + index + "-actions.json");
      const receiptPath = join(root, "changed-goal-" + index + "-receipt.json");
      await assert.rejects(
        runSyntheticCycle({
          ...common,
          goal,
          ledgerPath,
          receiptPath,
        }),
        /owner_grant_scope_or_binding_invalid/
      );
      assert.equal(existsSync(ledgerPath), false);
      assert.equal(existsSync(receiptPath), false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("expired, mismatched and revoked grants cannot dispatch work", () => {
  const f = fixture();
  const expiredGrant = {
    ...f.grant,
    issued_at: new Date(f.now.getTime() - 6 * 60 * 1000).toISOString(),
    expires_at: new Date(f.now.getTime() - 60 * 1000).toISOString(),
  };
  const expiredSignature = signGrant(expiredGrant, f.owner.privateKeyPem);
  assert.throws(() => verifyOwnerGrant({
    grant: expiredGrant,
    signature: expiredSignature,
    ownerPublicKeyPem: f.owner.publicKeyPem,
    goal: f.goal,
    expectedPlanSha256: sha256(f.plan),
    agent: f.agent,
    agentPublicKeyPem: f.executor.publicKeyPem,
  }), /owner_grant_expired_or_time_invalid/);

  assert.throws(() => verifyOwnerGrant({
    grant: f.grant,
    signature: f.ownerSignature,
    ownerPublicKeyPem: f.owner.publicKeyPem,
    goal: { ...f.goal, id: "another-task" },
    expectedPlanSha256: sha256(f.plan),
    agent: f.agent,
    agentPublicKeyPem: f.executor.publicKeyPem,
  }), /owner_grant_scope_or_binding_invalid/);

  assert.throws(() => verifyOwnerGrant({
    grant: f.grant,
    signature: f.ownerSignature,
    ownerPublicKeyPem: f.owner.publicKeyPem,
    goal: f.goal,
    expectedPlanSha256: sha256(f.plan),
    agent: { ...f.agent, revoked: true },
    agentPublicKeyPem: f.executor.publicKeyPem,
  }), /owner_grant_scope_or_binding_invalid/);
});


test("a backdated synthetic start cannot revive an owner grant expired in real time", async () => {
  const f = fixture();
  const root = tempWorkspace();
  try {
    const expiredGrant = {
      ...f.grant,
      issued_at: new Date(f.now.getTime() - 6 * 60 * 1000).toISOString(),
      expires_at: new Date(f.now.getTime() - 60 * 1000).toISOString(),
    };
    const expiredSignature = signGrant(expiredGrant, f.owner.privateKeyPem);
    const backdatedStart = new Date(f.now.getTime() - 5 * 60 * 1000);
    assert.ok(Date.parse(expiredGrant.issued_at) < backdatedStart.getTime());
    assert.ok(backdatedStart.getTime() < Date.parse(expiredGrant.expires_at));

    const ledgerPath = join(root, "backdated-actions.json");
    const receiptPath = join(root, "backdated-receipt.json");
    await assert.rejects(
      runSyntheticCycle({
        ...f,
        grant: expiredGrant,
        ownerSignature: expiredSignature,
        startedAt: backdatedStart,
        verifierId: "independent-fixture-verifier",
        executorPrivateKeyPem: f.executor.privateKeyPem,
        executorPublicKeyPem: f.executor.publicKeyPem,
        verifierPrivateKeyPem: f.verifier.privateKeyPem,
        verifierPublicKeyPem: f.verifier.publicKeyPem,
        ownerPublicKeyPem: f.owner.publicKeyPem,
        ledgerPath,
        receiptPath,
      }),
      /owner_grant_expired_or_time_invalid/
    );
    assert.equal(existsSync(ledgerPath), false);
    assert.equal(existsSync(receiptPath), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("single-slot action queue deduplicates idempotency keys and rejects a second task", () => {
  const f = fixture();
  const log = new ContinuityLog();
  const queue = new BoundedActionQueue(log);
  const firstInput = {
    action_id: f.goal.id,
    idempotency_key: "v01-test-idempotency-0001",
    action_type: "inspect",
    agent: f.agent,
    correlation_id: "corr-test-1",
    measurement_definition: "one local synthetic task",
  };
  const first = queue.enqueue(firstInput, f.now);
  const duplicate = queue.enqueue(firstInput, f.now);
  assert.equal(first.created, true);
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.action.action_id, first.action.action_id);

  assert.throws(() => queue.enqueue({
    ...firstInput,
    action_id: "another-synthetic-task",
    idempotency_key: "v01-test-idempotency-0002",
  }, f.now), /queue_capacity_exceeded/);
});

test("independent verifier rejects a tampered execution receipt", () => {
  const f = fixture();
  const execution = executeSyntheticTask({
    goal: f.goal,
    plan: f.plan,
    records: f.records,
    agent: f.agent,
    executorPrivateKeyPem: f.executor.privateKeyPem,
    completedAt: f.now,
  });
  const tampered = {
    ...execution.receipt,
    output: { ...execution.receipt.output, record_count: 99 },
  };
  assert.throws(() => independentlyVerifyExecution({
    goal: f.goal,
    plan: f.plan,
    records: f.records,
    grant: f.grant,
    ownerSignature: f.ownerSignature,
    ownerPublicKeyPem: f.owner.publicKeyPem,
    agent: f.agent,
    executorPublicKeyPem: f.executor.publicKeyPem,
    executionReceipt: tampered,
    executionSignature: execution.signature,
    verifierId: "independent-verifier",
    verifierPrivateKeyPem: f.verifier.privateKeyPem,
    verifiedAt: f.now,
  }), /executor_signature_invalid|independent_recomputation_failed/);
});


test("independent verifier must use a different identity and a matching, distinct key", () => {
  const f = fixture();
  const execution = executeSyntheticTask({
    goal: f.goal,
    plan: f.plan,
    records: f.records,
    agent: f.agent,
    executorPrivateKeyPem: f.executor.privateKeyPem,
    completedAt: f.now,
  });
  const common = {
    goal: f.goal,
    plan: f.plan,
    records: f.records,
    grant: f.grant,
    ownerSignature: f.ownerSignature,
    ownerPublicKeyPem: f.owner.publicKeyPem,
    agent: f.agent,
    executorPublicKeyPem: f.executor.publicKeyPem,
    executionReceipt: execution.receipt,
    executionSignature: execution.signature,
    verifierPrivateKeyPem: f.verifier.privateKeyPem,
    verifierPublicKeyPem: f.verifier.publicKeyPem,
    verifiedAt: f.now,
  };

  assert.throws(() => independentlyVerifyExecution({
    ...common,
    verifierId: f.agent.agent_id,
  }), /verifier_identity_or_key_not_independent/);

  assert.throws(() => independentlyVerifyExecution({
    ...common,
    verifierId: "separate-verifier-label",
    verifierPrivateKeyPem: f.executor.privateKeyPem,
    verifierPublicKeyPem: f.executor.publicKeyPem,
  }), /verifier_identity_or_key_not_independent/);

  assert.throws(() => independentlyVerifyExecution({
    ...common,
    verifierId: "separate-verifier-label",
    verifierPublicKeyPem: f.executor.publicKeyPem,
  }), /verifier_identity_or_key_not_independent/);
});

test("private artifact directory rejects symlinked and multiply-linked ledger or receipt files", async () => {
  const f = fixture();
  const root = tempWorkspace();
  const outside = tempWorkspace();
  try {
    const outsideFile = join(outside, "outside.json");
    const original = JSON.stringify({ actions: [], side_effects: [] });
    writeFileSync(outsideFile, original, { mode: 0o600 });

    const common = {
      ...f,
      startedAt: f.now,
      verifierId: "independent-fixture-verifier",
      executorPrivateKeyPem: f.executor.privateKeyPem,
      executorPublicKeyPem: f.executor.publicKeyPem,
      verifierPrivateKeyPem: f.verifier.privateKeyPem,
      verifierPublicKeyPem: f.verifier.publicKeyPem,
      ownerPublicKeyPem: f.owner.publicKeyPem,
    };

    const symlinkLedger = join(root, "symlink-ledger.json");
    symlinkSync(outsideFile, symlinkLedger);
    await assert.rejects(runSyntheticCycle({
      ...common,
      ledgerPath: symlinkLedger,
      receiptPath: join(root, "symlink-ledger-receipt.json"),
    }));

    const hardlinkLedger = join(root, "hardlink-ledger.json");
    linkSync(outsideFile, hardlinkLedger);
    await assert.rejects(runSyntheticCycle({
      ...common,
      ledgerPath: hardlinkLedger,
      receiptPath: join(root, "hardlink-ledger-receipt.json"),
    }));

    const symlinkReceipt = join(root, "symlink-receipt.json");
    symlinkSync(outsideFile, symlinkReceipt);
    await assert.rejects(runSyntheticCycle({
      ...common,
      ledgerPath: join(root, "symlink-receipt-ledger.json"),
      receiptPath: symlinkReceipt,
    }));

    const hardlinkReceipt = join(root, "hardlink-receipt.json");
    linkSync(outsideFile, hardlinkReceipt);
    await assert.rejects(runSyntheticCycle({
      ...common,
      ledgerPath: join(root, "hardlink-receipt-ledger.json"),
      receiptPath: hardlinkReceipt,
    }));

    assert.equal(readFileSync(outsideFile, "utf8"), original);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("recovery quarantines an uncertain submitted operation instead of retrying it", () => {
  const f = fixture();
  const log = new ContinuityLog();
  const input = {
    action_id: "uncertain-submission",
    idempotency_key: "v01-uncertain-outcome-001",
    action_type: "inspect",
    agent: f.agent,
    correlation_id: "corr-uncertain",
    measurement_definition: "unknown external outcome is quarantined",
  };
  const { action } = attemptAction(log, input, f.now);
  beginExecution(log, action.action_id, f.agent, f.now, 1000);
  markSubmitted(log, action.action_id, f.agent.agent_id, new Date(f.now.getTime() + 1));
  const result = recover(log, new Date(f.now.getTime() + 2000), {
    actor: "test-recovery",
    maxRetries: 1,
  });
  assert.equal(result.quarantined, 1);
  assert.equal(result.requeued, 0);
  assert.equal(log.ledger.get(action.action_id).state, "reconciliation_required");
});

test("synthetic task validator rejects duplicate and malformed records before writing", async () => {
  const f = fixture();
  const root = tempWorkspace();
  try {
    await assert.rejects(runSyntheticCycle({
      ...f,
      startedAt: f.now,
      records: [
        { id: "same-record", kind: "document" },
        { id: "same-record", kind: "observation" },
      ],
      verifierId: "verifier",
      executorPrivateKeyPem: f.executor.privateKeyPem,
      executorPublicKeyPem: f.executor.publicKeyPem,
      verifierPrivateKeyPem: f.verifier.privateKeyPem,
      verifierPublicKeyPem: f.verifier.publicKeyPem,
      ownerPublicKeyPem: f.owner.publicKeyPem,
      ledgerPath: join(root, "actions.json"),
      receiptPath: join(root, "receipt.json"),
    }), /invalid_synthetic_record/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("BoundedActionQueue counts blocked actions toward one-slot limit", () => {
  const f = fixture();
  const root = tempWorkspace();
  try {
    const ledgerPath = join(root, "blocked-actions.json");
    const log = new FileContinuityLog(ledgerPath);
    const queue = new BoundedActionQueue(log, 1);
    const first = queue.enqueue({
      action_id: "synthetic-blocked-slot-1",
      idempotency_key: "blocked-slot-1",
      action_type: "inspect",
      agent: f.agent,
      correlation_id: "corr-blocked-slot-1",
      measurement_definition: "blocked action must occupy the single queue slot",
      secret_required: true,
    }, f.now);
    assert.equal(first.action.state, "blocked");
    assert.throws(() => queue.enqueue({
      action_id: "synthetic-blocked-slot-2",
      idempotency_key: "blocked-slot-2",
      action_type: "inspect",
      agent: f.agent,
      correlation_id: "corr-blocked-slot-2",
      measurement_definition: "second task must be rejected while first is blocked",
    }, f.now), /queue_capacity_exceeded/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runSyntheticCycle rejects symlinked parent temp directory", async () => {
  const f = fixture();
  const root = tempWorkspace();
  const linkDir = join(tmpdir(), "task-exec-symlink-" + Math.random().toString(16).slice(2));
  try {
    symlinkSync(root, linkDir, "dir");
    await assert.rejects(runSyntheticCycle({
      ...f,
      startedAt: f.now,
      verifierId: "verifier",
      executorPrivateKeyPem: f.executor.privateKeyPem,
      executorPublicKeyPem: f.executor.publicKeyPem,
      verifierPrivateKeyPem: f.verifier.privateKeyPem,
      verifierPublicKeyPem: f.verifier.publicKeyPem,
      ownerPublicKeyPem: f.owner.publicKeyPem,
      ledgerPath: join(linkDir, "actions.json"),
      receiptPath: join(linkDir, "receipt.json"),
    }), /task_execution_paths_must_be_under_private_temp_directory/);
  } finally {
    rmSync(linkDir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});
