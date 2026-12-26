/**
 * EXPERIMENTAL: GET /.well-known/pq-keys.json
 *
 * Public post-quantum keys for the additive pq_signatures on x402 receipts.
 * Public keys are derived at request time from RECEIPT_PQ_SIGNING_KEY; with
 * the secret unset the document is served with an empty keys list, so the
 * route never implies a key that does not exist. The Ed25519 JWKS at
 * /.well-known/jwks.json stays the authoritative receipt key set.
 */
import {
  pqKeysDocument,
  fromHex,
  PQ_KEYS_PATH,
  PQ_SECRET_LEN,
  type PqEnv,
} from "./pq-temper";
import { loadPqTemper, pqConfigured, type PqModuleLoader } from "./pq-runtime";

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD",
  "Cache-Control": "public, max-age=300",
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
};

export function isPqKeysPath(pathname: string): boolean {
  return pathname === PQ_KEYS_PATH;
}

export async function tryHandlePqKeys(
  request: Request,
  env: PqEnv | undefined,
  loader?: PqModuleLoader
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!isPqKeysPath(url.pathname)) return null;
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "method not allowed" }), {
      status: 405,
      headers: { ...HEADERS, Allow: "GET, HEAD" },
    });
  }
  let doc = pqKeysDocument(null, null);
  if (pqConfigured(env)) {
    try {
      const secret = fromHex(env?.RECEIPT_PQ_SIGNING_KEY || "");
      if (secret && secret.length === PQ_SECRET_LEN) {
        const t = await loadPqTemper(loader);
        doc = pqKeysDocument(t, t.publicKeys(secret));
      }
    } catch {
      doc = pqKeysDocument(null, null);
    }
  }
  return new Response(method === "HEAD" ? null : JSON.stringify(doc, null, 2), {
    status: 200,
    headers: HEADERS,
  });
}
