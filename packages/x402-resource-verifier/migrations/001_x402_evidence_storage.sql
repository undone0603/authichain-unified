-- Apply only through the project's reviewed migration workflow. No project is provisioned by this file.
create extension if not exists pgcrypto;

create table if not exists public.x402_submissions (
  submission_id uuid primary key,
  owner_id uuid not null references auth.users(id),
  operator_id uuid not null references auth.users(id),
  idempotency_key text not null,
  request_sha256 char(64) not null,
  payload jsonb not null,
  status text not null check (status in ('received','collecting','appraised','unverified','verified_eligible','published','recheck_required')),
  created_at timestamptz not null default now(),
  unique(owner_id,idempotency_key)
);

create table if not exists public.x402_evidence_objects (
  submission_id uuid not null references public.x402_submissions(submission_id) on delete restrict,
  evidence_id text not null,
  kind text not null,
  collector_id text,
  collector_operator text,
  attestation_json jsonb,
  source_url text,
  media_type text not null,
  byte_length bigint not null check (byte_length >= 0 and byte_length <= 1000000),
  sha256 char(64) not null,
  content_bytes bytea not null,
  created_at timestamptz not null default now(),
  primary key(submission_id,evidence_id),
  check (octet_length(content_bytes)=byte_length),
  check (encode(digest(content_bytes,'sha256'),'hex')=sha256)
);

create table if not exists public.x402_manifests (
  manifest_id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.x402_submissions(submission_id) on delete restrict,
  manifest_version integer not null check (manifest_version > 0),
  manifest_digest char(64) not null,
  manifest_json jsonb not null,
  signature_json jsonb,
  signing_key_id text,
  created_at timestamptz not null default now(),
  unique(submission_id,manifest_version),
  unique(manifest_digest)
);

create table if not exists public.x402_reviewers (
  user_id uuid primary key references auth.users(id),
  active boolean not null default true
);

create table if not exists public.x402_appraisals (
  appraisal_id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.x402_submissions(submission_id) on delete restrict,
  manifest_digest char(64) not null references public.x402_manifests(manifest_digest),
  reviewer_id uuid not null references public.x402_reviewers(user_id),
  decision text not null check (decision in ('approve','reject','request_changes')),
  independence_attested boolean not null check (independence_attested=true),
  rationale text not null,
  created_at timestamptz not null default now(),
  unique(submission_id,manifest_digest,reviewer_id)
);

create table if not exists public.x402_settlement_observations (
  chain_id bigint not null check (chain_id > 0),
  transaction_hash char(66) not null check (transaction_hash ~ '^0x[0-9a-fA-F]{64}$'),
  payment_request_id text not null,
  submission_id uuid not null references public.x402_submissions(submission_id) on delete restrict,
  receipt_sha256 char(64) not null check (receipt_sha256 ~ '^[0-9a-fA-F]{64}$'),
  observed_at timestamptz not null default now(),
  primary key(chain_id,transaction_hash),
  unique(chain_id,payment_request_id)
);

create table if not exists public.x402_listings (
  submission_id uuid primary key references public.x402_submissions(submission_id) on delete restrict,
  manifest_digest char(64) not null references public.x402_manifests(manifest_digest),
  status text not null check (status in ('pending','published','suspended')),
  published_by uuid references public.x402_reviewers(user_id),
  published_at timestamptz
);

create or replace function public.x402_listing_requires_independent_approval()
returns trigger language plpgsql as $$
begin
  if new.status='published' then
    if new.published_by is null or new.published_by in (select owner_id from public.x402_submissions where submission_id=new.submission_id) or new.published_by in (select operator_id from public.x402_submissions where submission_id=new.submission_id) then
      raise exception 'independent_reviewer_required';
    end if;
    if not exists (
      select 1 from public.x402_appraisals a
      join public.x402_reviewers r on r.user_id=a.reviewer_id and r.active
      join public.x402_manifests m on m.submission_id=a.submission_id and m.manifest_digest=a.manifest_digest
      where a.submission_id=new.submission_id and a.manifest_digest=new.manifest_digest
        and a.reviewer_id=new.published_by and a.decision='approve' and a.independence_attested
        and m.manifest_json->>'status'='verified_eligible'
        and m.signature_json is not null
        and m.signature_json->>'algorithm'='Ed25519'
        and nullif(m.signature_json->>'value','') is not null
    ) then raise exception 'approval_for_exact_manifest_required'; end if;
    new.published_at=coalesce(new.published_at,now());
  end if;
  return new;
end $$;

drop trigger if exists x402_listing_approval_guard on public.x402_listings;
create trigger x402_listing_approval_guard before insert or update on public.x402_listings
for each row execute function public.x402_listing_requires_independent_approval();

