/**
 * Public JWKS and issuer.json on the landing worker.
 *
 * WSL cannot complete the 8.8 MiB authichain-edge-router versions POST
 * (41299746700 HTTP/2 0-byte timeout, 41297825503 part gzip eval'd as JS,
 * 41298894966 HTTP gzip NextPart EOF). These three paths have more-specific
 * Cloudflare routes on edge-router today; after those routes are deleted,
 * authichain.com/* lands here. Intercept before APP_PREFIXES so /protocol
 * is not proxied to the stale one-key edge-router. Public keys only. The
 * private signing key stays on edge-router. Omit the Oct 9 compromised
 * key (lue84wJN) from JWKS.
 */
import { PRODUCTION_ISSUER_KID, RETIRED_OCT31_ISSUER_KID } from "./mcp-routes";
import { buildMlDsa87Jwk, type MlDsa87Env } from "./pq/mldsa87";

const CURRENT_X = "MCKE_tTFsmcYVr2PTJgo8X2F3gJTXXrwZev_1UtE5Nk";
const RETIRED_OCT31_X = "T36jnq2kRJRxGBhtyGG3PSboG_Vb6f-l8TixLr95vG0";

/**
 * CD-23 receipt-signing key (public half only). The private half lives in the
 * RECEIPT_SIGNING_KEY secret on authichain-com, never in the repo. RFC 7638
 * thumbprint of x, minted fresh for the $0.01 receipt endpoint (Zac go
 * t1148s3908, Dec 13 2026). Must equal RECEIPT_SIGNING_KID in wrangler.toml.
 */
export const RECEIPT_PUBLIC_KID = "1nFo24ne7oUuuK50fGyd2avdwtTFu8VosLpZ7-2aoDI";
export const RECEIPT_PUBLIC_X = "sPAYuvnPZ94k7XZfvXG4IOG8NvH8DC9Gxz37CG8X7vg";

const JWKS_PATHS = new Set(["/.well-known/jwks.json", "/protocol/jwks.json"]);
const WELL_KNOWN_JWKS_PATH = "/.well-known/jwks.json";
const ISSUER_PATH = "/protocol/issuer.json";
const WELL_KNOWN_JWKS_HEADERS = {
  "Cache-Control": "public, max-age=300, stale-while-revalidate=300",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET",
  "X-Content-Type-Options": "nosniff",
  Allow: "GET, HEAD",
};

function okp(kid: string, x: string) {
  return {
    kty: "OKP",
    crv: "Ed25519",
    x,
    kid,
    use: "sig",
    alg: "EdDSA",
  };
}

export const PROTOCOL_JWKS_KEYS = [
  okp(PRODUCTION_ISSUER_KID, CURRENT_X),
  okp(RETIRED_OCT31_ISSUER_KID, RETIRED_OCT31_X),
  okp(RECEIPT_PUBLIC_KID, RECEIPT_PUBLIC_X),
];

export const PROTOCOL_ISSUER = {
  contract: "AuthiChain Attestation Contract v0.1",
  alg: "EdDSA",
  crv: "Ed25519",
  kid: PRODUCTION_ISSUER_KID,
  issuer: "https://authichain.com",
  jwks: "https://authichain.com/protocol/jwks.json",
  ready: true,
  // Signing stays on authichain-edge-router (private key is not copied here).
  signing: true,
};

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.replace(/\/+$/, "");
  }
  return pathname;
}

function jsonResponse(
  body: unknown,
  headers: Record<string, string>,
  method: string
): Response {
  const h = {
    "Content-Type": "application/json; charset=utf-8",
    ...CORS,
    ...headers,
  };
  if (method === "HEAD") return new Response(null, { status: 200, headers: h });
  return new Response(JSON.stringify(body), { status: 200, headers: h });
}

export function tryHandleProtocolJwks(
  request: Request,
  env?: MlDsa87Env,
  revokedKeyIds: readonly string[] = []
): Response | null {
  const url = new URL(request.url);
  const path = normalizePath(url.pathname);
  const isCanonicalWellKnownJwks =
    url.hostname === "authichain.com" && path === WELL_KNOWN_JWKS_PATH;
  const isJwks = JWKS_PATHS.has(path);
  const isIssuer = path === ISSUER_PATH;
  if (!isJwks && !isIssuer) return null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...CORS,
      },
    });
  }
  if (isIssuer) {
    return jsonResponse(
      PROTOCOL_ISSUER,
      { "Cache-Control": "private, no-store" },
      request.method
    );
  }
  const cache =
    path === "/protocol/jwks.json"
      ? "private, no-store"
      : "public, max-age=300, stale-while-revalidate=86400";
  const activeEdKeys = revokedKeyIds.length
    ? PROTOCOL_JWKS_KEYS.filter(k => !revokedKeyIds.includes(k.kid))
    : PROTOCOL_JWKS_KEYS;
  const mlDsa87Jwk = buildMlDsa87Jwk(env, revokedKeyIds);
  const keys = mlDsa87Jwk ? [...activeEdKeys, mlDsa87Jwk] : activeEdKeys;
  return jsonResponse(
    { keys },
    isCanonicalWellKnownJwks
      ? WELL_KNOWN_JWKS_HEADERS
      : { "Cache-Control": cache },
    request.method
  );
}
