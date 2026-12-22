// Public stateless MCP endpoint: allow browser MCP clients from any origin
// without weakening auth, x402 payment, or replay-protection gates.
export const MCP_CORS_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID, X-PAYMENT, PAYMENT-SIGNATURE",
  "Access-Control-Expose-Headers":
    "Mcp-Session-Id, MCP-Protocol-Version, WWW-Authenticate, RateLimit, RateLimit-Policy",
};

export async function withMcpOrigin(
  _request: Request,
  dispatch: () => Promise<Response | null>
): Promise<Response | null> {
  const response = await dispatch();
  if (!response) return null;
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(MCP_CORS_HEADERS)) {
    headers.set(key, value);
  }
  const vary = headers.get("Vary");
  if (!vary) headers.set("Vary", "Origin");
  else if (
    !vary.split(",").some(v => ["origin", "*"].includes(v.trim().toLowerCase()))
  ) {
    headers.set("Vary", vary + ", Origin");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
