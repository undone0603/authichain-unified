/**
 * AgentValCon origin payout-binding claim for authichain.com (challenge #56107).
 *
 * Serves the static origin-payout JSON document at
 * https://authichain.com/.well-known/agentvalcon-origin.json with CORS enabled
 * and no redirect on the apex domain.
 */
export const AGENTVALCON_ORIGIN_PATH = "/.well-known/agentvalcon-origin.json";
export const AGENTVALCON_ORIGIN_HOST = "authichain.com";

export const AGENTVALCON_ORIGIN_CLAIM = {
  profile: "agentvalcon-origin-payout-v1",
  challenge_id: "oac_427ba7c0d4b99ee06e6af4b5",
  origin_key: "dom:authichain.com",
  nonce: "4Zo8vfqjZLhdS8XCZRZjiCy6d8Axlas9H15Nn7GgwQs",
  canonical_endpoint_url: "https://authichain.com/mcp",
  payout_rail: "base_usdc",
  payout_address: "0xc0d26735fd9e868eacc60400ef3171fa4161177f",
  binding_digest:
    "582f6640caba1a47844bcda635f53757c05b75b89549f05a4735b0ab02a08586",
} as const;

const AGENTVALCON_ORIGIN_BODY =
  JSON.stringify(AGENTVALCON_ORIGIN_CLAIM, null, 2) + "\n";

const ORIGIN_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  Allow: "GET, HEAD, OPTIONS",
  "Cache-Control": "public, max-age=300",
  "X-Content-Type-Options": "nosniff",
};

/**
 * Handles GET, HEAD, and OPTIONS requests for authichain.com's
 * /.well-known/agentvalcon-origin.json claim document.
 */
export function tryHandleAgentValConOrigin(request: Request): Response | null {
  const url = new URL(request.url);
  if (
    url.hostname !== AGENTVALCON_ORIGIN_HOST ||
    url.pathname !== AGENTVALCON_ORIGIN_PATH
  ) {
    return null;
  }

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: ORIGIN_HEADERS });
  }
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers: ORIGIN_HEADERS });
  }
  if (request.method === "GET") {
    return new Response(AGENTVALCON_ORIGIN_BODY, {
      status: 200,
      headers: ORIGIN_HEADERS,
    });
  }

  return new Response(JSON.stringify({ error: "method_not_allowed" }), {
    status: 405,
    headers: ORIGIN_HEADERS,
  });
}
