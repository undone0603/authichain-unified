-- Stage 3A: close direct public writes and remove unnecessary raw table access.
-- product_events SELECT is deliberately preserved for one more stage until the
-- live authichain-scan Edge Function has moved to the published projection.
-- This migration does not alter service_role's trusted writer/read access.

begin;

-- Remove permissive public write policies. The named "service_write_*"
-- policies were actually TO PUBLIC with WITH CHECK (true).
drop policy if exists "Public insert verifications" on public.verifications;
drop policy if exists "service_write_product_events" on public.product_events;
drop policy if exists "service_write_scout_alerts" on public.scout_alerts;

-- No public consumer of raw scout-alert rows was found. Alerts are internal
-- inputs to the service-side score function, not a public table API.
drop policy if exists "public_read_scout_alerts" on public.scout_alerts;
revoke all privileges on table public.scout_alerts
  from public, anon, authenticated;

-- verifications has no effective public read policy and is written only by
-- service-role workers / verify_asset. Remove the broad API-role grants.
drop policy if exists "Service verifications access" on public.verifications;
create policy "Service verifications access"
  on public.verifications
  for all
  to service_role
  using (true)
  with check (true);
revoke all privileges on table public.verifications
  from public, anon, authenticated;

-- Close every public mutation capability on product_events. Keep SELECT only
-- temporarily; public reader cutover is a separately gated follow-up.
revoke insert, update, delete, truncate, references, trigger
  on table public.product_events
  from public, anon, authenticated;

commit;
