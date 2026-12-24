/**
 * Read-only resolver for externally provisioned AuthiChain issuer trust anchors.
 * This KV binding contains public verification material only; it is deliberately
 * separate from AGENTZ_MCP_TOKEN and AGENTZ_DISPATCH_TOKEN Worker secrets.
 */
const keyName = (issuer, keyId) =>
  "authichain:issuer:" + encodeURIComponent(issuer) + ":key:" + encodeURIComponent(keyId);

const PRIVATE_JWK_FIELDS = ["d", "p", "q", "dp", "dq", "qi", "oth"];

export async function resolveTrustedIssuerKey(env, { issuer, keyId, now = Date.now() } = {}) {
  if (!env?.AUTHICHAIN_TRUST_STORE || typeof env.AUTHICHAIN_TRUST_STORE.get !== "function") {
    return { trusted: false, reason: "trust_store_not_configured" };
  }
  if (typeof issuer !== "string" || !/^https:\/\//.test(issuer) ||
      typeof keyId !== "string" || !keyId || keyId.length > 256) {
    return { trusted: false, reason: "invalid_issuer_or_key_id" };
  }
  let raw;
  try {
    raw = await env.AUTHICHAIN_TRUST_STORE.get(keyName(issuer, keyId));
  } catch {
    return { trusted: false, reason: "trust_store_unavailable" };
  }
  if (!raw) return { trusted: false, reason: "unknown_issuer_key" };
  let record;
  try { record = JSON.parse(raw); } catch {
    return { trusted: false, reason: "invalid_trust_record" };
  }
  if (record?.version !== 1 || record.issuer !== issuer || record.key_id !== keyId ||
      typeof record.algorithm !== "string" || !record.algorithm ||
      !record.public_key_jwk || typeof record.public_key_jwk !== "object" ||
      Array.isArray(record.public_key_jwk)) {
    return { trusted: false, reason: "invalid_trust_record" };
  }
  const jwk = record.public_key_jwk;
  if (PRIVATE_JWK_FIELDS.some(field => Object.hasOwn(jwk, field)) ||
      (jwk.key_ops && (!Array.isArray(jwk.key_ops) || jwk.key_ops.some(op => op !== "verify"))) ||
      (jwk.use && jwk.use !== "sig") ||
      (jwk.kid && jwk.kid !== keyId) ||
      (jwk.alg && jwk.alg !== record.algorithm)) {
    return { trusted: false, reason: "non_public_or_mismatched_key" };
  }
  if (record.status !== "active") {
    return { trusted: false, reason: record.status === "revoked" ? "key_revoked" : "key_not_active" };
  }
  const instant = new Date(now).toISOString();
  if (record.not_before && instant < record.not_before) return { trusted: false, reason: "key_not_yet_valid" };
  if (record.expires_at && instant >= record.expires_at) return { trusted: false, reason: "key_expired" };
  return {
    trusted: false,
    reason: "trust_anchor_provenance_not_cryptographically_authenticated",
    issuer: record.issuer,
    key_id: record.key_id,
    algorithm: record.algorithm,
    public_key_jwk: jwk,
    provenance: record.provenance ?? null,
    record_version: record.version,
  };
}

export const trustAnchorKeyName = keyName;
