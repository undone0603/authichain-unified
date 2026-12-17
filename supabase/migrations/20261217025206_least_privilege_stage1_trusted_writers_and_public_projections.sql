-- Stage 1 of the least-privilege rollout.
-- Add trusted write rails and publish-gated read projections without changing
-- existing table grants, public policies, or established RPCs.
-- Existing rows default to private; no historical row is silently promoted.
-- Permission cutover is a separate stage, gated on application acceptance tests.

begin;

alter table public.verifications
  add column if not exists publication_status text not null default 'private',
  add column if not exists published_at timestamptz,
  add column if not exists attestation_id text;

alter table public.product_events
  add column if not exists publication_status text not null default 'private',
  add column if not exists published_at timestamptz,
  add column if not exists validation_method text,
  add column if not exists validation_hash text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.verifications'::regclass
      and conname = 'verifications_publication_status_check'
  ) then
    alter table public.verifications
      add constraint verifications_publication_status_check
      check (publication_status in ('private', 'published', 'retracted'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.product_events'::regclass
      and conname = 'product_events_publication_status_check'
  ) then
    alter table public.product_events
      add constraint product_events_publication_status_check
      check (publication_status in ('private', 'published', 'retracted'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.product_events'::regclass
      and conname = 'product_events_validation_hash_check'
  ) then
    alter table public.product_events
      add constraint product_events_validation_hash_check
      check (validation_hash is null or validation_hash ~ '^[0-9a-f]{64}$');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.verifications'::regclass
      and conname = 'verifications_attestation_id_fkey'
  ) then
    alter table public.verifications
      add constraint verifications_attestation_id_fkey
      foreign key (attestation_id)
      references public.authichain_attestation_records(attestation_id)
      on delete restrict;
  end if;
end
$$;

create index if not exists verifications_public_slug_published_idx
  on public.verifications (public_slug)
  where publication_status = 'published';

create index if not exists product_events_public_product_time_idx
  on public.product_events (product_id, occurred_at desc)
  where publication_status = 'published' and verified = true;

create index if not exists product_events_public_cert_time_idx
  on public.product_events (cert_id, occurred_at desc)
  where publication_status = 'published' and verified = true;

comment on column public.verifications.publication_status is
  'Public visibility state. Existing and new records default private; only a trusted publisher may mark a row published.';
comment on column public.verifications.attestation_id is
  'Published AuthiChain signed-attestation record that authorizes public display of this verification.';
comment on column public.product_events.publication_status is
  'Public provenance visibility state. Existing and new events default private until reviewed and explicitly published.';
comment on column public.product_events.validation_hash is
  'SHA-256 hex digest of the validation evidence reviewed by a trusted publisher. This digest is an audit reference, not a claim of independent validation by itself.';

-- While the legacy insert policies remain in place for the test period, callers
-- other than the trusted server role cannot forge publication or verification
-- fields on either table. This makes the new projections fail closed before
-- the later table-policy/grant cutover.
create or replace function public.ac_protect_verification_publication()
returns trigger
language plpgsql
set search_path = pg_catalog, public, pg_temp
as $function$
begin
  if coalesce(auth.role(), current_user::text) not in ('service_role', 'postgres') then
    new.publication_status := 'private';
    new.published_at := null;
    new.attestation_id := null;
  end if;
  return new;
end;
$function$;

drop trigger if exists ac_protect_verification_publication_trg
  on public.verifications;
create trigger ac_protect_verification_publication_trg
before insert or update on public.verifications
for each row execute function public.ac_protect_verification_publication();

create or replace function public.ac_protect_product_event_publication()
returns trigger
language plpgsql
set search_path = pg_catalog, public, pg_temp
as $function$
begin
  if coalesce(auth.role(), current_user::text) not in ('service_role', 'postgres') then
    new.verified := false;
    new.publication_status := 'private';
    new.published_at := null;
    new.validation_method := null;
    new.validation_hash := null;
    new.blockchain_tx := null;
  end if;
  return new;
end;
$function$;

drop trigger if exists ac_protect_product_event_publication_trg
  on public.product_events;
create trigger ac_protect_product_event_publication_trg
before insert or update on public.product_events
for each row execute function public.ac_protect_product_event_publication();

-- Public alert inserts must not affect private appraisal. The legacy policy is
-- retained temporarily, but untrusted submissions are neutralized immediately.
create or replace function public.ac_neutralize_public_scout_alert()
returns trigger
language plpgsql
set search_path = pg_catalog, public, pg_temp
as $function$
begin
  if coalesce(auth.role(), current_user::text) not in ('service_role', 'postgres') then
    new.risk_score := 0;
    new.status := 'dismissed';
    new.evidence := '{}'::jsonb;
    new.listing_url := null;
    new.listing_title := null;
    new.price := null;
    new.seller := null;
  end if;
  return new;
end;
$function$;

drop trigger if exists ac_neutralize_public_scout_alert_trg
  on public.scout_alerts;
create trigger ac_neutralize_public_scout_alert_trg
before insert or update on public.scout_alerts
for each row execute function public.ac_neutralize_public_scout_alert();

-- Trusted intake always creates private, unverified events. Publication is a
-- separate operation that records a validation method and evidence digest.
create or replace function public.ac_record_product_event(
  p_product_id uuid,
  p_event_type text,
  p_cert_id text default null,
  p_actor text default null,
  p_location text default null,
  p_payload jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_id uuid;
begin
  if p_product_id is null then
    raise exception 'product_id_required' using errcode = '22023';
  end if;

  if not exists (select 1 from public.products p where p.id = p_product_id) then
    raise exception 'product_not_found' using errcode = '22023';
  end if;

  if p_event_type is null or p_event_type not in (
    'manufactured', 'quality_checked', 'cultivated', 'harvested',
    'lab_tested', 'packaged', 'transferred', 'dispensary_received',
    'registered', 'shipped', 'received', 'inspected', 'sold',
    'returned', 'recalled', 'custom'
  ) then
    raise exception 'invalid_product_event_type' using errcode = '22023';
  end if;

  if p_cert_id is not null and length(p_cert_id) > 200 then
    raise exception 'invalid_cert_id' using errcode = '22023';
  end if;
  if p_actor is not null and length(p_actor) > 200 then
    raise exception 'invalid_actor' using errcode = '22023';
  end if;
  if p_location is not null and length(p_location) > 300 then
    raise exception 'invalid_location' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_payload, '{}'::jsonb)) <> 'object'
     or octet_length(coalesce(p_payload, '{}'::jsonb)::text) > 16000 then
    raise exception 'invalid_product_event_payload' using errcode = '22023';
  end if;

  insert into public.product_events
    (product_id, cert_id, event_type, actor, location, payload,
     verified, publication_status, published_at, validation_method, validation_hash)
  values
    (p_product_id, p_cert_id, p_event_type, p_actor, p_location,
     coalesce(p_payload, '{}'::jsonb),
     false, 'private', null, null, null)
  returning id into v_id;

  return v_id;