alter table public.x402_submissions enable row level security;
alter table public.x402_evidence_objects enable row level security;
alter table public.x402_manifests enable row level security;
alter table public.x402_reviewers enable row level security;
alter table public.x402_appraisals enable row level security;
alter table public.x402_settlement_observations enable row level security;
alter table public.x402_listings enable row level security;

create policy x402_submission_owner_read on public.x402_submissions for select to authenticated using(owner_id=auth.uid());
create policy x402_evidence_owner_read on public.x402_evidence_objects for select to authenticated using(exists(select 1 from public.x402_submissions s where s.submission_id=x402_evidence_objects.submission_id and s.owner_id=auth.uid()));
create policy x402_manifest_owner_read on public.x402_manifests for select to authenticated using(exists(select 1 from public.x402_submissions s where s.submission_id=x402_manifests.submission_id and s.owner_id=auth.uid()));
create policy x402_reviewer_self_read on public.x402_reviewers for select to authenticated using(user_id=auth.uid());
create policy x402_appraisal_owner_or_reviewer_read on public.x402_appraisals for select to authenticated using(reviewer_id=auth.uid() or exists(select 1 from public.x402_submissions s where s.submission_id=x402_appraisals.submission_id and s.owner_id=auth.uid()));
create policy x402_listing_public_read on public.x402_listings for select to anon,authenticated using(status='published');
create policy x402_settlement_owner_read on public.x402_settlement_observations for select to authenticated using(exists(select 1 from public.x402_submissions s where s.submission_id=x402_settlement_observations.submission_id and s.owner_id=auth.uid()));

-- Writes are intentionally restricted to the trusted backend/service role. Never ship its key to a client.
revoke all on public.x402_submissions,public.x402_evidence_objects,public.x402_manifests,public.x402_reviewers,public.x402_appraisals,public.x402_settlement_observations,public.x402_listings from anon,authenticated;
grant select on public.x402_submissions,public.x402_evidence_objects,public.x402_manifests,public.x402_appraisals,public.x402_settlement_observations to authenticated;
grant select on public.x402_listings to anon,authenticated;
),
  payment_request_id text not null,
  submission_id uuid not null references public.x402_submissions(submission_id) on delete restrict,
  receipt_sha256 char(64) not null check (receipt_sha256 ~ '^[0-9a-fA-F]{64}$'),
  observed_at timestamptz not null default now(),
  primary key(chain_id,transaction_hash),
  unique(chain_id,payment_request_id)
);

create table if not exists public.x402_listings (
  submission_id uuid primary key references public.x402_submissions(submission_id) on delete restrict,
  manifest_digest char(64) not null references public.x402_manifests(manifest_digest),
  status text not null check (status in ('pending','published','suspended')),
  published_by uuid references public.x402_reviewers(user_id),
  published_at timestamptz
);

create or replace function public.x402_listing_requires_independent_approval()
returns trigger language plpgsql as $$
begin
  if new.status='published' then
    if new.published_by is null or new.published_by = (select owner_id from public.x402_submissions where submission_id=new.submission_id) then
      raise exception 'independent_reviewer_required';
    end if;
    if not exists (
      select 1 from public.x402_appraisals a
      join public.x402_reviewers r on r.user_id=a.reviewer_id and r.active
      join public.x402_manifests m on m.submission_id=a.submission_id and m.manifest_digest=a.manifest_digest
      where a.submission_id=new.submission_id and a.manifest_digest=new.manifest_digest
        and a.reviewer_id=new.published_by and a.decision='approve' and a.independence_attested
        and m.manifest_json->>'status'='verified_eligible'
        and m.signature_json is not null
        and m.signature_json->>'algorithm'='Ed25519'
        and nullif(m.signature_json->>'value','') is not null
    ) then raise exception 'approval_for_exact_manifest_required'; end if;
    new.published_at=coalesce(new.published_at,now());
  end if;
  return new;
end $$;

drop trigger if exists x402_listing_approval_guard on public.x402_listings;
create trigger x402_listing_approval_guard before insert or update on public.x402_listings
for each row execute function public.x402_listing_requires_independent_approval();

alter table public.x402_submissions enable row level security;
alter table public.x402_evidence_objects enable row level security;
alter table public.x402_manifests enable row level security;
alter table public.x402_reviewers enable row level security;
alter table public.x402_appraisals enable row level security;
alter table public.x402_settlement_observations enable row level security;
alter table public.x402_listings enable row level security;

