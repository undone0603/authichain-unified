import {
  evaluateAuthorityClaim,
  parseAuthorityReviewerTrustStore,
} from "../../../protocol/authority/authority-claim";

export interface AuthorityRouteEnv {
  /** Public reviewer keys and role assignments, provisioned only by an operator. */
  AUTHORITY_REVIEWER_KEYS_JSON?: string;
}

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "CDN-Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

/**
 * Public, read-only authority-claim evaluator.
 *
 * It accepts a bounded claim, never persists it, never fetches a submitted URL,
 * never changes issuer trust, and never creates an activation decision.
 * Reviewer keys are loaded only from the Worker environment, never the request.
 */
export async function tryHandleAuthorityRoute(
  request: Request,
  env: AuthorityRouteEnv,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");

  if (path === "/api/authority/health") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ error: "method_not_allowed" }, 405);
    }
    const trust = parseAuthorityReviewerTrustStore(env.AUTHORITY_REVIEWER_KEYS_JSON);
    const body = {
      service: "authichain-authority-claim-evaluator",
      policyId: "AC-AUTHORITY-001",
      version: "1.0.0",
      status: "evaluation_only",
      reviewerTrustStoreConfigured: trust.length > 0,
      persistence: "none",
      outboundFetches: false,
      writesOrActivation: false,
      missingTrustStoreDisposition: "HOLD",
    };
    return request.method === "HEAD"
      ? new Response(null, { headers: JSON_HEADERS })
      : json(body);
  }

  if (path !== "/api/authority/evaluate") return null;
  if (request.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }
  if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
    return json({ error: "application_json_required" }, 415);
  }
  const declaredLength = Number(request.headers.get("content-length") || "0");
  if (declaredLength > 32768) return json({ error: "request_too_large" }, 413);

  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return json({ error: "request_body_unreadable" }, 400);
  }
  if (new TextEncoder().encode(raw).byteLength > 32768) {
    return json({ error: "request_too_large" }, 413);
  }

  let claim: unknown;
  try {
    claim = JSON.parse(raw);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (!claim || typeof claim !== "object" || Array.isArray(claim)) {
    return json({ error: "authority_claim_object_required" }, 400);
  }

  const trust = parseAuthorityReviewerTrustStore(env.AUTHORITY_REVIEWER_KEYS_JSON);
  const evaluation = await evaluateAuthorityClaim(claim, trust);
  return json({
    evaluator: "AuthiChain",
    policyId: evaluation.policyId,
    claimId: evaluation.claimId,
    status: evaluation.status,
    evaluatedAt: evaluation.evaluatedAt,
    evidenceDigest: evaluation.evidenceDigest ?? null,
    reasonCodes: evaluation.reasonCodes,
    verifiedReviewers: evaluation.verifiedReviewers,
    effects: {
      persisted: false,
      externalFetches: false,
      authorityGranted: false,
      activationCreated: false,
    },
  });
}
