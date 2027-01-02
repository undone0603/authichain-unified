import type {
  ObservationKind,
  VerificationCheckResult,
  VerificationProfile,
  VerificationObservation,
  VerificationReport,
  VerificationRunDescriptor,
} from "./types";

export interface VerificationRunInput extends VerificationRunDescriptor {
  observations: readonly VerificationObservation[];
}

function requireText(value: string, field: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${field}_required`);
  }
}

function requireTimestamp(value: string, field: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`${field}_invalid_timestamp`);
  return parsed;
}

function validateRun(
  input: VerificationRunInput,
  profile: VerificationProfile
): void {
  for (const [field, value] of Object.entries({
    runId: input.runId,
    targetId: input.target.id,
    targetUrl: input.target.url,
    runnerVersion: input.runnerVersion,
    sourceRevision: input.sourceRevision,
  }))
    requireText(value, field);

  if (
    input.profileId !== profile.id ||
    input.profileVersion !== profile.version
  ) {
    throw new Error("profile_identity_mismatch");
  }
  if (
    !["agentz", "public_mcp", "third_party_marketplace", "internal"].includes(
      input.surface
    )
  ) {
    throw new Error("verification_surface_invalid");
  }
  if (profile.checks.length === 0) throw new Error("profile_checks_required");

  let target: URL;
  try {
    target = new URL(input.target.url);
  } catch {
    throw new Error("target_url_invalid");
  }
  if (
    target.protocol !== "https:" ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    target.hostname === "localhost" ||
    target.hostname.endsWith(".localhost")
  )
    throw new Error("target_url_outside_m1_public_https_contract");

  const started = requireTimestamp(input.startedAt, "startedAt");
  const completed = requireTimestamp(input.completedAt, "completedAt");
  if (completed < started) throw new Error("run_time_order_invalid");

  const observationIds = new Set<string>();
  for (const observation of input.observations) {
    requireText(observation.id, "observation_id");
    requireText(observation.provenance.adapterId, "adapter_id");
    requireText(observation.provenance.adapterVersion, "adapter_version");
    const capturedAt = requireTimestamp(
      observation.capturedAt,
      "observation_capturedAt"
    );
    if (capturedAt < started || capturedAt > completed)
      throw new Error("observation_outside_run_window");
    if (observationIds.has(observation.id))
      throw new Error("duplicate_observation_id");
    observationIds.add(observation.id);
    if (
      observation.evidenceDigest &&
      !/^sha256:[a-f0-9]{64}$/i.test(observation.evidenceDigest)
    ) {
      throw new Error("observation_evidence_digest_invalid");
    }
    if (
      observation.availability === "observed" &&
      "statusCode" in observation &&
      (!Number.isInteger(observation.statusCode) ||
        observation.statusCode < 100 ||
        observation.statusCode > 599)
    ) {
      throw new Error("observation_http_status_invalid");
    }
    if (observation.availability !== "observed")
      requireText(observation.reasonCode, "observation_reason_code");
  }

  const checkIds = new Set<string>();
  for (const check of profile.checks) {
    requireText(check.id, "check_id");
    if (checkIds.has(check.id)) throw new Error("duplicate_check_id");
    checkIds.add(check.id);
    const required = new Set<ObservationKind>();
    for (const kind of check.requiredObservations) {
      if (required.has(kind))
        throw new Error("duplicate_required_observation_kind");
      required.add(kind);
    }
  }
}

function evaluateCheck(
  input: VerificationRunInput,
  check: VerificationProfile["checks"][number]
): VerificationCheckResult {
  const related = check.requiredObservations.map(kind => ({
    kind,
    matches: input.observations.filter(item => item.kind === kind),
  }));
  const ambiguous = related.filter(item => item.matches.length > 1);
  if (ambiguous.length)
    return {
      id: check.id,
      state: "failed",
      reasonCodes: ambiguous.map(item => `ambiguous_observations:${item.kind}`),
      observationIds: ambiguous.flatMap(item =>
        item.matches.map(match => match.id)
      ),
      facts: {},
    };

  const missing = related.filter(item => item.matches.length === 0);
  const matches = related.flatMap(item => item.matches);
  const errors = matches.filter(item => item.availability === "error");
  const notObserved = matches.filter(
    item => item.availability === "not_observed"
  );
  const unavailableReasons = [
    ...missing.map(item => `observation_missing:${item.kind}`),
    ...errors.map(item => `observation_error:${item.kind}`),
    ...notObserved.map(item => `observation_not_collected:${item.kind}`),
  ];
  if (errors.length)
    return {
      id: check.id,
      state: "error",
      reasonCodes: unavailableReasons,
      observationIds: [...errors, ...notObserved].map(item => item.id),
      facts: {},
    };
  if (missing.length || notObserved.length)
    return {
      id: check.id,
      state: "not_tested",
      reasonCodes: unavailableReasons,
      observationIds: notObserved.map(item => item.id),
      facts: {},
    };

  try {
    const result = check.evaluate({
      run: input,
      observations: input.observations,
    });
    return {
      id: check.id,
      state: result.state,
      reasonCodes: [...result.reasonCodes],
      observationIds: [...result.observationIds],
      facts: { ...result.facts },
    };
  } catch {
    return {
      id: check.id,
      state: "error",
      reasonCodes: ["check_evaluation_error"],
      observationIds: matches.map(item => item.id),
      facts: {},
    };
  }
}

export function evaluateVerificationRun(
  input: VerificationRunInput,
  profile: VerificationProfile
): VerificationReport {
  validateRun(input, profile);
  const checks = profile.checks.map(check => evaluateCheck(input, check));
  const passed = checks.filter(check => check.state === "passed").length;
  const failed = checks.filter(check => check.state === "failed").length;
  const notTested = checks.filter(check => check.state === "not_tested").length;
  const errors = checks.filter(check => check.state === "error").length;
  const state =
    failed > 0 ? "failed" : notTested + errors > 0 ? "incomplete" : "passed";
  const observations: VerificationReport["observations"] =
    input.observations.map(item => ({
      id: item.id,
      kind: item.kind,
      availability: item.availability,
      capturedAt: item.capturedAt,
      provenance: { ...item.provenance },
      ...(item.evidenceDigest ? { evidenceDigest: item.evidenceDigest } : {}),
      ...(item.availability !== "observed"
        ? { reasonCode: item.reasonCode }
        : {}),
    }));

  return {
    schemaVersion: "1.0",
    run: {
      runId: input.runId,
      surface: input.surface,
      target: { ...input.target },
      profileId: profile.id,
      profileVersion: profile.version,
      runnerVersion: input.runnerVersion,
      sourceRevision: input.sourceRevision,
      startedAt: input.startedAt,
      completedAt: input.completedAt,
    },
    checks,
    observations,
    summary: { state, passed, failed, notTested, errors },
    assuranceBoundary: {
      authorization: "not_assessed",
      execution: "observations_only",
      authenticity: "not_assessed",
      independentCustody: "not_established",
      customerAcceptance: "not_assessed",
    },
  };
}
