/**
 * Private sample-passport route: GET https://authichain.com/x/<token>.
 *
 * The page is a static HTML document stored in the SAMPLE_PASSPORT_KV
 * namespace under an unguessable key (base64url of >= 128 random bits). The
 * token is the only access control, so the link is a secret. The route:
 *
 * - answers only on the apex host (the caller checks the hostname);
 * - fails closed: a token that does not match the pattern, a missing binding,
 *   a KV miss, a KV error, or stored HTML without the noindex meta tag or the
 *   removal footer all return the Worker's standard 404, with no KV read for a
 *   malformed token;
 * - never logs the token or the stored HTML;
 * - serves noindex / no-store headers and a CSP that blocks every script and
 *   every outbound request.
 *
 * It adds no sitemap entry, robots.txt line, internal link, og/twitter tag or
 * analytics. Spec: the hosting note's "CF Deploy spec" (PM, 2026-12-13).
 */

/** Path prefix. Only /x/<token> matches; /x and /x/ fall through to the generic 404. */
export const SAMPLE_PASSPORT_PREFIX = "/x/";

/** base64url of 16 random bytes is 22 characters; shorter or longer than 64 is refused (no KV read). */
export const SAMPLE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;

/** Stored HTML must carry this exact tag, or the route fails closed. */
export const SAMPLE_ROBOTS_META =
  '<meta name="robots" content="noindex, nofollow, noarchive">';

/** Stored HTML must carry this exact removal sentence, or the route fails closed. */
export const SAMPLE_REMOVAL_FOOTER =
  "Want this removed? Reply 'remove' and we delete it within 2 business days.";

/** 30 days. The operator puts every key with --ttl so deletion is automatic. */
export const SAMPLE_PASSPORT_TTL_SECONDS = 2592000;

export const SAMPLE_PASSPORT_KV_BINDING = "SAMPLE_PASSPORT_KV";

export const SAMPLE_PASSPORT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Minimal KV surface the route needs (a Workers KVNamespace satisfies it). */
export interface SamplePassportKv {
  get(key: string): Promise<string | null>;
}

export interface SamplePassportEnv {
  SAMPLE_PASSPORT_KV?: SamplePassportKv;
}

/** True when the stored page carries both mandatory elements. Pure. */
export function samplePageIsServable(html: unknown): html is string {
  return (
    typeof html === "string" &&
    html.includes(SAMPLE_ROBOTS_META) &&
    html.includes(SAMPLE_REMOVAL_FOOTER)
  );
}

/** Headers on every 200 from this route. */
export function samplePassportHeaders(): Record<string, string> {
  return {
    "Content-Type": "text/html; charset=utf-8",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "Cache-Control": "private, no-store",
    "CDN-Cache-Control": "no-store",
    "Content-Security-Policy": SAMPLE_PASSPORT_CSP,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  };
}

/**
 * Adds the privacy headers to the Worker's standard 404 so that every response
 * from this route, refusals included, says noindex and never leaks the token in
 * a Referer. The body is untouched, so a refusal still reads as any other 404.
 */
export function withSampleRefusalHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  out.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  out.headers.set("Referrer-Policy", "no-referrer");
  out.headers.set("Cache-Control", "private, no-store");
  out.headers.set("CDN-Cache-Control", "no-store");
  return out;
}

/**
 * Handles one /x/<token> request. `miss` builds the Worker's standard 404 for
 * this request, so every refusal is byte-identical to any other unknown path.
 * Any method other than GET or HEAD gets that same 404, as an unknown path
 * does today.
 */
export async function handleSamplePassport(
  request: Request,
  env: SamplePassportEnv,
  missRaw: () => Response
): Promise<Response> {
  const miss = (): Response => withSampleRefusalHeaders(missRaw());
  if (request.method !== "GET" && request.method !== "HEAD") return miss();
  const pathname = new URL(request.url).pathname;
  if (!pathname.startsWith(SAMPLE_PASSPORT_PREFIX)) return miss();
  const token = pathname.slice(SAMPLE_PASSPORT_PREFIX.length);
  if (!SAMPLE_TOKEN_PATTERN.test(token)) return miss();
  const kv = env.SAMPLE_PASSPORT_KV;
  if (!kv || typeof kv.get !== "function") return miss();
  let html: string | null;
  try {
    html = await kv.get(token);
  } catch {
    // Never log the token or the error text, which can echo the key.
    console.error(JSON.stringify({ event: "sample_passport_kv_error" }));
    return miss();
  }
  if (!samplePageIsServable(html)) return miss();
  return new Response(request.method === "HEAD" ? null : html, {
    status: 200,
    headers: samplePassportHeaders(),
  });
}