end;
$function$;

create or replace function public.ac_publish_product_event(
  p_event_id uuid,
  p_validation_method text,
  p_validation_hash text,
  p_blockchain_tx text default null
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_event public.product_events%rowtype;
begin
  if p_event_id is null then
    raise exception 'event_id_required' using errcode = '22023';
  end if;
  if p_validation_method is null or p_validation_method not in ('independent_review', 'issuer_attestation', 'on_chain_receipt') then
    raise exception 'invalid_validation_method' using errcode = '22023';
  end if;
  if p_validation_hash is null or p_validation_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'validation_hash_must_be_sha256_hex' using errcode = '22023';
  end if;
  if p_validation_method = 'on_chain_receipt' then
    if p_blockchain_tx is null or p_blockchain_tx !~ '^0x[0-9a-fA-F]{64}$' then
      raise exception 'valid_evm_transaction_required' using errcode = '22023';
    end if;
  elsif p_blockchain_tx is not null then
    raise exception 'blockchain_tx_requires_on_chain_receipt_method' using errcode = '22023';
  end if;

  select * into v_event
    from public.product_events
   where id = p_event_id
   for update;
  if not found then
    raise exception 'product_event_not_found' using errcode = '22023';
  end if;

  if p_validation_method = 'issuer_attestation'
     and not exists (
       select 1
         from public.authichain_attestation_records a
        where a.published = true
          and a.decision = 'verified'
          and a.record_hash = 'sha256:' || p_validation_hash
          and (
            a.product_id = v_event.product_id::text
            or a.object_id = coalesce(v_event.cert_id, '')
            or a.batch_id = coalesce(v_event.cert_id, '')
          )
     ) then
    raise exception 'matching_published_issuer_attestation_required' using errcode = '22023';
  end if;

  update public.product_events
     set verified = true,
         publication_status = 'published',
         published_at = now(),
         validation_method = p_validation_method,
         validation_hash = p_validation_hash,
         blockchain_tx = case when p_validation_method = 'on_chain_receipt'
                              then p_blockchain_tx else blockchain_tx end
   where id = p_event_id;

  return true;
end;
$function$;

create or replace function public.ac_record_scout_alert(
  p_platform text,
  p_risk_score numeric,
  p_product_id uuid default null,
  p_cert_id text default null,
  p_listing_url text default null,
  p_listing_title text default null,
  p_price numeric default null,
  p_seller text default null,
  p_evidence jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_id uuid;
begin
  if p_product_id is null and (p_cert_id is null or length(p_cert_id) = 0) then
    raise exception 'product_or_certificate_required' using errcode = '22023';
  end if;
  if p_product_id is not null
     and not exists (select 1 from public.products p where p.id = p_product_id) then
    raise exception 'product_not_found' using errcode = '22023';
  end if;
  if p_platform is null or length(trim(p_platform)) = 0 or length(p_platform) > 100 then
    raise exception 'invalid_platform' using errcode = '22023';
  end if;
  if p_risk_score is null or p_risk_score < 0 or p_risk_score > 100 then
    raise exception 'risk_score_out_of_range' using errcode = '22023';
  end if;
  if p_listing_url is not null and p_listing_url !~ '^https://' then
    raise exception 'listing_url_must_be_https' using errcode = '22023';
  end if;
  if p_price is not null and p_price < 0 then
    raise exception 'price_must_be_nonnegative' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_evidence, '{}'::jsonb)) <> 'object'
     or octet_length(coalesce(p_evidence, '{}'::jsonb)::text) > 24000 then
    raise exception 'invalid_alert_evidence' using errcode = '22023';
  end if;

  insert into public.scout_alerts
    (product_id, cert_id, platform, listing_url, listing_title, price,
     seller, risk_score, evidence, status)
  values
    (p_product_id, p_cert_id, trim(p_platform), p_listing_url, p_listing_title,
     p_price, p_seller, p_risk_score, coalesce(p_evidence, '{}'::jsonb), 'open')
  returning id into v_id;

  return v_id;
