-- SI production broker authority state. No public client access.
-- Owner-signed task envelopes carry authority; this table is only the durable
-- revocation overlay. The task nonce table is an atomic, single-use replay gate.
create table if not exists public.si_delegation_revocations (
  delegation_jti text primary key,
  owner_subject text not null,
  owner_key_id text not null,
  owner_signature text not null,
  revoked_at timestamptz not null default now(),
  reason text not null,
  revocation_digest text not null,
  created_at timestamptz not null default now(),
  constraint si_delegation_revocations_digest_check
    check (revocation_digest ~ '^sha256:[0-9a-f]{64}$')
);

create table if not exists public.si_task_nonces (
  replay_key text primary key,
  task_id text not null,
  delegation_jti text not null,
  replay_digest text not null,
  consumed_at timestamptz not null default now(),
  constraint si_task_nonces_replay_key_check
    check (replay_key ~ '^sha256:[0-9a-f]{64}$'),
  constraint si_task_nonces_replay_digest_check
    check (replay_digest ~ '^sha256:[0-9a-f]{64}
);

create index if not exists si_task_nonces_task_id_idx
  on public.si_task_nonces(task_id);

alter table public.si_delegation_revocations enable row level security;
alter table public.si_task_nonces enable row level security;

revoke all on public.si_delegation_revocations from public, anon, authenticated;
revoke all on public.si_task_nonces from public, anon, authenticated;
grant select, insert on public.si_delegation_revocations to service_role;
grant select, insert on public.si_task_nonces to service_role;

create or replace function public.si_authority_rows_immutable()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'SI authority event rows are append-only';
end $$;

drop trigger if exists si_delegation_revocations_no_mutate on public.si_delegation_revocations;
create trigger si_delegation_revocations_no_mutate
  before update or delete on public.si_delegation_revocations
  for each row execute function public.si_authority_rows_immutable();

drop trigger if exists si_task_nonces_no_mutate on public.si_task_nonces;
create trigger si_task_nonces_no_mutate
  before update or delete on public.si_task_nonces
  for each row execute function public.si_authority_rows_immutable();

comment on table public.si_delegation_revocations is
  'Append-only revocation overlay for owner-signed SI delegation links. Missing rows do not create authority; the signed task envelope is still mandatory.';
comment on table public.si_task_nonces is
  'Durable unique replay-consumption ledger for SI ExecutionBroker task/action nonces.';
)
);

create index if not exists si_task_nonces_task_id_idx
  on public.si_task_nonces(task_id);

alter table public.si_delegation_revocations enable row level security;
alter table public.si_task_nonces enable row level security;

revoke all on public.si_delegation_revocations from public, anon, authenticated;
revoke all on public.si_task_nonces from public, anon, authenticated;
grant select, insert on public.si_delegation_revocations to service_role;
grant select, insert on public.si_task_nonces to service_role;

create or replace function public.si_authority_rows_immutable()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'SI authority event rows are append-only';
end $$;

drop trigger if exists si_delegation_revocations_no_mutate on public.si_delegation_revocations;
create trigger si_delegation_revocations_no_mutate
  before update or delete on public.si_delegation_revocations
  for each row execute function public.si_authority_rows_immutable();

drop trigger if exists si_task_nonces_no_mutate on public.si_task_nonces;
create trigger si_task_nonces_no_mutate
  before update or delete on public.si_task_nonces
  for each row execute function public.si_authority_rows_immutable();

comment on table public.si_delegation_revocations is
  'Append-only revocation overlay for owner-signed SI delegation links. Missing rows do not create authority; the signed task envelope is still mandatory.';
comment on table public.si_task_nonces is
  'Durable unique replay-consumption ledger for SI ExecutionBroker task/action nonces.';
