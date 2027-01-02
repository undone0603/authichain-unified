/**
 * Shared SI execution trust kernel.
 *
 * This is deliberately separate from product/identity verification in
 * evaluate.mjs. It evaluates authority to perform one exact task action.
 * All authoritative identity, delegation, revocation, replay and audit
 * operations are injected by the host. Missing callbacks fail closed.
 *
 * No network, storage, credentials, or implicit allow policy lives here.
 */

const DECISIONS = Object.freeze({ ALLOW: "ALLOW", DENY: "DENY", HOLD: "HOLD" });
const MODES = new Set(["read", "analyze", "write", "execute"]);
const HIGH_CONSEQUENCE = new Set([
  "external_message", "public_post", "form_submission", "purchase",
  "payment", "contract", "production_deployment", "data_mutation",
  "rights_affecting_decision",
]);
const SHA256 = /^sha256:[a-fA-F0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function nonempty(value) {
  return typeof value === "string" && value.trim().length > 0;
}
function validDate(value) {
  return nonempty(value) && Number.isFinite(Date.parse(value));
}
function sameIdentity(a, b) {
  return isRecord(a) && isRecord(b) &&
    a.issuer === b.issuer && a.subject === b.subject &&
    a.audience === b.audience &&
    (a.key_id ?? null) === (b.key_id ?? null);
}

/** Structural and semantic validation. JSON Schema remains the published contract. */
export function validateTaskEnvelope(envelope, { now = Date.now() } = {}) {
  const errors = [];
  if (!isRecord(envelope)) return ["envelope_not_object"];
  if (envelope.schema_version !== "1.0.0") errors.push("schema_version_unsupported");
  if (!ID.test(envelope.task_id ?? "")) errors.push("task_id_invalid");
  if (!nonempty(envelope.objective) || envelope.objective.length > 8000) errors.push("objective_invalid");
  if (!nonempty(envelope.domain) || envelope.domain.length > 128) errors.push("domain_invalid");
  for (const key of ["requesting_principal", "executing_agent"]) {
    const identity = envelope[key];
    if (!isRecord(identity) || !nonempty(identity.issuer) ||
        !nonempty(identity.subject) || !nonempty(identity.audience)) {
      errors.push(key + "_invalid");
    }
  }
  if (!validDate(envelope.issued_at)) errors.push("issued_at_invalid");
  if (!validDate(envelope.expires_at)) errors.push("expires_at_invalid");
  if (validDate(envelope.issued_at) && validDate(envelope.expires_at)) {
    const issued = Date.parse(envelope.issued_at);
    const expires = Date.parse(envelope.expires_at);
    if (issued > now + 30_000) errors.push("issued_at_in_future");
    if (expires <= issued) errors.push("expiry_not_after_issuance");
    if (expires <= now) errors.push("task_expired");
  }
  if (!Array.isArray(envelope.permitted_actions) || envelope.permitted_actions.length < 1) {
    errors.push("permitted_actions_missing");
  } else {
    for (const action of envelope.permitted_actions) {
      if (!isRecord(action) || !nonempty(action.operation) || !nonempty(action.target) ||
          !MODES.has(action.mode)) errors.push("permitted_action_invalid");
      if (action?.request_digest !== undefined && !SHA256.test(action.request_digest)) {
        errors.push("action_digest_invalid");
      }
    }
  }
  if (typeof envelope.spend_limit_usd !== "number" ||
      !Number.isFinite(envelope.spend_limit_usd) || envelope.spend_limit_usd < 0) {
    errors.push("spend_limit_invalid");
  }
  if (typeof envelope.payment_authorized !== "boolean") errors.push("payment_authorization_invalid");
  if (!isRecord(envelope.human_approval) ||
      typeof envelope.human_approval.required !== "boolean" ||
      !Array.isArray(envelope.human_approval.approval_scope)) {
    errors.push("human_approval_invalid");
  }
  if (!Array.isArray(envelope.evidence_requirements) || envelope.evidence_requirements.length < 1) {
    errors.push("evidence_requirements_missing");
  }
  if (!isRecord(envelope.output_contract) ||
      !nonempty(envelope.output_contract.format) ||
      !Array.isArray(envelope.output_contract.required_fields)) {
    errors.push("output_contract_invalid");
  }
  if (envelope.delegation !== undefined) {
    if (!isRecord(envelope.delegation) || !Array.isArray(envelope.delegation.chain)) {
      errors.push("delegation_invalid");
    }
  }
  if (envelope.replay_guard !== undefined) {
    const guard = envelope.replay_guard;
    if (!isRecord(guard) || !ID.test(guard.jti ?? "") ||
        typeof guard.single_use !== "boolean") errors.push("replay_guard_invalid");
    if (guard?.request_digest !== undefined && !SHA256.test(guard.request_digest)) {
      errors.push("replay_digest_invalid");
    }
  }
  return [...new Set(errors)];
}

function decision(value, reasonCodes, extra = {}) {
  return Object.freeze({
    decision: value,
    allowed: value === DECISIONS.ALLOW,
    reason_codes: Object.freeze([...reasonCodes]),
    ...extra,
  });
}

/**
 * Evaluate the exact requested action. Callbacks must consult authoritative
 * identity/delegation/revocation/approval sources. A missing or indeterminate
 * result is HOLD, never ALLOW.
 */
export async function evaluateTaskPolicy(envelope, request, services = {}) {
  const now = services.now ?? Date.now();
  const errors = validateTaskEnvelope(envelope, { now });
  if (errors.length) return decision(DECISIONS.DENY, errors);

  if (!isRecord(request) || !nonempty(request.operation) ||
      !nonempty(request.target) || !MODES.has(request.mode)) {
    return decision(DECISIONS.DENY, ["requested_action_invalid"]);
  }
  const permitted = envelope.permitted_actions.some((a) =>
    a.operation === request.operation && a.target === request.target &&
    a.mode === request.mode &&
    (a.request_digest === undefined || a.request_digest === request.request_digest)
  );
  if (!permitted) return decision(DECISIONS.DENY, ["action_not_in_envelope"]);

  if (typeof request.spend_usd !== "number" || !Number.isFinite(request.spend_usd) ||
      request.spend_usd < 0 || request.spend_usd > envelope.spend_limit_usd) {
    return decision(DECISIONS.DENY, ["spend_limit_exceeded"]);
  }
  if (request.spend_usd > 0 && envelope.payment_authorized !== true) {
    return decision(DECISIONS.DENY, ["payment_not_authorized"]);
  }

  const required = [
    "verifyPrincipal", "verifyExecutingAgent", "verifyDelegation",
    "checkRevocation", "checkApproval",
  ];
  const missing = required.filter((key) => typeof services[key] !== "function");
  if (missing.length) return decision(DECISIONS.HOLD, ["authority_service_unavailable", ...missing]);

  try {
    const [principal, agent, delegation, revocation] = await Promise.all([
      services.verifyPrincipal(envelope.requesting_principal),
      services.verifyExecutingAgent(envelope.executing_agent),
      services.verifyDelegation(envelope.delegation ?? { chain: [] }, envelope),
      services.checkRevocation(envelope),
    ]);
    if (principal !== true) return decision(principal === false ? DECISIONS.DENY : DECISIONS.HOLD, ["principal_not_verified"]);
    if (agent !== true) return decision(agent === false ? DECISIONS.DENY : DECISIONS.HOLD, ["agent_not_verified"]);
    if (delegation !== true) return decision(delegation === false ? DECISIONS.DENY : DECISIONS.HOLD, ["delegation_not_verified"]);
    if (revocation !== false) return decision(revocation === true ? DECISIONS.DENY : DECISIONS.HOLD, ["revocation_clearance_missing"]);

    const highConsequence = HIGH_CONSEQUENCE.has(request.consequence);
    const needsApproval = envelope.human_approval.required ||
      highConsequence || ["write", "execute"].includes(request.mode);
    if (needsApproval) {
      const approval = await services.checkApproval(envelope, request);
      if (approval !== true) return decision(approval === false ? DECISIONS.DENY : DECISIONS.HOLD, ["human_approval_missing"]);
    }
    return decision(DECISIONS.ALLOW, [], {
      task_id: envelope.task_id,
      action: Object.freeze({
        operation: request.operation, target: request.target, mode: request.mode,
      }),
      policy_version: services.policyVersion ?? "unversioned",
      evaluated_at: new Date(now).toISOString(),
    });
  } catch {
    return decision(DECISIONS.HOLD, ["authority_service_error"]);
  }
}

/**
 * Execution broker. It resolves handlers from a trusted registry and requires
 * atomic replay consumption + audit persistence from the host. The same
 * policy check is performed immediately before dispatch.
 */
export class ExecutionBroker {
  constructor({ handlers, services } = {}) {
    if (!(handlers instanceof Map) || handlers.size === 0) {
      throw new TypeError("trusted_handler_registry_required");
    }
    this.handlers = handlers;
    this.services = services ?? {};
  }

  async dispatch(envelope, request, input) {
    const correlationId = envelope?.task_id ?? "unbound";
    const evaluated = await evaluateTaskPolicy(envelope, request, this.services);
    if (!evaluated.allowed) {
      await this.#audit("execution_denied", { correlationId, decision: evaluated });
      return { status: evaluated.decision, receipt: null, decision: evaluated };
    }

    const handler = this.handlers.get(request.operation);
    if (typeof handler !== "function") {
      const denied = decision(DECISIONS.DENY, ["handler_not_registered"]);
      await this.#audit("execution_denied", { correlationId, decision: denied });
      return { status: denied.decision, receipt: null, decision: denied };
    }
    if (typeof this.services.consumeReplay !== "function" ||
        typeof this.services.appendAudit !== "function") {
      const held = decision(DECISIONS.HOLD, ["durable_replay_or_audit_unavailable"]);
      return { status: held.decision, receipt: null, decision: held };
    }

    // Host implementation MUST be an atomic, durable single-use consume.
    const replayKey = envelope.replay_guard?.jti ?? envelope.task_id;
    let consumed;
    try {
      consumed = await this.services.consumeReplay(replayKey, envelope, request);
    } catch {
      consumed = null;
    }
    if (consumed !== true) {
      const blocked = decision(consumed === false ? DECISIONS.DENY : DECISIONS.HOLD,
        [consumed === false ? "replay_detected" : "replay_store_unavailable"]);
      await this.#audit("execution_denied", { correlationId, decision: blocked });
      return { status: blocked.decision, receipt: null, decision: blocked };
    }

    // Persist the intent before the handler can run. If this append cannot
    // be confirmed, the broker must not cross the execution boundary.
    const intentRecorded = await this.#audit("execution_intent_committed", {
      correlationId, task_id: envelope.task_id, request, decision: evaluated,
    });
    if (!intentRecorded) {
      const held = decision(DECISIONS.HOLD, ["intent_receipt_not_committed"]);
      return { status: held.decision, receipt: null, decision: held };
    }

    // Re-check identity, delegation, revocation, expiry and approvals after
    // replay consumption and immediately before crossing the handler boundary.
    const finalDecision = await evaluateTaskPolicy(envelope, request, this.services);
    if (!finalDecision.allowed) {
      await this.#audit("execution_denied_at_boundary", {
        correlationId, decision: finalDecision,
      });
      return { status: finalDecision.decision, receipt: null, decision: finalDecision };
    }

    const startedAt = new Date(this.services.now ?? Date.now()).toISOString();
    try {
      const result = await handler(input, Object.freeze({ envelope, request, decision: finalDecision }));
      const receipt = Object.freeze({
        schema_version: "1.0.0",
        task_id: envelope.task_id,
        correlation_id: correlationId,
        operation: request.operation,
        target: request.target,
        mode: request.mode,
        decision: "EXECUTED",
        started_at: startedAt,
        completed_at: new Date(this.services.now ?? Date.now()).toISOString(),
        result_digest: typeof this.services.digestResult === "function"
          ? await this.services.digestResult(result) : null,
        appraisal: "NOT_APPRAISED",
      });
      const recorded = await this.#audit("execution_completed", { correlationId, receipt });
      return {
        status: recorded ? "EXECUTED" : "EXECUTED_AUDIT_INCOMPLETE",
        result, receipt, decision: evaluated,
      };
    } catch {
      const receipt = Object.freeze({
        schema_version: "1.0.0", task_id: envelope.task_id,
        correlation_id: correlationId, operation: request.operation,
        target: request.target, mode: request.mode, decision: "FAILED",
        started_at: startedAt, completed_at: new Date(this.services.now ?? Date.now()).toISOString(),
        result_digest: null, appraisal: "NOT_APPRAISED",
      });
      await this.#audit("execution_failed", { correlationId, receipt });
      return { status: "FAILED", receipt, decision: evaluated };
    }
  }

  async #audit(event, payload) {
    if (typeof this.services.appendAudit !== "function") return false;
    try { return await this.services.appendAudit(event, payload) === true; }
    catch { return false; }
  }
}

export { DECISIONS as TASK_DECISIONS, sameIdentity };
