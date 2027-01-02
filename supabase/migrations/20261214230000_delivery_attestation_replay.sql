-- Durable, atomic one-time consumption for independently signed delivery receipts.
-- The offline Ed25519 verifier is not an acceptance gate unless this RPC succeeds.
create schema if not exists private;

-- supabase-grants-exempt: public.delivery_attestation_consumptions SECURITY DEFINER RPC-only; direct table access is revoked for every role and regression-tested.
create table if not exists public.delivery_attestation_consumptions (
  attestation_id text primary key check (length(btrim(attestation_id)) between 1 and 256),
  delivery_id text not null unique check (length(btrim(delivery_id)) between 1 and 256),
  recipient_id text not null check (length(btrim(recipient_id)) between 1 and 512),
  signer_id text not null check (length(btrim(signer_id)) between 1 and 512),
  key_id text not null check (length(btrim(key_id)) between 1 and 256),
  receipt_sha256 text not null check (receipt_sha256 ~ '^[0-9a-f]{64}$'),
  consumed_at timestamptz not null default now()
);

create index if not exists delivery_attestation_consumptions_signer_key_idx
  on public.delivery_attestation_consumptions (signer_id, key_id, consumed_at desc);

alter table public.delivery_attestation_consumptions enable row level security;
revoke all on table public.delivery_attestation_consumptions from public, anon, authenticated, service_role;

create or replace function private.prevent_delivery_attestation_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'delivery_attestation_consumptions is append-only';
end;
$$;

revoke execute on function private.prevent_delivery_attestation_mutation() from public, anon, authenticated, service_role;

drop trigger if exists delivery_attestation_consumptions_immutable
  on public.delivery_attestation_consumptions;
create trigger delivery_attestation_consumptions_immutable
before update or delete on public.delivery_attestation_consumptions
for each row execute function private.prevent_delivery_attestation_mutation();

create or replace function public.consume_delivery_attestation(
  p_attestation_id text,
  p_delivery_id text,
  p_recipient_id text,
  p_signer_id text,
  p_key_id text,
  p_receipt_sha256 text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  inserted_rows integer;
begin
  if p_attestation_id is null or length(btrim(p_attestation_id)) not between 1 and 256
     or p_delivery_id is null or length(btrim(p_delivery_id)) not between 1 and 256
     or p_recipient_id is null or length(btrim(p_recipient_id)) not between 1 and 512
     or p_signer_id is null or length(btrim(p_signer_id)) not between 1 and 512
     or p_key_id is null or length(btrim(p_key_id)) not between 1 and 256
     or p_receipt_sha256 is null or p_receipt_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid delivery attestation replay claim';
  end if;

  insert into public.delivery_attestation_consumptions (
    attestation_id, delivery_id, recipient_id, signer_id, key_id, receipt_sha256
  ) values (
    p_attestation_id, p_delivery_id, p_recipient_id, p_signer_id, p_key_id, p_receipt_sha256
  )
  on conflict do nothing;

  get diagnostics inserted_rows = row_count;
  return inserted_rows = 1;
end;
$$;

revoke all on function public.consume_delivery_attestation(text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.consume_delivery_attestation(text, text, text, text, text, text)
  to service_role;

comment on table public.delivery_attestation_consumptions is
  'Append-only durable replay ledger. Unique attestation_id and delivery_id prevent repeat acceptance; no buyer PII.';
comment on function public.consume_delivery_attestation(text, text, text, text, text, text) is
  'Atomically consumes one verified delivery receipt. Returns true only for the first insert; duplicate IDs return false. Service-role RPC only.';
