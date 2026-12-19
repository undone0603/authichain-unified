-- Apply only after the server-side writer change in
-- worker-app/growth-record.ts is released and post-release calls are confirmed
-- with a server-side Supabase secret/service_role credential.
-- The idempotent purchase writer is already service_role-only and is unchanged.
REVOKE EXECUTE ON FUNCTION public.growth_record_event(
  text, text, text, boolean, text, timestamptz
)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.growth_record_event(
  text, text, text, boolean, text, timestamptz
)
TO service_role;