create policy x402_submission_owner_read on public.x402_submissions for select to authenticated using(owner_id=auth.uid());
create policy x402_evidence_owner_read on public.x402_evidence_objects for select to authenticated using(exists(select 1 from public.x402_submissions s where s.submission_id=x402_evidence_objects.submission_id and s.owner_id=auth.uid()));
create policy x402_manifest_owner_read on public.x402_manifests for select to authenticated using(exists(select 1 from public.x402_submissions s where s.submission_id=x402_manifests.submission_id and s.owner_id=auth.uid()));
create policy x402_reviewer_self_read on public.x402_reviewers for select to authenticated using(user_id=auth.uid());
create policy x402_appraisal_owner_or_reviewer_read on public.x402_appraisals for select to authenticated using(reviewer_id=auth.uid() or exists(select 1 from public.x402_submissions s where s.submission_id=x402_appraisals.submission_id and s.owner_id=auth.uid()));
create policy x402_listing_public_read on public.x402_listings for select to anon,authenticated using(status='published');
create policy x402_settlement_owner_read on public.x402_settlement_observations for select to authenticated using(exists(select 1 from public.x402_submissions s where s.submission_id=x402_settlement_observations.submission_id and s.owner_id=auth.uid()));

-- Writes are intentionally restricted to the trusted backend/service role. Never ship its key to a client.
revoke all on public.x402_submissions,public.x402_evidence_objects,public.x402_manifests,public.x402_reviewers,public.x402_appraisals,public.x402_settlement_observations,public.x402_listings from anon,authenticated;
grant select on public.x402_submissions,public.x402_evidence_objects,public.x402_manifests,public.x402_appraisals,public.x402_settlement_observations to authenticated;
grant select on public.x402_listings to anon,authenticated;
),
  observed_at timestamptz not null default now(),
  primary key(chain_id,transaction_hash),
  unique(chain_id,payment_request_id)
);

create table if not exists public.x402_listings (
  submission_id uuid primary key references public.x402_submissions(submission_id) on delete restrict,
  manifest_digest char(64) not null references public.x402_manifests(manifest_digest),
  status text not null check (status in ('pending','published','suspended')),
  published_by uuid references public.x402_reviewers(user_id),
  published_at timestamptz
);

create or replace function public.x402_listing_requires_independent_approval()
returns trigger language plpgsql as $$
begin
  if new.status='published' then
    if new.published_by is null or new.published_by = (select owner_id from public.x402_submissions where submission_id=new.submission_id) then
      raise exception 'independent_reviewer_required';
    end if;
    if not exists (
      select 1 from public.x402_appraisals a
      join public.x402_reviewers r on r.user_id=a.reviewer_id and r.active
      join public.x402_manifests m on m.submission_id=a.submission_id and m.manifest_digest=a.manifest_digest
      where a.submission_id=new.submission_id and a.manifest_digest=new.manifest_digest
        and a.reviewer_id=new.published_by and a.decision='approve' and a.independence_attested
        and m.manifest_json->>'status'='verified_eligible'
        and m.signature_json is not null
        and m.signature_json->>'algorithm'='Ed25519'
        and nullif(m.signature_json->>'value','') is not null
    ) then raise exception 'approval_for_exact_manifest_required'; end if;
    new.published_at=coalesce(new.published_at,now());
  end if;
  return new;
end $$;

drop trigger if exists x402_listing_approval_guard on public.x402_listings;
create trigger x402_listing_approval_guard before insert or update on public.x402_listings
for each row execute function public.x402_listing_requires_independent_approval();

alter table public.x402_submissions enable row level security;
alter table public.x402_evidence_objects enable row level security;
alter table public.x402_manifests enable row level security;
alter table public.x402_reviewers enable row level security;
alter table public.x402_appraisals enable row level security;
alter table public.x402_settlement_observations enable row level security;
alter table public.x402_listings enable row level security;

create policy x402_submission_owner_read on public.x402_submissions for select to authenticated using(owner_id=auth.uid());
create policy x402_evidence_owner_read on public.x402_evidence_objects for select to authenticated using(exists(select 1 from public.x402_submissions s where s.submission_id=x402_evidence_objects.submission_id and s.owner_id=auth.uid()));
create policy x402_manifest_owner_read on public.x402_manifests for select to authenticated using(exists(select 1 from public.x402_submissions s where s.submission_id=x402_manifests.submission_id and s.owner_id=auth.uid()));
create policy x402_reviewer_self_read on public.x402_reviewers for select to authenticated using(user_id=auth.uid());
create policy x402_appraisal_owner_or_reviewer_read on public.x402_appraisals for select to authenticated using(reviewer_id=auth.uid() or exists(select 1 from public.x402_submissions s where s.submission_id=x402_appraisals.submission_id and s.owner_id=auth.uid()));
create policy x402_listing_public_read on public.x402_listings for select to anon,authenticated using(status='published');
create policy x402_settlement_owner_read on public.x402_settlement_observations for select to authenticated using(exists(select 1 from public.x402_submissions s where s.submission_id=x402_settlement_observations.submission_id and s.owner_id=auth.uid()));

