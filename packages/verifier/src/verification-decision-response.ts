import type { VerificationDecision } from "./verification-decision";

export type VerificationDecisionResponse = {
  decision: VerificationDecision;
  valid: boolean;
  reasons: string[];
  status: "active" | "revoked" | "expired" | "superseded" | "unknown";
  cryptographic_status: "valid" | "invalid" | "unknown";
  issuer_status: string;
  overall_valid: boolean;
  resolution_status: "resolved" | "not_found" | "ambiguous" | "unknown";
  issuer_authorization: "authorized" | "not_authorized" | "unknown";
  status_revocation: "active" | "revoked" | "expired" | "superseded" | "unknown";
  policy_status: "allow" | "deny" | "warning" | "unknown";
  provenance_status: "sufficient" | "insufficient" | "unknown";
  physical_continuity_status: "supported" | "unsupported" | "unknown";
};

/**
 * Stable machine-facing projection for every AuthiChain consumer surface.
 * DPP, QRON, vertical applications, and AgentZ should consume this shape
 * instead of inventing their own authenticity vocabulary.
 */
export function projectVerificationDecision(
  value: VerificationDecisionResponse,
): VerificationDecisionResponse {
  return {
    decision: value.decision,
    valid: value.valid,
    reasons: [...value.reasons],
    status: value.status,
    cryptographic_status: value.cryptographic_status,
    issuer_status: value.issuer_status,
    overall_valid: value.overall_valid,
    resolution_status: value.resolution_status,
    issuer_authorization: value.issuer_authorization,
    status_revocation: value.status_revocation,
    policy_status: value.policy_status,
    provenance_status: value.provenance_status,
    physical_continuity_status: value.physical_continuity_status,
  };
}

export function isVerificationDecisionResponse(value: unknown): value is VerificationDecisionResponse {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  const decisions = new Set([
    "verified",
    "warning",
    "blocked",
    "revoked",
    "expired",
    "not_found",
    "risk",
    "indeterminate",
  ]);
  const statuses = new Set(["active", "revoked", "expired", "superseded", "unknown"]);
  return (
    typeof candidate.decision === "string" && decisions.has(candidate.decision) &&
    typeof candidate.valid === "boolean" &&
    Array.isArray(candidate.reasons) && candidate.reasons.every(reason => typeof reason === "string") &&
    typeof candidate.status === "string" && statuses.has(candidate.status) &&
    (candidate.cryptographic_status === "valid" || candidate.cryptographic_status === "invalid" || candidate.cryptographic_status === "unknown") &&
    typeof candidate.issuer_status === "string" &&
    typeof candidate.overall_valid === "boolean" &&
    ["resolved", "not_found", "ambiguous", "unknown"].includes(String(candidate.resolution_status)) &&
    ["authorized", "not_authorized", "unknown"].includes(String(candidate.issuer_authorization)) &&
    ["active", "revoked", "expired", "superseded", "unknown"].includes(String(candidate.status_revocation)) &&
    ["allow", "deny", "warning", "unknown"].includes(String(candidate.policy_status)) &&
    ["sufficient", "insufficient", "unknown"].includes(String(candidate.provenance_status)) &&
    ["supported", "unsupported", "unknown"].includes(String(candidate.physical_continuity_status))
  );
}
