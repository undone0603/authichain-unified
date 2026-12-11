// Defense in depth, not caller authentication.
const TRUSTED = new Set(["https://authichain.com", "https://authichain.govchain.us"]);

export async function withMcpOrigin(
  request: Request,
  dispatch: () => Promise<Response | null>
): Promise<Response | null> {
  const origin = request.headers.get("Origin");
  if (origin !== null && !TRUSTED.has(origin)) {
    return new Response(JSON.stringify({ error: "invalid_origin" }), {
      status: 403,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "private, no-store",
        Vary: "Origin",
      },
    });
  }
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
