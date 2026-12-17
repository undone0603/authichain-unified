-- Keep anonymous funnel telemetry but prevent public purchase-success forgery.
-- Verified Stripe outcomes use a trusted service-role webhook path.
-- The canonical AuthiChain Stripe handler uses growth_record_event_idempotent;
-- the legacy Stripe Worker, if invoked, remains service-role-only for purchase events.

begin;

create or replace function public.growth_record_event(
  p_event text,
  p_loop text,
  p_sku text,
  p_founder boolean default false,
  p_email_hash text default null,
  p_occurred_at timestamptz default now()
)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_id bigint;
  v_role text := coalesce(auth.role(), '');
  v_founder boolean := coalesce(p_founder, false)
    and coalesce(auth.role(), '') = 'service_role';
begin
  if p_event is null or length(trim(p_event)) = 0 or length(p_event) > 100
     or p_loop is null or length(trim(p_loop)) = 0 or length(p_loop) > 100
     or p_sku is null or length(trim(p_sku)) = 0 or length(p_sku) > 100 then
    raise exception 'invalid_event_fields' using errcode = '22023';
  end if;

  if p_email_hash is not null and p_email_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'email_hash_must_be_sha256_hex' using errcode = '22023';
  end if;

  if p_occurred_at is null or p_occurred_at > now() + interval '5 minutes' then
    raise exception 'invalid_occurred_at' using errcode = '22023';
  end if;

  -- Conversion outcomes are not client analytics. Only the server-side
  -- payment processor may record them after verified fulfillment.
  if p_event in (
    'purchase_starter_succeeded',
    'purchase_dpp_succeeded',
    'purchase_passport_succeeded'
  ) then
    if v_role <> 'service_role' then
      raise exception 'purchase_event_requires_service_role' using errcode = '42501';
    end if;

    if (p_event = 'purchase_starter_succeeded'
        and (p_loop <> 'loop_03_qron_starter' or p_sku <> 'starter'))
       or (p_event = 'purchase_dpp_succeeded'
        and (p_loop <> 'loop_02_dpp_check' or p_sku <> 'dpp_readiness'))
       or (p_event = 'purchase_passport_succeeded'
        and (p_loop <> 'loop_01_passport_scan' or p_sku <> 'strainchain_passport')) then
      raise exception 'purchase_event_loop_sku_mismatch' using errcode = '22023';
    end if;
  end if;

  insert into public.growth_loop_events
    (event, loop, sku, founder, email_hash, occurred_at)
  values
    (trim(p_event), trim(p_loop), trim(p_sku), v_founder, p_email_hash, p_occurred_at)
  returning id into v_id;

  return v_id;
end;
$function$;

comment on function public.growth_record_event(text, text, text, boolean, text, timestamptz) is
  'Append funnel telemetry. anon may write non-purchase events; purchase-success events require service_role and exact event/loop/SKU mapping. Canonical Starter webhook uses growth_record_event_idempotent.';

revoke all on function public.growth_record_event(
  text, text, text, boolean, text, timestamptz
) from public, authenticated;

grant execute on function public.growth_record_event(
  text, text, text, boolean, text, timestamptz
) to anon, service_role;

commit;
