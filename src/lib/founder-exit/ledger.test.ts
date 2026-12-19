import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  attemptAction,
  beginExecution,
  completeVerified,
  ContinuityLog,
  recordIndependentVerification,
  recover,
  runFounderExitDrill,
  verificationReceiptSigningPayload,
  type ActionRecord,
  type AgentIdentity,
  type TrustedVerifierKey,
  type VerificationReceipt,
} from "./ledger";

describe("founder exit drill", () => {
  it("recovers the interrupted action once and keeps blockers visible", () => {
    const report = runFounderExitDrill();
    const failed = Object.entries({
      ...report.criteria,
      ...report.faults,
    }).filter(([, value]) => value !== "pass");
    expect(failed).toEqual([]);
    expect(report.production_side_effects).toBe(false);
    expect(report.stripe_called).toBe(false);
    expect(report.mail_sent).toBe(false);
    expect(report.migration_applied).toBe(false);
    expect(report.side_effect_applications).toBe(1);
    expect(report.duplicate_side_effects).toBe(1);
    expect(report.final_state).toBe("succeeded");
    expect(report.verification_status).toBe("observed_unverified");
    expect(report.economic.demo_zero.payment).toBe("simulated");
    expect(report.economic.founder_1000.recognized_revenue).toBe("blocked");
    expect(report.economic.unverified_entitlement.payment).toBe("unknown");
    const committed = JSON.parse(
      readFileSync("docs/evidence/founder-exit-drill.json", "utf8")
    );
    expect(report).toEqual(committed);
  });

  it("rolls the stored row back when the commit hook throws", () => {
    let calls = 0;
    const log = new ContinuityLog(() => {
      calls += 1;
      if (calls === 2) throw new Error("flush_failed");
    });
    const agent: AgentIdentity = {
      agent_id: "agent-rollback",
      identity_version: "1",
      capabilities: ["inspect"],
      revoked: false,
    };
    expect(() =>
      attemptAction(
        log,
        {
          action_id: "act_rollback",
          idempotency_key: "rollback-1",
          action_type: "inspect",
          agent,
          correlation_id: "corr-rollback",
          measurement_definition: "commit hook failure leaves the prior row",
        },
        new Date("2026-10-13T20:00:00.000Z")
      )
    ).toThrow("flush_failed");
    const row = log.ledger.get("act_rollback");
    expect(row?.state).toBe("queued");
    expect(row?.history).toHaveLength(1);
  });
});

