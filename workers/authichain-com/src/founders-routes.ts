/**
 * Founders DreamDash routing (PR: fix/founders-routing).
 *
 * `/founders` and `/api/founders/*` are Next.js App Router routes that live in
 * the `authichain-app` OpenNext Worker (src/app/founders, src/app/api/founders).
 * The apex landing Worker never forwarded them: `/founders` is not in
 * APP_PREFIXES, and `/api/founders/*` fell under the `/api` prefix, which goes
 * to the edge router whose route table does not own it. Both answered 404.
 *
 * This forwards exactly those paths, plus `/_next/*` (the static JS/CSS the
 * page needs; nothing else on the apex serves `/_next`, it 404s today) and the
 * exact sign-in paths `/login` and `/auth/callback`, to the
 * existing VERIFY_APP service binding (authichain-app). The app owns auth:
 * `/founders` redirects to /login without a Supabase session and
 * `/api/founders/*` answers 401. The request is forwarded unchanged.
 *
 * Scoped to the canonical apex host only, so brand microsites and the
 * govchain fallback host are unaffected.
 */

export const FOUNDERS_APP_HOST = "authichain.com";

export const FOUNDERS_APP_PREFIXES = [
  "/founders",
  "/api/founders",
  "/_next",
] as const;

/**
 * Sign-in for /founders (Zac, 2:09 PM ET Nov 28 2026): the Next app's Supabase
 * email-link login and its code-exchange callback. EXACT paths only (plus one
 * trailing slash), never prefixes: `/login-x`, `/loginx` and `/login/anything`
 * stay on the edge router, as does every other `/auth/*` path.
 */
export const FOUNDERS_APP_EXACT_PATHS = [
  "/login",
  "/login/",
  "/auth/callback",
  "/auth/callback/",
] as const;

export interface FoundersAppBinding {
  fetch: (request: Request) => Promise<Response>;
}

export function isFoundersAppPath(pathname: string): boolean {
  return (
    (FOUNDERS_APP_EXACT_PATHS as readonly string[]).includes(pathname) ||
    FOUNDERS_APP_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(prefix + "/")
    )
  );
}

export async function tryHandleFoundersApp(
  request: Request,
  app: FoundersAppBinding | undefined
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.hostname !== FOUNDERS_APP_HOST) return null;
  if (!isFoundersAppPath(url.pathname)) return null;
  if (!app) {
    return new Response("app worker not bound", {
      status: 502,
      headers: { "Cache-Control": "no-store" },
    });
  }
  return app.fetch(request);
}