end;
$function$;

-- Only a published, signed, verified attestation can authorize a verification
-- row to appear on the public lookup surface.
create or replace function public.ac_publish_verification(
  p_verification_id uuid,
  p_attestation_id text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v public.verifications%rowtype;
  a public.authichain_attestation_records%rowtype;
begin
  select * into v
    from public.verifications
   where id = p_verification_id
   for update;
  if not found then
    raise exception 'verification_not_found' using errcode = '22023';
  end if;

  select * into a
    from public.authichain_attestation_records
   where attestation_id = p_attestation_id
     and published = true
     and decision = 'verified';
  if not found then
    raise exception 'published_verified_attestation_required' using errcode = '22023';
  end if;

  if (
    (v.product_id is not null and a.product_id = v.product_id::text)
    or (
      v.asset_ref is not null
      and v.asset_ref = any(array[
        a.attestation_id, a.seal_id::text, a.product_id, a.batch_id,
        a.object_id, a.gtin, a.serial, a.lot
      ]::text[])
    )
    or (v.cert_id is not null and v.cert_id = a.attestation_id)
  ) is not true then
    raise exception 'attestation_asset_mismatch' using errcode = '22023';
  end if;

  update public.verifications
     set publication_status = 'published',
         published_at = now(),
         attestation_id = a.attestation_id
   where id = p_verification_id;

  return true;
end;
$function$;

-- Public projections expose only explicitly published, verified event rows.
-- supply_chain_events and raw legacy certificate metadata remain private.
create or replace function public.ac_get_published_product_provenance(
  p_product_id uuid,
  p_cert_id text
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'source', 'registry',
        'event_type', pe.event_type,
        'actor', pe.actor,
        'location', pe.location,
        'occurred_at', coalesce(pe.occurred_at, pe.created_at),
        'blockchain_tx', case
          when pe.validation_method = 'on_chain_receipt' then pe.blockchain_tx
          else null
        end,
        'verified', true,
        'validation_method', pe.validation_method,
        'published_at', pe.published_at
      )
      order by coalesce(pe.occurred_at, pe.created_at)
    ),
    '[]'::jsonb
  )
  from public.product_events pe
  where pe.publication_status = 'published'
    and pe.verified = true
    and pe.published_at is not null
    and pe.validation_hash ~ '^[0-9a-f]{64}$'
    and (
      (p_product_id is not null and pe.product_id = p_product_id)
      or (p_cert_id is not null and pe.cert_id = p_cert_id)
    );
$function$;

create or replace function public.ac_get_published_verification(p_slug text)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
  select jsonb_build_object(
    'slug', v.public_slug,
    'asset_ref', v.asset_ref,
    'asset_kind', v.asset_kind,
    'brand', v.brand,
    'product_name', v.product_name,
    'cert_id', v.cert_id,
    'authenticity_score', v.score,
    'verdict', v.verdict,
    'confidence', v.confidence,
    'verified_at', v.verified_at,
    'published_at', v.published_at,
    'attestation', jsonb_build_object(
      'attestation_id', a.attestation_id,
      'issuer_id', a.issuer_id,
      'issuer_kid', a.issuer_kid,
      'decision', a.decision,
      'record_hash', a.record_hash,
      'published_at', a.published_at
    ),
    'provenance', public.ac_get_published_product_provenance(v.product_id, v.cert_id)
  )
  from public.verifications v
  join public.authichain_attestation_records a
    on a.attestation_id = v.attestation_id
   and a.published = true
   and a.decision = 'verified'
  where v.public_slug = p_slug
    and v.publication_status = 'published'
    and v.published_at is not null
  limit 1;
