// Public MCP endpoint: CORS permits browser clients but is not authentication.
// No Access-Control-Allow-Credentials header is emitted; payment and tool
// authorization remain enforced by the MCP handlers themselves.

export async function withMcpOrigin(
  request: Request,
  dispatch: () => Promise<Response | null>
): Promise<Response | null> {
  const origin = request.headers.get("Origin");
  const response = await dispatch();
  if (!response) return null;
  const headers = new Headers(response.headers);
  headers.delete("Access-Control-Allow-Origin");
  if (origin !== null) headers.set("Access-Control-Allow-Origin", origin);
  const vary = headers.get("Vary");
  if (!vary) headers.set("Vary", "Origin");
  else if (!vary.split(",").some(v => ["origin", "*"].includes(v.trim().toLowerCase()))) {
    headers.set("Vary", vary + ", Origin");
  }
  return new Response(response.body, {
    status: response.status, statusText: response.statusText, headers,
  });
}
