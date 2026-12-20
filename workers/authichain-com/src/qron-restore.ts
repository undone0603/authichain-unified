/**
 * AuthiChain's exact-path sales entry for a future QRON domain handoff.
 *
 * A path-aware qron.space edge route may send only the host root to
 * https://authichain.com/qron?src=qron_space after preserving legacy app paths.
 * Registrar forwarding is not configured by this change.
 *
 * This handler deliberately owns only exact /qron. Other /qron/* paths remain
 * with the application binding and dedicated Living QR verification route.
 * Only GET/HEAD are redirected; caller query strings are never reflected.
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
  if (path !== QRON_PATH) return null;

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
