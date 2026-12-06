-- AgentZ owner-delegation lifecycle.
-- Source-only. Owner signatures are verified by the dedicated Worker ingress
-- before inserts. The Supabase service-role credential remains a privileged
-- trust boundary; direct use of that credential can bypass Worker verification.
create table public.agentz_owner_delegation_status_events (
  event_id text primary key default ('urn:authichain:agentz-delegation-event:v1:' || gen_random_uuid()::text),
  event_type text not null check (event_type in ('owner_delegation.issued','owner_delegation.revoked')),
  delegation_id text not null check (length(delegation_id) between 8 and 128),
  owner_principal text not null check (owner_principal = 'github:undone0603'),
  owner_key_id text not null check (owner_key_id = '161710136'),
  owner_key_fingerprint text not null check (
    owner_key_fingerprint = 'SHA256:1lFH2QVYsQ0YbAVRHQJLz6DL1pdo6/RlGPaiGyCc8Lg'
  ),
  delegate_did text not null,
  workflow_id text not null check (length(workflow_id) between 1 and 200),
  handler text not null check (length(handler) between 1 and 200),
  effect_id text not null check (effect_id = 'collect_host_runtime_evidence'),
  request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}
  runtime_identity_sha256 text not null check (runtime_identity_sha256 ~ '^[0-9a-f]{64}$'),
  scope text not null check (scope = 'host-runtime-evidence-only'),
  audience text not null check (audience = 'agentz://execution-boundary/v1'),
  mandate_sha256 text not null check (mandate_sha256 ~ '^[0-9a-f]{64}$'),
  event_sha256 text not null check (event_sha256 ~ '^[0-9a-f]{64}$'),
  signature_namespace text not null check (
    signature_namespace in (
      'authichain-owner-delegation-v1',
      'authichain-owner-revocation-v1'
    )
  ),
  signed_payload text not null check (octet_length(signed_payload) between 2 and 32768),
  signature_ssh text not null check (
    length(signature_ssh) between 64 and 8192
    and signature_ssh like '-----BEGIN SSH SIGNATURE-----%'
  ),
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  occurred_at timestamptz not null default clock_timestamp(),
  effective_at timestamptz not null default clock_timestamp(),
  reason_code text,
  check (expires_at > issued_at),
  check (
    (event_type = 'owner_delegation.issued'
      and signature_namespace = 'authichain-owner-delegation-v1'
      and reason_code is null
      and mandate_sha256 = event_sha256)
    or
    (event_type = 'owner_delegation.revoked'
      and signature_namespace = 'authichain-owner-revocation-v1'
      and reason_code is not null)
  )
);

create unique index agentz_owner_delegation_one_issue
  on public.agentz_owner_delegation_status_events (delegation_id)
  where event_type = 'owner_delegation.issued';
create unique index agentz_owner_delegation_one_revoke
  on public.agentz_owner_delegation_status_events (delegation_id)
  where event_type = 'owner_delegation.revoked';
create unique index agentz_owner_delegation_event_digest
  on public.agentz_owner_delegation_status_events (event_sha256);

alter table public.agentz_owner_delegation_status_events enable row level security;
revoke all on table public.agentz_owner_delegation_status_events
  from public, anon, authenticated, authichain_app, service_role;
grant select, insert on table public.agentz_owner_delegation_status_events to service_role;
revoke update, delete, truncate, references, trigger on
  public.agentz_owner_delegation_status_events from service_role, authichain_app;

comment on table public.agentz_owner_delegation_status_events is
  'Append-only AgentZ owner mandate and revocation evidence. Worker ingress verifies OpenSSH SSHSIG signatures before writes. Supabase service_role remains privileged and must be held only by the trusted Worker; a leaked service_role credential can bypass ingress verification.';

create or replace function private.prevent_agentz_delegation_mutation()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  raise exception 'AgentZ delegation lifecycle and claims are append-only';
end;
$$;
revoke execute on function private.prevent_agentz_delegation_mutation()
  from public, anon, authenticated;

create trigger agentz_delegation_events_immutable
before update or delete on public.agentz_owner_delegation_status_events
for each row execute function private.prevent_agentz_delegation_mutation();
create trigger agentz_delegation_events_no_truncate
before truncate on public.agentz_owner_delegation_status_events
for each statement execute function private.prevent_agentz_delegation_mutation();

