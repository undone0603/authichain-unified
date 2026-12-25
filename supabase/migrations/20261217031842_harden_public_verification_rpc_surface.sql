-- Stage 2: keep the public RPC names, but route them to safe projections.
-- Full legacy resolver/provenance remain in the non-exposed private schema for
-- the service-only verification pipeline. This stage does not revoke direct
-- table privileges; the application and Edge Function callers are migrated
-- and deployed before the separate table ACL cutover.

begin;

create or replace function private.ac_resolve_asset_internal(p_ref text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, private, pg_temp
as $function$
declare
  ref text;
  out jsonb;
  r record;
begin
  ref := public.normalize_asset_ref(p_ref);
  if ref is null then
    return jsonb_build_object('found', false, 'reason', 'empty_reference');
  end if;

  -- Internal legacy source-of-truth lookup. Raw metadata stays private.
  select * into r
    from public.authichain_certificates
   where cert_id = ref or product_id = ref or sku = ref
   order by issued_at desc nulls last
   limit 1;
  if found then
    out := jsonb_build_object(
      'found', true, 'kind', 'certificate', 'ref', ref,
      'cert_id', r.cert_id, 'product_ref', r.product_id, 'brand', r.brand,
      'product_name', r.product_name, 'sku', r.sku, 'product_hash', r.product_hash,
      'issued_at', r.issued_at, 'revoked_at', r.revoked_at, 'valid', coalesce(r.valid, true),
      'scan_count', coalesce(r.scan_count, 0), 'metadata', coalesce(r.metadata, '{}'::jsonb)
    );
  end if;

  if out is null or (out->>'found')::boolean then
    select * into r from public.certs where cert_id = ref limit 1;
    if found then
      if out is null then
        out := jsonb_build_object(
          'found', true, 'kind', 'certificate', 'ref', ref,
          'cert_id', r.cert_id, 'product_name', r.product_name,
          'brand', r.manufacturer, 'valid', true,
          'metadata', coalesce(r.metadata, '{}'::jsonb)
        );
      end if;
      out := out || jsonb_build_object(
        'polygon_tx', r.polygon_tx_hash,
        'polygon_contract', r.polygon_contract,
        'nft_token_id', r.nft_token_id,
        'batch_id', r.batch_id
      );
    end if;
  end if;

  if out is null then
    select * into r
      from public.products
     where truemark_id = ref
        or sku = ref
        or (ref ~ '^[0-9a-fA-F]{8}-' and id = ref::uuid)
     order by created_at desc nulls last
     limit 1;
    if found then
      out := jsonb_build_object(
        'found', true, 'kind', 'product', 'ref', ref,
        'product_id', r.id, 'product_ref', r.id::text,
        'brand', r.brand, 'product_name', r.name, 'sku', r.sku,
        'category', r.category, 'image_url', r.image_url,
        'truemark_id', r.truemark_id, 'polygon_tx', r.blockchain_tx_hash,
        'nft_token_id', r.nft_token_id,
        'counterfeit_reports', coalesce(r.counterfeit_reports, 0),
        'registered', coalesce(r.is_registered, false), 'valid', true
      );
    end if;
  end if;

  if out is null then
    select * into r
      from public.auth_seals
     where product_id = ref or batch_id = ref or qr_payload = ref
     order by created_at desc nulls last
     limit 1;
    if found then
      out := jsonb_build_object(
        'found', true, 'kind', 'seal', 'ref', ref,
        'product_ref', r.product_id, 'brand', r.brand,
        'batch_id', r.batch_id, 'polygon_tx', r.polygon_tx, 'valid', true
      );
    end if;
  end if;

  if out is null then
    return jsonb_build_object(
      'found', false, 'ref', ref, 'reason', 'not_in_registry'
    );
  end if;

  if (out->>'product_id') is null
     and (out->>'product_ref') ~ '^[0-9a-fA-F]{8}-' then
    out := out || jsonb_build_object(
      'product_id', (out->>'product_ref')::uuid
    );
  end if;

  return out;
end;
$function$;

create or replace function private.ac_get_asset_provenance_internal(
  p_product_id uuid,
  p_cert_id text
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, private, pg_temp
as $function$
  select coalesce(
    jsonb_agg(e order by e->>'occurred_at'),
    '[]'::jsonb
  )
  from (
    select jsonb_build_object(
      'source', 'registry',
      'event_type', pe.event_type,
      'actor', pe.actor,
      'location', pe.location,
      'occurred_at', coalesce(pe.occurred_at, pe.created_at),
      'blockchain_tx', pe.blockchain_tx,
      'verified', coalesce(pe.verified, false)
    ) as e
    from public.product_events pe
    where (p_product_id is not null and pe.product_id = p_product_id)
       or (p_cert_id is not null and pe.cert_id = p_cert_id)

    union all

    select jsonb_build_object(
      'source', 'supply_chain',
      'event_type', sc.event_type,
      'actor', coalesce(sc.actor, sc.actor_name),
      'location', sc.location,
      'occurred_at', coalesce(sc."timestamp", sc.created_at),
      'blockchain_tx', coalesce(sc.blockchain_tx, sc.tx_hash),
      'verified', coalesce(sc.verified, false)
    ) as e
    from public.supply_chain_events sc
    where p_product_id is not null and sc.product_id = p_product_id
  ) s;
$function$;

-- Replace verify_asset with the same write/metering behavior, but bind it to
-- private helpers so public RPCs can safely become publication projections.
create or replace function public.verify_asset(
  p_ref text,
  p_api_key_id uuid default null,
  p_context jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, private, pg_temp
as $function$
declare
  t0 timestamptz := clock_timestamp();
  asset jsonb;
  prov jsonb;
  verdictdoc jsonb;
  v_id uuid;
  v_slug text;
  pid uuid;
  cert text;
  a jsonb;
begin
  asset := private.ac_resolve_asset_internal(p_ref);
  pid := nullif(asset->>'product_id', '')::uuid;
  cert := nullif(asset->>'cert_id', '');
  prov := case
    when coalesce((asset->>'found')::boolean, false)
      then private.ac_get_asset_provenance_internal(pid, cert)
    else '[]'::jsonb
  end;
  verdictdoc := public.score_asset(asset, prov);

  insert into public.verifications (
    product_id, truemark_id, cert_id, raw_input, asset_ref, asset_kind,
    result, verdict, score, trust_score, confidence, signals, agent_votes, provenance,
    polygon_tx, brand, product_name, api_key_id,
    ip_address, user_agent, country, latency_ms
  ) values (
    pid, nullif(asset->>'truemark_id', ''), cert, p_ref,
    coalesce(asset->>'ref', public.normalize_asset_ref(p_ref)),
    coalesce(asset->>'kind', 'unknown'),
    verdictdoc->>'verdict', verdictdoc->>'verdict',
    (verdictdoc->>'score')::numeric,
    round((verdictdoc->>'score')::numeric)::int,
    verdictdoc->>'confidence', verdictdoc->'signals', verdictdoc->'agents', prov,
    nullif(asset->>'polygon_tx', ''),
    nullif(asset->>'brand', ''),
    nullif(asset->>'product_name', ''),
    p_api_key_id,
    nullif(p_context->>'ip', ''),
    nullif(p_context->>'user_agent', ''),
    nullif(p_context->>'country', ''),
    (extract(epoch from (clock_timestamp() - t0)) * 1000)::int
  )
  returning id, public_slug into v_id, v_slug;

  for a in select * from jsonb_array_elements(verdictdoc->'agents')
  loop
    begin
      insert into public.agent_claims (
        product_id, cert_id, scan_id, agent, verdict,
        confidence, weight, reasoning, signals
      )
      values (
        pid, cert, v_id, a->>'agent', a->>'verdict',
        (a->>'confidence')::numeric, (a->>'weight')::numeric,
        a->>'reasoning', verdictdoc->'signals'
      );
    exception when others then
      null;
    end;
  end loop;

  begin
    insert into public.agent_consensus (
      product_id, cert_id, scan_id, final_verdict, trust_score,
      weighted_confidence, agent_votes, dissenting_agents, polygon_tx, resolved_at
    )
    values (
      pid, cert, v_id, verdictdoc->>'verdict',
      (verdictdoc->>'score')::numeric,
      (verdictdoc->>'score')::numeric / 100,
      verdictdoc->'agents', verdictdoc->'dissenting',
      nullif(asset->>'polygon_tx', ''), now()
    );
  exception when others then
    null;
  end;

  if cert is not null then
    begin
      update public.authichain_certificates
         set scan_count = coalesce(scan_count, 0) + 1,
             last_scanned = now()
       where cert_id = cert;
    exception when others then
      null;
    end;
  end if;

  if p_api_key_id is not null then
    begin
      insert into public.verification_usage (
        api_key_id, price_cents, occurred_at
      )
      values (p_api_key_id, 1, now());
    exception when others then
      null;
    end;
  end if;

  return jsonb_build_object(
    'verification_id', v_id,
    'asset', asset - 'metadata',
    'authenticity_score', (verdictdoc->>'score')::numeric,
    'verdict', verdictdoc->>'verdict',
    'confidence', verdictdoc->>'confidence',
    'consensus', jsonb_build_object(
      'agents', verdictdoc->'agents',
      'dissenting', verdictdoc->'dissenting'
    ),
    'signals', verdictdoc->'signals',
    'provenance', prov,
    'blockchain', jsonb_build_object(
      'network', case
        when coalesce(asset->>'polygon_tx', '') <> '' then 'polygon'
        else null
      end,
      'tx_hash', nullif(asset->>'polygon_tx', ''),
      'contract', nullif(asset->>'polygon_contract', ''),
      'token_id', nullif(asset->>'nft_token_id', '')
    ),
    'public_url', 'https://authichain.com/v/' || v_slug,
    'slug', v_slug,
    'verified_at', now(),
    'latency_ms', (extract(epoch from (clock_timestamp() - t0)) * 1000)::int
  );
end;
$function$;

-- Same public function names, new published-only projections. Existing
-- unpublished slugs return a neutral pending marker without their raw fields.
create or replace function public.get_public_verification(p_slug text)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, private, pg_temp
as $function$
  select coalesce(
    public.ac_get_published_verification(p_slug),
    (
      select jsonb_build_object(
        'slug', v.public_slug,
        'status', 'pending',
        'published', false
      )
      from public.verifications v
      where v.public_slug = p_slug
      limit 1
    )
  );
$function$;

create or replace function public.get_asset_provenance(
  p_product_id uuid,
  p_cert_id text
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, private, pg_temp
as $function$
  select public.ac_get_published_product_provenance(p_product_id, p_cert_id);
$function$;

create or replace function public.resolve_asset(p_ref text)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, private, pg_temp
as $function$
  select public.ac_resolve_public_asset(public.normalize_asset_ref(p_ref));
$function$;

-- Hide scoring and full evidence helpers from API roles. verify_asset is
-- SECURITY DEFINER/owner=postgres and remains able to call its internal path.
revoke all on function private.ac_resolve_asset_internal(text)
  from public, anon, authenticated;
grant execute on function private.ac_resolve_asset_internal(text)
  to service_role;

revoke all on function private.ac_get_asset_provenance_internal(uuid, text)
  from public, anon, authenticated;
grant execute on function private.ac_get_asset_provenance_internal(uuid, text)
  to service_role;

revoke all on function public.score_asset(jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.score_asset(jsonb, jsonb)
  to service_role;

-- Narrow the documented public primitives to anon, not authenticated or
-- PUBLIC. All role grants are explicit so function defaults do not reopen them.
revoke all on function public.authichain_api_resolve_key(text)
  from public, authenticated;
grant execute on function public.authichain_api_resolve_key(text)
  to anon, service_role;

revoke all on function public.increment_portal_scan(text)
  from public, authenticated;
grant execute on function public.increment_portal_scan(text)
  to anon, service_role;

revoke all on function public.get_public_verification(text)
  from public;
grant execute on function public.get_public_verification(text)
  to anon, authenticated, service_role;

revoke all on function public.get_asset_provenance(uuid, text)
  from public;
grant execute on function public.get_asset_provenance(uuid, text)
  to anon, authenticated, service_role;

revoke all on function public.resolve_asset(text)
  from public;
grant execute on function public.resolve_asset(text)
  to anon, authenticated, service_role;

revoke all on function public.verify_asset(text, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.verify_asset(text, uuid, jsonb)
  to service_role;

commit;
