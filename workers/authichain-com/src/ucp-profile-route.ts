/**
 * Public UCP agent profile at GET/HEAD /.well-known/ucp.
 *
 * Serves the draft UCP 2026-08-25 profile with root-level `keys[]` (sibling of
 * `ucp`, not deprecated `signing_keys[]`). Only public JWK fields are ever
 * emitted; private fields are stripped defensively even if introduced upstream.
 *
 * Runtime outbound signing loads the ES256 private JWK from the
 * UCP_SIGNING_KEY_JWK environment variable (never committed to git).
 */
import draftUcpAgentProfile from "./draft-ucp-agent-profile.json";

export const UCP_PROFILE_PATH = "/.well-known/ucp";
export const UCP_SIGNING_KEY_ENV = "UCP_SIGNING_KEY_JWK";

export interface UcpSigningEnv {
  UCP_SIGNING_KEY_JWK?: string;
}

type PublicJwk = {
  kid: string;
  kty: string;
  crv?: string;
  x?: string;
  y?: string;
  use?: string;
  alg?: string;
  [key: string]: unknown;
};

const PRIVATE_JWK_FIELDS = new Set(["d", "p", "q", "dp", "dq", "qi", "oth"]);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD",
  "X-Content-Type-Options": "nosniff",
  Allow: "GET, HEAD",
};

function stripPrivateJwkFields(jwk: PublicJwk): PublicJwk {
  const clean: PublicJwk = { kid: jwk.kid, kty: jwk.kty };
  for (const [key, value] of Object.entries(jwk)) {
    if (!PRIVATE_JWK_FIELDS.has(key)) {
      clean[key] = value;
    }
  }
  return clean;
}

export const UCP_AGENT_PROFILE = {
  ucp: draftUcpAgentProfile.ucp,
  keys: draftUcpAgentProfile.keys.map(key =>
    stripPrivateJwkFields(key as PublicJwk)
  ),
};

const es256PublicKey = UCP_AGENT_PROFILE.keys.find(
  key => key.kty === "EC" && key.crv === "P-256" && key.alg === "ES256"
);
if (!es256PublicKey?.kid) {
  throw new Error(
    "draft-ucp-agent-profile.json must include an ES256 P-256 public key in keys[]"
  );
}

export const UCP_ES256_PUBLIC_KID = es256PublicKey.kid;

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.replace(/\/+$/, "");
  }
  return pathname;
}

export function tryHandleUcpProfile(
  request: Request,
  revokedKeyIds: readonly string[] = []
): Response | null {
  const path = normalizePath(new URL(request.url).pathname);
  if (path !== UCP_PROFILE_PATH) return null;

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...CORS,
      },
    });
  }

  const keys = revokedKeyIds.length
    ? UCP_AGENT_PROFILE.keys.filter(key => !revokedKeyIds.includes(key.kid))
    : UCP_AGENT_PROFILE.keys;

  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "public, max-age=300, stale-while-revalidate=86400",
    ...CORS,
  };

  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }

  return new Response(
    JSON.stringify({
      ucp: UCP_AGENT_PROFILE.ucp,
      keys,
    }),
    { status: 200, headers }
  );
}

export async function importUcpSigningKey(
  env: UcpSigningEnv,
  expectedKid?: string
): Promise<{ key: CryptoKey; kid: string }> {
  const raw = env.UCP_SIGNING_KEY_JWK?.trim();
  if (!raw) {
    throw new Error(`${UCP_SIGNING_KEY_ENV} is required for UCP signing`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${UCP_SIGNING_KEY_ENV} must be valid JSON`);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${UCP_SIGNING_KEY_ENV} must be a JSON JWK object`);
  }

  const jwk = parsed as Record<string, unknown>;
  const { kty, crv, x, y, d, kid, alg, use } = jwk;

  if (kty !== "EC" || crv !== "P-256") {
    throw new Error(`${UCP_SIGNING_KEY_ENV} must be an EC P-256 JWK`);
  }
  if (
    typeof x !== "string" ||
    !x ||
    typeof y !== "string" ||
    !y ||
    typeof d !== "string" ||
    !d ||
    typeof kid !== "string" ||
    !kid
  ) {
    throw new Error(
      `${UCP_SIGNING_KEY_ENV} must include non-empty kid, x, y, and d fields`
    );
  }
  if (alg !== undefined && alg !== "ES256") {
    throw new Error(`${UCP_SIGNING_KEY_ENV} alg must be ES256 when provided`);
  }
  if (use !== undefined && use !== "sig") {
    throw new Error(`${UCP_SIGNING_KEY_ENV} use must be sig when provided`);
  }
  if (expectedKid !== undefined && kid !== expectedKid) {
    throw new Error(
      `${UCP_SIGNING_KEY_ENV} kid (${kid}) does not match expected kid (${expectedKid})`
    );
  }

  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x, y, d },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );

  return { key, kid };
}

export {
  UCP_AGENT_HEADER_VALUE,
  UCP_AGENT_PROFILE_URL,
  UCP_DEFAULT_SIGNATURE_LABEL,
  UCP_SIGNATURE_ALG,
  normalizeEs256SignatureToRaw64,
  signUcpMcpRequest,
  verifyUcpMcpRequest,
  type SignUcpMcpRequestOptions,
  type SignedUcpMcpRequest,
  type UcpPublicJwk,
  type VerifyUcpMcpRequestOptions,
  type VerifyUcpMcpRequestResult,
} from "./ucp-request-signing";