$function$;

-- Public asset resolution intentionally searches only the canonical seal
-- registry and published signed attestations. It never reads legacy
-- authichain_certificates metadata and never labels registry presence as valid.
create or replace function public.ac_resolve_public_asset(p_ref text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_ref text := nullif(trim(p_ref), '');
  v_match_count integer;
  a public.authichain_attestation_records%rowtype;
  s public.auth_seals%rowtype;
begin
  if v_ref is null or length(v_ref) > 180
     or v_ref !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$' then
    return jsonb_build_object('found', false, 'reason', 'invalid_reference');
  end if;

  select count(*) into v_match_count
    from public.authichain_attestation_records r
   where r.published = true
     and (
       r.attestation_id = v_ref or r.seal_id::text = v_ref
       or r.product_id = v_ref or r.batch_id = v_ref or r.object_id = v_ref
       or r.gtin = v_ref or r.serial = v_ref or r.lot = v_ref
     );

  if v_match_count > 1 then
    return jsonb_build_object('found', false, 'reason', 'ambiguous_identifier');
  end if;

  if v_match_count = 1 then
    select * into a
      from public.authichain_attestation_records r
     where r.published = true
       and (
         r.attestation_id = v_ref or r.seal_id::text = v_ref
         or r.product_id = v_ref or r.batch_id = v_ref or r.object_id = v_ref
         or r.gtin = v_ref or r.serial = v_ref or r.lot = v_ref
       )
     limit 1;

    return jsonb_build_object(
      'found', true,
      'kind', 'published_signed_attestation',
      'attestation_id', a.attestation_id,
      'product_id', a.product_id,
      'batch_id', a.batch_id,
      'brand', a.brand,
      'object_id', a.object_id,
      'decision', a.decision,
      'issuer_id', a.issuer_id,
      'issuer_kid', a.issuer_kid,
      'record_hash', a.record_hash,
      'payload', a.payload,
      'jws', a.jws,
      'published_at', a.published_at,
      'semantics', 'published issuer-signed record; retrieval is not cryptographic verification or proof of physical authenticity'
    );
  end if;

  select count(*) into v_match_count
    from public.auth_seals x
   where x.id::text = v_ref or x.product_id = v_ref or x.batch_id = v_ref;

  if v_match_count > 1 then
    return jsonb_build_object('found', false, 'reason', 'ambiguous_identifier');
  end if;

  if v_match_count = 1 then
    select * into s
      from public.auth_seals x
     where x.id::text = v_ref or x.product_id = v_ref or x.batch_id = v_ref
     limit 1;

    return jsonb_build_object(
      'found', true,
      'kind', 'registration',
      'seal_id', s.id,
      'product_id', s.product_id,
      'batch_id', s.batch_id,
      'brand', s.brand,
      'registered_at', s.created_at,
      'signed_attestation', false,
      'semantics', 'registry presence only; not a signature check or physical-authenticity verdict'
    );
  end if;

  return jsonb_build_object('found', false, 'ref', v_ref, 'reason', 'not_in_public_registry');
end;
$function$;

-- Function grants are explicit. These additions do not yet remove existing
-- table policies/grants or change legacy public RPCs.
revoke all on function public.ac_record_product_event(uuid, text, text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.ac_record_product_event(uuid, text, text, text, text, jsonb)
  to service_role;

revoke all on function public.ac_publish_product_event(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.ac_publish_product_event(uuid, text, text, text)
  to service_role;

revoke all on function public.ac_record_scout_alert(text, numeric, uuid, text, text, text, numeric, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.ac_record_scout_alert(text, numeric, uuid, text, text, text, numeric, text, jsonb)
  to service_role;

revoke all on function public.ac_publish_verification(uuid, text)
  from public, anon, authenticated;
grant execute on function public.ac_publish_verification(uuid, text)
  to service_role;

revoke all on function public.ac_get_published_product_provenance(uuid, text)
  from public;
grant execute on function public.ac_get_published_product_provenance(uuid, text)
  to anon, authenticated, service_role;

revoke all on function public.ac_get_published_verification(text)
  from public;
grant execute on function public.ac_get_published_verification(text)
  to anon, authenticated, service_role;

revoke all on function public.ac_resolve_public_asset(text)
  from public;
grant execute on function public.ac_resolve_public_asset(text)
  to anon, authenticated, service_role;

commit;
