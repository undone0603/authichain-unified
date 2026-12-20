/**
 * Qron domain restoration funnel.
 *
 * The registrar/DNS provider redirects qron.space to
 * https://authichain.com/qron?src=qron_space. This route is intentionally
 * served by the existing authichain-com Worker so qron.space does not need
 * a separate application or Worker deployment.
 *
 * Only GET/HEAD are redirected. Query strings are not reflected into the
 * destination; the fixed UTM values preserve source attribution safely.
 */
const QRON_PATH = "/qron";
const PRICING_DESTINATION =
  "https://authichain.com/pricing?utm_source=qron_space&utm_medium=domain_redirect&utm_campaign=qron_restore";

export function tryHandleQronRestoreRedirect(
  request: Request,
): Response | null {
  const url = new URL(request.url);
  if (url.hostname.toLowerCase() !== "authichain.com") return null;

  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path !== QRON_PATH && !path.startsWith(QRON_PATH + "/")) return null;

  const headers = new Headers({
    Location: PRICING_DESTINATION,
    "Cache-Control": "private, no-store",
    "CDN-Cache-Control": "no-store",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Content-Type-Options": "nosniff",
    Allow: "GET, HEAD",
  });

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers });
  }

  return new Response(null, {
    status: 302,
    headers,
  });
}
