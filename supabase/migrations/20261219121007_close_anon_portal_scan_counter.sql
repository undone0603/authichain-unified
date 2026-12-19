-- Applied to production on 2026-12-19 after:
--   * no application call site was found in the repository, and
--   * no calls were observed in the available seven-day PostgREST log window.
-- This closes the legacy public.portals counter RPC only; other scan surfaces
-- use separate counters and are unaffected.
REVOKE EXECUTE ON FUNCTION public.increment_portal_scan(text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.increment_portal_scan(text)
TO service_role;