create or replace function private.guard_agentz_delegation_event()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare issued public.agentz_owner_delegation_status_events%rowtype;
begin
  if new.event_type = 'owner_delegation.revoked' then
    select * into issued from public.agentz_owner_delegation_status_events
    where delegation_id = new.delegation_id
      and event_type = 'owner_delegation.issued' for update;
    if not found
      or issued.mandate_sha256 <> new.mandate_sha256
      or issued.owner_principal <> new.owner_principal
      or issued.owner_key_id <> new.owner_key_id
      or issued.owner_key_fingerprint <> new.owner_key_fingerprint
      or issued.delegate_did <> new.delegate_did
      or issued.workflow_id <> new.workflow_id
      or issued.handler <> new.handler
      or issued.effect_id <> new.effect_id
      or issued.request_sha256 <> new.request_sha256
      or issued.host_id <> new.host_id
      or issued.runtime_identity_sha256 <> new.runtime_identity_sha256
      or issued.scope <> new.scope
      or issued.audience <> new.audience
      or issued.issued_at <> new.issued_at
      or issued.expires_at <> new.expires_at
    then raise exception 'revocation does not bind the exact issued delegation';
    end if;
  end if;
  return new;
end;
$$;
create trigger agentz_delegation_event_guard
before insert on public.agentz_owner_delegation_status_events
for each row execute function private.guard_agentz_delegation_event();

create or replace view public.agentz_owner_delegation_current_status
with (security_invoker = true)
as
select e.delegation_id,
  case when r.event_id is not null then 'owner_delegation.revoked'
       else 'owner_delegation.issued' end as event_type,
  e.owner_principal, e.owner_key_id, e.owner_key_fingerprint,
  e.delegate_did, e.host_id, e.runtime_identity_sha256, e.scope, e.audience,
  e.mandate_sha256,
  e.issued_at, e.expires_at,
  coalesce(r.event_id,e.event_id) as event_id,
  coalesce(r.event_sha256,e.event_sha256) as event_sha256,
  coalesce(r.occurred_at,e.occurred_at) as occurred_at,
  coalesce(r.effective_at,e.effective_at) as effective_at,
  case when r.event_id is not null then 'revoked'
       when e.expires_at <= statement_timestamp() then 'expired'
       else 'active' end as status,
  clock_timestamp() as checked_at
from public.agentz_owner_delegation_status_events e
left join public.agentz_owner_delegation_status_events r
  on r.delegation_id=e.delegation_id
 and r.event_type='owner_delegation.revoked'
where e.event_type='owner_delegation.issued';

revoke all on public.agentz_owner_delegation_current_status from public, anon, authenticated;
grant select on public.agentz_owner_delegation_current_status to service_role;

create table public.agentz_owner_delegation_effect_claims (
  delegation_id text primary key,
  issue_event_id text not null references public.agentz_owner_delegation_status_events(event_id),
  mandate_sha256 text not null check (mandate_sha256 ~ '^[0-9a-f]{64}$'),
  request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
  claimed_at timestamptz not null default clock_timestamp()
);
alter table public.agentz_owner_delegation_effect_claims enable row level security;
revoke all on table public.agentz_owner_delegation_effect_claims
  from public, anon, authenticated, authichain_app, service_role;
create trigger agentz_delegation_claims_immutable
before update or delete on public.agentz_owner_delegation_effect_claims
for each row execute function private.prevent_agentz_delegation_mutation();
create trigger agentz_delegation_claims_no_truncate
before truncate on public.agentz_owner_delegation_effect_claims
for each statement execute function private.prevent_agentz_delegation_mutation();