-- Writes are intentionally restricted to the trusted backend/service role. Never ship its key to a client.
revoke all on public.x402_submissions,public.x402_evidence_objects,public.x402_manifests,public.x402_reviewers,public.x402_appraisals,public.x402_settlement_observations,public.x402_listings from anon,authenticated;
grant select on public.x402_submissions,public.x402_evidence_objects,public.x402_manifests,public.x402_appraisals,public.x402_settlement_observations to authenticated;
grant select on public.x402_listings to anon,authenticated;
),
  payment_request_id text not null,
  submission_id uuid not null references public.x402_submissions(submission_id) on delete restrict,
  receipt_sha256 char(64) not null check (receipt_sha256 ~ '^[0-9a-fA-F]{64}$'),
  observed_at timestamptz not null default now(),
  primary key(chain_id,transaction_hash),
  unique(chain_id,payment_request_id)
);

create table if not exists public.x402_listings (
  submission_id uuid primary key references public.x402_submissions(submission_id) on delete restrict,
  manifest_digest char(64) not null references public.x402_manifests(manifest_digest),
  status text not null check (status in ('pending','published','suspended')),
  published_by uuid references public.x402_reviewers(user_id),
  published_at timestamptz
);

create or replace function public.x402_listing_requires_independent_approval()
returns trigger language plpgsql as $$
begin
  if new.status='published' then
    if new.published_by is null or new.published_by = (select owner_id from public.x402_submissions where submission_id=new.submission_id) then
      raise exception 'independent_reviewer_required';
    end if;
    if not exists (
      select 1 from public.x402_appraisals a
      join public.x402_reviewers r on r.user_id=a.reviewer_id and r.active
      join public.x402_manifests m on m.submission_id=a.submission_id and m.manifest_digest=a.manifest_digest
      where a.submission_id=new.submission_id and a.manifest_digest=new.manifest_digest
        and a.reviewer_id=new.published_by and a.decision='approve' and a.independence_attested
        and m.manifest_json->>'status'='verified_eligible'
        and m.signature_json is not null
        and m.signature_json->>'algorithm'='Ed25519'
        and nullif(m.signature_json->>'value','') is not null
    ) then raise exception 'approval_for_exact_manifest_required'; end if;
    new.published_at=coalesce(new.published_at,now());
  end if;
  return new;
end $$;

drop trigger if exists x402_listing_approval_guard on public.x402_listings;
create trigger x402_listing_approval_guard before insert or update on public.x402_listings
for each row execute function public.x402_listing_requires_independent_approval();

alter table public.x402_submissions enable row level security;
alter table public.x402_evidence_objects enable row level security;
alter table public.x402_manifests enable row level security;
alter table public.x402_reviewers enable row level security;
alter table public.x402_appraisals enable row level security;
alter table public.x402_settlement_observations enable row level security;
alter table public.x402_listings enable row level security;

create policy x402_submission_owner_read on public.x402_submissions for select to authenticated using(owner_id=auth.uid());
create policy x402_evidence_owner_read on public.x402_evidence_objects for select to authenticated using(exists(select 1 from public.x402_submissions s where s.submission_id=x402_evidence_objects.submission_id and s.owner_id=auth.uid()));
create policy x402_manifest_owner_read on public.x402_manifests for select to authenticated using(exists(select 1 from public.x402_submissions s where s.submission_id=x402_manifests.submission_id and s.owner_id=auth.uid()));
create policy x402_reviewer_self_read on public.x402_reviewers for select to authenticated using(user_id=auth.uid());
create policy x402_appraisal_owner_or_reviewer_read on public.x402_appraisals for select to authenticated using(reviewer_id=auth.uid() or exists(select 1 from public.x402_submissions s where s.submission_id=x402_appraisals.submission_id and s.owner_id=auth.uid()));
create policy x402_listing_public_read on public.x402_listings for select to anon,authenticated using(status='published');
create policy x402_settlement_owner_read on public.x402_settlement_observations for select to authenticated using(exists(select 1 from public.x402_submissions s where s.submission_id=x402_settlement_observations.submission_id and s.owner_id=auth.uid()));

-- Writes are intentionally restricted to the trusted backend/service role. Never ship its key to a client.
revoke all on public.x402_submissions,public.x402_evidence_objects,public.x402_manifests,public.x402_reviewers,public.x402_appraisals,public.x402_settlement_observations,public.x402_listings from anon,authenticated;
grant select on public.x402_submissions,public.x402_evidence_objects,public.x402_manifests,public.x402_appraisals,public.x402_settlement_observations to authenticated;
grant select on public.x402_listings to anon,authenticated;
