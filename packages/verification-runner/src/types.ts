export type VerificationSurface =
  "agentz" | "public_mcp" | "third_party_marketplace" | "internal";

export type ObservationKind =
  | "http_response"
  | "mcp_initialize"
  | "mcp_discover"
  | "mcp_tools_list"
  | "x402_challenge"
  | "runtime_identity"
  | "runtime_challenge"
  | "marketplace_listing";

export type ObservationSourceType =
  | "fixture"
  | "http_transport"
  | "mcp_transport"
  | "agentz_runtime"
  | "marketplace_api";

export interface ObservationProvenance {
  adapterId: string;
  adapterVersion: string;
  sourceType: ObservationSourceType;
}

interface ObservationBase {
  id: string;
  capturedAt: string;
  provenance: ObservationProvenance;
  evidenceDigest?: `sha256:${string}`;
}

export type VerificationObservation =
  | (ObservationBase & {
      kind: "http_response";
      availability: "observed";
      statusCode: number;
      contentType?: string;
      headers?: Record<string, string>;
    })
  | (ObservationBase & {
      kind: "mcp_initialize" | "mcp_discover" | "mcp_tools_list";
      availability: "observed";
      requestId?: string | number | null;
      request?: unknown;
      response: unknown;
    })
  | (ObservationBase & {
      kind: "x402_challenge";
      availability: "observed";
      statusCode: number;
      headers?: Record<string, string>;
      body?: unknown;
    })
  | (ObservationBase & {
      kind: "runtime_identity" | "runtime_challenge" | "marketplace_listing";
      availability: "observed";
      data: Record<string, unknown>;
    })
  | (ObservationBase & {
      kind: ObservationKind;
      availability: "not_observed" | "error";
      reasonCode: string;
    });

export interface VerificationTarget {
  id: string;
  url: string;
  label?: string;
}

export interface VerificationRunDescriptor {
  runId: string;
  surface: VerificationSurface;
  target: VerificationTarget;
  profileId: string;
  profileVersion: string;
  runnerVersion: string;
  sourceRevision: string;
  startedAt: string;
  completedAt: string;
}

export type VerificationCheckState =
  "passed" | "failed" | "not_tested" | "error";

export interface VerificationCheckResult {
  id: string;
  state: VerificationCheckState;
  reasonCodes: string[];
  observationIds: string[];
  facts: Record<string, string | number | boolean | null>;
}

export interface VerificationCheckContext {
  run: VerificationRunDescriptor;
  observations: readonly VerificationObservation[];
}

export interface VerificationCheckOutcome {
  state: Exclude<VerificationCheckState, "not_tested">;
  reasonCodes: readonly string[];
  observationIds: readonly string[];
  facts: Readonly<Record<string, string | number | boolean | null>>;
}

export interface VerificationCheckDefinition {
  id: string;
  requiredObservations: readonly ObservationKind[];
  evaluate(context: VerificationCheckContext): VerificationCheckOutcome;
}

export interface VerificationProfile {
  id: string;
  version: string;
  checks: readonly VerificationCheckDefinition[];
}

export type VerificationSummaryState = "passed" | "failed" | "incomplete";

export interface VerificationReport {
  schemaVersion: "1.0";
  run: VerificationRunDescriptor;
  checks: VerificationCheckResult[];
  observations: Array<{
    id: string;
    kind: ObservationKind;
    availability: "observed" | "not_observed" | "error";
    capturedAt: string;
    provenance: ObservationProvenance;
    evidenceDigest?: `sha256:${string}`;
    reasonCode?: string;
  }>;
  summary: {
    state: VerificationSummaryState;
    passed: number;
    failed: number;
    notTested: number;
    errors: number;
  };
  assuranceBoundary: {
    authorization: "not_assessed";
    execution: "observations_only";
    authenticity: "not_assessed";
    independentCustody: "not_established";
    customerAcceptance: "not_assessed";
  };
}