describe("independent verification receipt boundary", () => {
  const now = new Date("2026-12-12T18:00:00.000Z");
  const hash = "a".repeat(64);
  const executor: AgentIdentity = {
    agent_id: "agent-executor",
    identity_version: "1",
    capabilities: ["inspect"],
    revoked: false,
  };
  function completedAction() {
    const log = new ContinuityLog();
    const created = attemptAction(
      log,
      {
        action_id: "act-verification",
        idempotency_key: "verify-1",
        action_type: "inspect",
        agent: executor,
        correlation_id: "corr-verification",
        measurement_definition: "hash-bound output evidence",
      },
      now
    );
    beginExecution(log, created.action.action_id, executor, now, 60_000);
    completeVerified(
      log,
      created.action.action_id,
      executor,
      {
        measurement_result: "inspection complete",
        verification_status: "observed_unverified",
        output_evidence_refs: ["artifact:sha256"],
        output_evidence_hashes: [hash],
      },
      new Date(now.getTime() + 1_000)
    );
    return log;
  }
  function keyring(revoked = false) {
    const pair = generateKeyPairSync("ed25519");
    const keys: TrustedVerifierKey[] = [
      {
        verifier_id: "verifier-independent",
        key_id: "verifier-key-1",
        public_key_pem: pair.publicKey
          .export({ type: "spki", format: "pem" })
          .toString(),
        revoked,
      },
    ];
    return { pair, keys };
  }
  function receipt(
    privateKey: KeyObject,
    overrides: Partial<VerificationReceipt> = {}
  ): VerificationReceipt {
    const unsigned = {
      action_id: "act-verification",
      verifier_id: "verifier-independent",
      verifier_key_id: "verifier-key-1",
      evidence_hashes: [hash],
      policy_version: "founder-exit-2026-10-13",
      issued_at: now.toISOString(),
      expires_at: new Date(now.getTime() + 60_000).toISOString(),
      result: "verified" as const,
      ...overrides,
    };
    return {
      ...unsigned,
      signature: sign(
        null,
        Buffer.from(verificationReceiptSigningPayload(unsigned)),
        privateKey
      ).toString("base64"),
    };
  }
  it("rejects executor self-certification", () => {
    const log = completedAction();
    expect(() =>
      completeVerified(
        log,
        "act-verification",
        executor,
        {
          measurement_result: "self-certified",
          verification_status: "verified",
          output_evidence_refs: ["artifact:sha256"],
          output_evidence_hashes: [hash],
        },
        new Date(now.getTime() + 2_000)
      )
    ).toThrow("independent_verifier_receipt_required");
    expect(
      log.ledger.get("act-verification")?.result_independently_verified
    ).toBe(false);
  });
  it("rejects direct patches that manufacture verified state", () => {
    const log = completedAction();
    expect(() =>
      log.ledger.transition(
        "act-verification",
        "succeeded",
        {
          verification_status: "verified",
          result_independently_verified: true,
        },
        "agent-executor",
        "forged",
        new Date(now.getTime() + 2_000)
      )
    ).toThrow("independent_verifier_receipt_required");
  });
  it("cannot independently verify output explicitly marked simulated", () => {
    const log = new ContinuityLog();
    const created = attemptAction(
      log,
      {
        action_id: "act-simulated",
        idempotency_key: "verify-simulated",
        action_type: "inspect",
        agent: executor,
        correlation_id: "corr-simulated",
        measurement_definition: "simulated output must remain non-verifiable",
      },
      now
    );
    beginExecution(log, created.action.action_id, executor, now, 60_000);
    completeVerified(
      log,
      created.action.action_id,
      executor,
      {
        measurement_result: "simulated inspection",
        verification_status: "observed_unverified",
        output_evidence_refs: ["artifact:simulated"],
        output_evidence_hashes: [hash],
        simulated: true,
      },
      new Date(now.getTime() + 1_000)
    );
    expect(log.ledger.get("act-simulated")?.verification_status).toBe(
      "simulated"
    );
    const { pair, keys } = keyring();
    const signed = receipt(pair.privateKey, { action_id: "act-simulated" });
    expect(() =>
      recordIndependentVerification(
        log,
        "act-simulated",
        signed,
        keys,
        new Date(now.getTime() + 2_000)
      )
    ).toThrow("simulated_output_cannot_be_verified");
  });

  it("rejects executor identity as verifier", () => {
    const log = completedAction();
    const { pair, keys } = keyring();
    expect(() =>
      recordIndependentVerification(
        log,
        "act-verification",
        receipt(pair.privateKey, { verifier_id: executor.agent_id }),
        keys,
        new Date(now.getTime() + 2_000)
      )
    ).toThrow("verifier_not_independent");
  });
  it("rejects revoked verifier keys", () => {
    const log = completedAction();
    const { pair, keys } = keyring(true);
    expect(() =>
      recordIndependentVerification(
        log,
        "act-verification",
        receipt(pair.privateKey),
        keys,
        new Date(now.getTime() + 2_000)
      )
    ).toThrow("verifier_key_untrusted_or_revoked");
  });
  it("rejects invalid signatures", () => {
    const log = completedAction();
    const { keys } = keyring();
    const forged = receipt(generateKeyPairSync("ed25519").privateKey);
    expect(() =>
      recordIndependentVerification(
        log,
        "act-verification",
        forged,
        keys,
        new Date(now.getTime() + 2_000)
      )
    ).toThrow("receipt_signature_invalid");
  });
  it("rejects evidence hash mismatches", () => {
    const log = completedAction();
    const { pair, keys } = keyring();
    const mismatched = receipt(pair.privateKey, {
      evidence_hashes: ["b".repeat(64)],
    });
    expect(() =>
      recordIndependentVerification(
        log,
        "act-verification",
        mismatched,
        keys,
        new Date(now.getTime() + 2_000)
      )
    ).toThrow("receipt_evidence_hash_mismatch");
  });
  it("rejects expired and future-dated receipts", () => {
    const log = completedAction();
    const { pair, keys } = keyring();
    const expired = receipt(pair.privateKey, { expires_at: now.toISOString() });
    expect(() =>
      recordIndependentVerification(
        log,
        "act-verification",
        expired,
        keys,
        new Date(now.getTime() + 2_000)
      )
    ).toThrow("receipt_expired_or_invalid_time");
    const future = receipt(pair.privateKey, {
      issued_at: new Date(now.getTime() + 30_000).toISOString(),
    });
    expect(() =>
      recordIndependentVerification(
        log,
        "act-verification",
        future,
        keys,
        new Date(now.getTime() + 2_000)
      )
    ).toThrow("receipt_expired_or_invalid_time");
  });
  it("rejects receipts bound to a different action", () => {
    const log = completedAction();
    const { pair, keys } = keyring();
    const wrongAction = receipt(pair.privateKey, { action_id: "act-other" });
    expect(() =>
      recordIndependentVerification(
        log,
        "act-verification",
        wrongAction,
        keys,
        new Date(now.getTime() + 2_000)
      )
    ).toThrow("receipt_action_mismatch");
  });
  it("accepts a valid distinct verifier receipt bound to exact output hashes", () => {
    const log = completedAction();
    const { pair, keys } = keyring();
    const signed = receipt(pair.privateKey);
    const verified = recordIndependentVerification(
      log,
      "act-verification",
      signed,
      keys,
      new Date(now.getTime() + 2_000)
    );
    expect(verified.verification_status).toBe("verified");
    expect(verified.result_independently_verified).toBe(true);
    expect(verified.verification_receipt).toEqual(signed);
    expect(verified.history.at(-1)?.actor).toBe("verifier-independent");
  });
  it("downgrades legacy stored verified flags that have no signed receipt", () => {
    const source = completedAction();
    const old = source.ledger.get("act-verification")!;
    const legacy = {
      ...old,
      verification_status: "verified" as const,
      result_independently_verified: true,
      verification_receipt: undefined,
      output_evidence_hashes: undefined,
    } as unknown as ActionRecord;
    const restored = new ContinuityLog();
    restored.ledger.loadRows([legacy]);
    const row = restored.ledger.get("act-verification");
    expect(row?.verification_status).toBe("observed_unverified");
    expect(row?.result_independently_verified).toBe(false);
    expect(row?.verification_receipt).toBeNull();
    expect(row?.history.at(-1)?.actor).toBe("ledger-load-compatibility");
  });

  it("does not independently verify an existing side effect during recovery", () => {
    const log = new ContinuityLog();
    const created = attemptAction(
      log,
      {
        action_id: "act-reconcile",
        idempotency_key: "reconcile-1",
        action_type: "inspect",
        agent: executor,
        correlation_id: "corr-reconcile",
        measurement_definition: "recover one existing side effect",
      },
      now
    );
    beginExecution(log, created.action.action_id, executor, now, 1_000);
    log.recordSideEffect("reconcile-1");
    recover(log, new Date(now.getTime() + 1_001), { actor: "recovery" });
    const row = log.ledger.get("act-reconcile");
    expect(row?.state).toBe("succeeded");
    expect(row?.verification_status).toBe("observed_unverified");
    expect(row?.result_independently_verified).toBe(false);
    expect(row?.verification_receipt).toBeNull();
  });
});