-- Serializes final-effect claims against owner revocation on the issued row.
-- The transaction that locks the grant first is the authorization linearization point.
create or replace function public.claim_agentz_delegation_effect(
  p_delegation_id text,
  p_mandate_sha256 text,
  p_request_sha256 text
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  issued public.agentz_owner_delegation_status_events%rowtype;
  inserted_count integer;
begin
  if p_delegation_id is null or p_mandate_sha256 !~ '^[0-9a-f]{64}$'
     or p_request_sha256 !~ '^[0-9a-f]{64}$' then
    return 'unknown';
  end if;
  select * into issued
    from public.agentz_owner_delegation_status_events
   where delegation_id = p_delegation_id
     and event_type = 'owner_delegation.issued'
   for update;
  if not found or issued.mandate_sha256 <> p_mandate_sha256 then
    return 'unknown';
  end if;
  if exists (
    select 1 from public.agentz_owner_delegation_status_events
     where delegation_id = p_delegation_id
       and event_type = 'owner_delegation.revoked'
       and mandate_sha256 = p_mandate_sha256
  ) then return 'revoked'; end if;
  if issued.expires_at <= clock_timestamp() then return 'expired'; end if;

  insert into public.agentz_owner_delegation_effect_claims
    (delegation_id, issue_event_id, mandate_sha256, request_sha256)
  values (p_delegation_id, issued.event_id, p_mandate_sha256, p_request_sha256)
  on conflict (delegation_id) do nothing;
  get diagnostics inserted_count = row_count;
  if inserted_count = 1 then return 'claimed'; end if;
  return 'replay';
end;
$$;
revoke execute on function public.claim_agentz_delegation_effect(text,text,text)
  from public, anon, authenticated, authichain_app;
grant execute on function public.claim_agentz_delegation_effect(text,text,text)
  to service_role;
),
  host_id text not null check (length(host_id) between 1 and 200),
  runtime_identity_sha256 text not null check (runtime_identity_sha256 ~ '^[0-9a-f]{64}$'),
  scope text not null check (scope = 'host-runtime-evidence-only'),
  audience text not null check (audience = 'agentz://execution-boundary/v1'),
  mandate_sha256 text not null check (mandate_sha256 ~ '^[0-9a-f]{64}$'),
  event_sha256 text not null check (event_sha256 ~ '^[0-9a-f]{64}$'),
  signature_namespace text not null check (
    signature_namespace in (
      'authichain-owner-delegation-v1',
      'authichain-owner-revocation-v1'
    )
  ),
  signed_payload text not null check (octet_length(signed_payload) between 2 and 32768),
  signature_ssh text not null check (
    length(signature_ssh) between 64 and 8192
    and signature_ssh like '-----BEGIN SSH SIGNATURE-----%'
  ),
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  occurred_at timestamptz not null default clock_timestamp(),
  effective_at timestamptz not null default clock_timestamp(),
  reason_code text,
  check (expires_at > issued_at),
  check (
    (event_type = 'owner_delegation.issued'
      and signature_namespace = 'authichain-owner-delegation-v1'
      and reason_code is null
      and mandate_sha256 = event_sha256)
    or
    (event_type = 'owner_delegation.revoked'
      and signature_namespace = 'authichain-owner-revocation-v1'
      and reason_code is not null)
  )
);

create unique index agentz_owner_delegation_one_issue
  on public.agentz_owner_delegation_status_events (delegation_id)
  where event_type = 'owner_delegation.issued';
create unique index agentz_owner_delegation_one_revoke
  on public.agentz_owner_delegation_status_events (delegation_id)
  where event_type = 'owner_delegation.revoked';
create unique index agentz_owner_delegation_event_digest
  on public.agentz_owner_delegation_status_events (event_sha256);

alter table public.agentz_owner_delegation_status_events enable row level security;
revoke all on table public.agentz_owner_delegation_status_events
  from public, anon, authenticated, authichain_app, service_role;
grant select, insert on table public.agentz_owner_delegation_status_events to service_role;
revoke update, delete, truncate, references, trigger on
  public.agentz_owner_delegation_status_events from service_role, authichain_app;

comment on table public.agentz_owner_delegation_status_events is
  'Append-only AgentZ owner mandate and revocation evidence. Worker ingress verifies OpenSSH SSHSIG signatures before writes. Supabase service_role remains privileged and must be held only by the trusted Worker; a leaked service_role credential can bypass ingress verification.';

create or replace function private.prevent_agentz_delegation_mutation()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  raise exception 'AgentZ delegation lifecycle and claims are append-only';
end;
$$;
revoke execute on function private.prevent_agentz_delegation_mutation()
  from public, anon, authenticated;

create trigger agentz_delegation_events_immutable
before update or delete on public.agentz_owner_delegation_status_events
for each row execute function private.prevent_agentz_delegation_mutation();
create trigger agentz_delegation_events_no_truncate
before truncate on public.agentz_owner_delegation_status_events
for each statement execute function private.prevent_agentz_delegation_mutation();

create or replace function private.guard_agentz_delegation_event()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare issued public.agentz_owner_delegation_status_events%rowtype;
begin
  if new.event_type = 'owner_delegation.revoked' then
    select * into issued from public.agentz_owner_delegation_status_events
    where delegation_id = new.delegation_id
      and event_type = 'owner_delegation.issued' for update;
    if not found
      or issued.mandate_sha256 <> new.mandate_sha256
      or issued.owner_principal <> new.owner_principal
      or issued.owner_key_id <> new.owner_key_id
      or issued.owner_key_fingerprint <> new.owner_key_fingerprint
      or issued.delegate_did <> new.delegate_did
      or issued.host_id <> new.host_id
      or issued.runtime_identity_sha256 <> new.runtime_identity_sha256
      or issued.scope <> new.scope
      or issued.audience <> new.audience
      or issued.issued_at <> new.issued_at
      or issued.expires_at <> new.expires_at
    then raise exception 'revocation does not bind the exact issued delegation';
    end if;
  end if;
  return new;
