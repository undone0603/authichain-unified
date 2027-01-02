/**
 * cogDepot liveness-v1 echo and the finder document for that echo.
 * GET /.well-known/cogdepot-liveness.json and GET on the probe path return
 * the finder. POST /api/a2a/_cogdepot/liveness echoes the nonce.
 * The probe token authorizes nothing and is not read.
 * Keep the finder fields aligned with
 * workers/authichain-com/src/cogdepot-liveness-finder.ts.
 */

const FINDER_PATH = "/.well-known/cogdepot-liveness.json";
const LIVENESS_PATH = "/api/a2a/_cogdepot/liveness";
const LIVENESS_MAX_BYTES = 4096;
const LIVENESS_NONCE = /^[0-9a-fA-F]{32}$/;
const ORIGIN = "https://authichain.com";

const FINDER = {
  "@context": "https://agenticresourcediscovery.org/context/v1",
  identifier: "urn:air:authichain.com:liveness:cogdepot",
  displayName: "AuthiChain cogDepot liveness",
  type: "application/json",
  url: ORIGIN + FINDER_PATH,
  version: "1",
  description:
    'Finder for the cogDepot liveness-v1 echo on the AuthiChain deal route. POST {"nonce":"<32 hex>"} to the probe URL and the same nonce is returned. A probe token authorizes nothing and is not read.',
  tags: ["liveness", "cogdepot", "a2a"],
  capabilities: ["cogdepot-liveness-v1"],
  representativeQueries: [
    "Find the AuthiChain cogDepot deal-route liveness check.",
    "Where does authichain.com echo a cogDepot liveness nonce?",
    "POST the liveness probe for the AuthiChain A2A deal route.",
  ],
  binding: "https://cogdepot.com/bindings/liveness-v1",
  probe: {
    method: "POST",
    url: ORIGIN + LIVENESS_PATH,
    nonce: "^[0-9a-fA-F]{32}$",
  },
};

const JSON_HEADERS = {
  "cache-control": "private, no-store",
  "cdn-cache-control": "no-store",
  "content-type": "application/json; charset=utf-8",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function finderResponse(method: string): Response {
  if (method === "HEAD") return new Response(null, { status: 200, headers: JSON_HEADERS });
  if (method === "GET") return json(200, FINDER);
  return json(405, { error: "method not allowed" });
}

async function readCapped(request: Request): Promise<string | null> {
  const claimed = request.headers.get("content-length");
  if (claimed && Number(claimed) > LIVENESS_MAX_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > LIVENESS_MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export default {
  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    if (path === FINDER_PATH) return finderResponse(request.method);
    if (path !== LIVENESS_PATH) return json(404, { error: "not_found" });
    if (request.method === "GET" || request.method === "HEAD") {
      return finderResponse(request.method);
    }
    if (request.method !== "POST") return json(405, { error: "method not allowed" });
    const raw = await readCapped(request);
    if (raw === null) return json(413, { error: "liveness_body_too_large" });
    let nonce = "";
    try {
      const parsed = JSON.parse(raw) as { nonce?: unknown };
      if (typeof parsed?.nonce === "string" && LIVENESS_NONCE.test(parsed.nonce)) {
        nonce = parsed.nonce;
      }
    } catch {
      nonce = "";
    }
    if (!nonce) return json(400, { error: "bad_request" });
    return json(200, { nonce });
  },
};
