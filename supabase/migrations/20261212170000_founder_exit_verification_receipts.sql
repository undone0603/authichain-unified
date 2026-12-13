-- Independent verification is a separate signed event, never executor input.
-- This migration is additive and has not been applied by this patch.
-- Refuse to replace the stronger atomic AgentZ trigger if this migration is
-- accidentally replayed after the authorization migration.
DO $$
BEGIN
  IF to_regprocedure('agentz_authz.authorize_action_once(text,text,text,text,text,timestamptz,bigint,text,text,text,text)') IS NOT NULL
     OR to_regprocedure('agentz_authz.authorize_action_once(text,text,text,text,text,timestamptz,bigint,text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'migration_order_conflict: founder-exit verification must precede AgentZ atomic authorization';
  END IF;
END;
$$;

alter table public.founder_exit_actions
  add column if not exists output_evidence_hashes jsonb not null default '[]'::jsonb,
  add column if not exists verification_receipt jsonb;

-- Downgrade legacy verified flags lacking a distinct signed receipt and
-- preserve the correction in the append-only history.
update public.founder_exit_actions
set verification_status = 'observed_unverified',
    result_independently_verified = false,
    history = history || jsonb_build_array(jsonb_build_object(
      'at', now(), 'from', state, 'to', state,
      'actor', 'ledger-verification-migration',
      'reason', 'legacy verification flag had no independently signed receipt; downgraded'
    ))
where verification_receipt is null
  and (result_independently_verified = true or verification_status = 'verified');

alter table public.founder_exit_actions
  add constraint founder_exit_actions_output_hashes_array_check
    check (jsonb_typeof(output_evidence_hashes) = 'array'),
  add constraint founder_exit_actions_verification_receipt_check
    check (
      (result_independently_verified = (verification_receipt is not null))
      and (result_independently_verified = (verification_status = 'verified'))
      and (verification_receipt is null or jsonb_typeof(verification_receipt) = 'object')
    );

-- Once recorded, a signed verifier receipt is immutable.
create or replace function public.founder_exit_actions_guard()
returns trigger
language plpgsql
as $$
declare
  i integer;
begin
  if tg_op = 'DELETE' then
    raise exception 'delete_forbidden' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' then
    if new.action_id is distinct from old.action_id
       or new.idempotency_key is distinct from old.idempotency_key then
      raise exception 'identity_immutable' using errcode = '23514';
    end if;
    if old.verification_receipt is not null
       and new.verification_receipt is distinct from old.verification_receipt then
      raise exception 'verification_receipt_immutable' using errcode = '23514';
    end if;
    if jsonb_typeof(new.history) <> 'array'
       or jsonb_typeof(old.history) <> 'array' then
      raise exception 'history_must_be_array' using errcode = '23514';
    end if;
    if jsonb_array_length(new.history) < jsonb_array_length(old.history) then
      raise exception 'history_shortened' using errcode = '23514';
    end if;
    for i in 0 .. jsonb_array_length(old.history) - 1 loop
      if (new.history -> i) is distinct from (old.history -> i) then
        raise exception 'history_rewritten' using errcode = '23514';
      end if;
    end loop;
  end if;
  return new;
end;
$$;