end;
$$;
create trigger agentz_delegation_event_guard
before insert on public.agentz_owner_delegation_status_events
for each row execute function private.guard_agentz_delegation_event();

create or replace view public.agentz_owner_delegation_current_status
with (security_invoker = true)
as
select e.delegation_id,
  case when r.event_id is not null then 'owner_delegation.revoked'
       else 'owner_delegation.issued' end as event_type,
  e.owner_principal, e.owner_key_id, e.owner_key_fingerprint,
  e.delegate_did, e.host_id, e.runtime_identity_sha256, e.scope, e.audience,
  e.mandate_sha256,
  e.issued_at, e.expires_at,
  coalesce(r.event_id,e.event_id) as event_id,
  coalesce(r.event_sha256,e.event_sha256) as event_sha256,
  coalesce(r.occurred_at,e.occurred_at) as occurred_at,
  coalesce(r.effective_at,e.effective_at) as effective_at,
  case when r.event_id is not null then 'revoked'
       when e.expires_at <= statement_timestamp() then 'expired'
       else 'active' end as status,
  clock_timestamp() as checked_at
from public.agentz_owner_delegation_status_events e
left join public.agentz_owner_delegation_status_events r
  on r.delegation_id=e.delegation_id
 and r.event_type='owner_delegation.revoked'
where e.event_type='owner_delegation.issued';

revoke all on public.agentz_owner_delegation_current_status from public, anon, authenticated;
grant select on public.agentz_owner_delegation_current_status to service_role;

create table public.agentz_owner_delegation_effect_claims (
  delegation_id text primary key,
  issue_event_id text not null references public.agentz_owner_delegation_status_events(event_id),
  mandate_sha256 text not null check (mandate_sha256 ~ '^[0-9a-f]{64}$'),
  request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
  claimed_at timestamptz not null default clock_timestamp()
);
alter table public.agentz_owner_delegation_effect_claims enable row level security;
revoke all on table public.agentz_owner_delegation_effect_claims
  from public, anon, authenticated, authichain_app, service_role;
create trigger agentz_delegation_claims_immutable
before update or delete on public.agentz_owner_delegation_effect_claims
for each row execute function private.prevent_agentz_delegation_mutation();
create trigger agentz_delegation_claims_no_truncate
before truncate on public.agentz_owner_delegation_effect_claims
for each statement execute function private.prevent_agentz_delegation_mutation();

-- Serializes final-effect claims against owner revocation on the issued row.
-- The transaction that locks the grant first is the authorization linearization point.
create or replace function public.claim_agentz_delegation_effect(
  p_delegation_id text,
  p_mandate_sha256 text,
  p_request_sha256 text
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  issued public.agentz_owner_delegation_status_events%rowtype;
  inserted_count integer;
begin
  if p_delegation_id is null or p_mandate_sha256 !~ '^[0-9a-f]{64}$'
     or p_request_sha256 !~ '^[0-9a-f]{64}$' then
    return 'unknown';
  end if;
  select * into issued
    from public.agentz_owner_delegation_status_events
   where delegation_id = p_delegation_id
     and event_type = 'owner_delegation.issued'
   for update;
  if not found or issued.mandate_sha256 <> p_mandate_sha256 then
    return 'unknown';
  end if;
  if exists (
    select 1 from public.agentz_owner_delegation_status_events
     where delegation_id = p_delegation_id
       and event_type = 'owner_delegation.revoked'
       and mandate_sha256 = p_mandate_sha256
  ) then return 'revoked'; end if;
  if issued.expires_at <= clock_timestamp() then return 'expired'; end if;

  insert into public.agentz_owner_delegation_effect_claims
    (delegation_id, issue_event_id, mandate_sha256, request_sha256)
  values (p_delegation_id, issued.event_id, p_mandate_sha256, p_request_sha256)
  on conflict (delegation_id) do nothing;
  get diagnostics inserted_count = row_count;
  if inserted_count = 1 then return 'claimed'; end if;
  return 'replay';
end;
$$;
revoke execute on function public.claim_agentz_delegation_effect(text,text,text)
  from public, anon, authenticated, authichain_app;
grant execute on function public.claim_agentz_delegation_effect(text,text,text)
  to service_role;
