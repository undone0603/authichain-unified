-- Apply only after these production paths are released and verified:
--   * worker-app/growth-record.ts requires SUPABASE_SERVICE_ROLE_KEY only
--     (no anonymous/publishable fallback) and is deployed to authichain-edge-router
--     and authichain-com;
--   * public POST /api/growth rejects purchase-success events and caller-
--     supplied founder attribution, while writing with getSupabaseAdmin(), and
--     that route is deployed in authichain-app;
--   * the signed Stripe webhook continues to record purchase events with
--     SUPABASE_SERVICE_ROLE_KEY;
--   * post-release logs show successful RPC calls with a server-side
--     sb_secret_* or legacy service_role credential and no anonymous calls.
-- The idempotent purchase writer is already service_role-only and unchanged.
REVOKE EXECUTE ON FUNCTION public.growth_record_event(
  text, text, text, boolean, text, timestamptz
)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.growth_record_event(
  text, text, text, boolean, text, timestamptz
)
TO service_role;
