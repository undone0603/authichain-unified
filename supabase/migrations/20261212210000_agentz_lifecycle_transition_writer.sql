-- Make AgentZ lifecycle state/history transitions attributable to the
-- dedicated replay runtime database login. Supabase service_role and every
-- other database session must use this narrow RPC instead of direct updates.
--
-- Apply only after 20261212190000_agentz_atomic_action_authorization.sql.
-- This migration has not been applied to production.

-- The previous migration removed its temporary SET grant after installing
-- the base objects. Reacquire it for this ordered migration, then revoke it.
GRANT authichain_replay_owner TO postgres WITH SET TRUE, INHERIT FALSE;
SET ROLE authichain_replay_owner;

CREATE OR REPLACE FUNCTION agentz_authz.guard_agentz_lifecycle_writer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, agentz_authz
AS $$
BEGIN
  -- No non-runtime session may mutate any AgentZ row field. This includes
  -- lifecycle timestamps, leases, retry counters and error metadata, not
  -- only state/history. Non-AgentZ webhook rows remain on their existing path.
  IF (OLD.agent_id = 'agentz-runtime' OR NEW.agent_id = 'agentz-runtime')
     AND session_user <> 'authichain_replay_runtime' THEN
    RAISE EXCEPTION 'agentz_lifecycle_writer_required'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION agentz_authz.guard_agentz_lifecycle_writer()
  OWNER TO authichain_replay_owner;
REVOKE ALL ON FUNCTION agentz_authz.guard_agentz_lifecycle_writer()
  FROM PUBLIC, service_role;
-- Trigger DDL is performed by postgres, the owner of founder_exit_actions.
GRANT EXECUTE ON FUNCTION agentz_authz.guard_agentz_lifecycle_writer()
  TO postgres;
GRANT USAGE ON SCHEMA agentz_authz TO postgres;
RESET ROLE;

DROP TRIGGER IF EXISTS founder_exit_agentz_lifecycle_writer_guard
  ON public.founder_exit_actions;
CREATE TRIGGER founder_exit_agentz_lifecycle_writer_guard
  BEFORE UPDATE ON public.founder_exit_actions
  FOR EACH ROW
  EXECUTE FUNCTION agentz_authz.guard_agentz_lifecycle_writer();

SET ROLE authichain_replay_owner;
REVOKE EXECUTE ON FUNCTION agentz_authz.guard_agentz_lifecycle_writer()
  FROM postgres;
REVOKE USAGE ON SCHEMA agentz_authz FROM postgres;

CREATE OR REPLACE FUNCTION agentz_authz.transition_action(
  p_action_id text,
  p_expected_state text,
  p_next_state text,
  p_reason text,
  p_transition_capability_sha256 text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, agentz_authz
AS $$
DECLARE
  current_state text;
  current_agent_id text;
  current_delegation_chain jsonb;
  current_delegation_id text;
  current_verification_status text;
  current_verification_receipt jsonb;
  current_independent boolean;
  allowed boolean := false;
  now_at timestamptz := clock_timestamp();
  changed integer;
BEGIN
  IF session_user <> 'authichain_replay_runtime' THEN
    RAISE EXCEPTION 'runtime database login required'
      USING ERRCODE = '42501';
  END IF;

  IF p_action_id IS NULL OR p_action_id !~ '^agentz:[0-9a-f]{64}$'
     OR p_expected_state IS NULL OR p_next_state IS NULL
     OR p_reason IS NULL OR length(btrim(p_reason)) < 1
     OR length(p_reason) > 512
     OR p_transition_capability_sha256 IS NULL
     OR p_transition_capability_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'lifecycle transition fields invalid'
      USING ERRCODE = '22023';
  END IF;

  -- Match authorization/revocation lock ordering: revocation publication
  -- cannot overtake an in-flight lifecycle transition.
  IF NOT EXISTS (
    SELECT 1 FROM agentz_authz.claims
     WHERE action_id = p_action_id
       AND transition_capability_sha256 = p_transition_capability_sha256
  ) THEN
    RAISE EXCEPTION 'action-scoped transition capability invalid'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM agentz_authz.control_state
   WHERE singleton = true
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'revocation control state missing'
      USING ERRCODE = '42501';
  END IF;

  SELECT state, agent_id, delegation_chain, verification_status,
         verification_receipt, result_independently_verified
    INTO current_state, current_agent_id, current_delegation_chain,
         current_verification_status, current_verification_receipt,
         current_independent
    FROM public.founder_exit_actions
   WHERE action_id = p_action_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'AgentZ action not found' USING ERRCODE = 'P0002';
  END IF;
  IF current_agent_id <> 'agentz-runtime' THEN
    RAISE EXCEPTION 'AgentZ action identity required' USING ERRCODE = '42501';
  END IF;
  IF current_state IS DISTINCT FROM p_expected_state THEN
    RAISE EXCEPTION 'lifecycle expected-state conflict' USING ERRCODE = '40001';
  END IF;
  IF jsonb_typeof(current_delegation_chain) <> 'array'
     OR jsonb_array_length(current_delegation_chain) < 2 THEN
    RAISE EXCEPTION 'AgentZ delegation binding missing' USING ERRCODE = '42501';
  END IF;
  current_delegation_id := current_delegation_chain ->> 0;
  IF current_delegation_id IS NULL
     OR current_delegation_id !~ '^[A-Za-z0-9._:-]{8,160}$' THEN
    RAISE EXCEPTION 'AgentZ delegation identifier malformed' USING ERRCODE = '42501';
  END IF;

  IF p_next_state NOT IN ('blocked','cancelled','denied')
     AND EXISTS (
       SELECT 1 FROM agentz_authz.revoked_delegations
        WHERE delegation_id = current_delegation_id
     ) THEN
    RAISE EXCEPTION 'delegation revoked before lifecycle transition'
      USING ERRCODE = '42501';
  END IF;

  allowed := CASE current_state
    WHEN 'authorized' THEN p_next_state IN ('running','blocked','cancelled','denied','reconciliation_required')
    WHEN 'running' THEN p_next_state IN ('awaiting_external_result','succeeded','retryable_failure','permanent_failure','reconciliation_required','blocked')
    WHEN 'awaiting_external_result' THEN p_next_state IN ('succeeded','retryable_failure','permanent_failure','reconciliation_required')
    WHEN 'retryable_failure' THEN p_next_state IN ('permanent_failure','blocked','reconciliation_required')
    WHEN 'reconciliation_required' THEN p_next_state IN ('succeeded','permanent_failure','blocked')
    WHEN 'blocked' THEN p_next_state IN ('cancelled','denied')
    ELSE false
  END;
  IF NOT allowed THEN
    RAISE EXCEPTION 'lifecycle transition not permitted'
      USING ERRCODE = '22023';
  END IF;

  IF p_next_state = 'succeeded'
     AND (current_verification_receipt IS NULL
          OR current_independent IS DISTINCT FROM true
          OR current_verification_status <> 'verified') THEN
    RAISE EXCEPTION 'AgentZ success requires independent verification'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.founder_exit_actions
     SET state = p_next_state,
         updated_at = now_at,
         history = history || jsonb_build_array(jsonb_build_object(
           'at', now_at,
           'from', current_state,
           'to', p_next_state,
           'actor', 'agentz-runtime-transition-writer',
           'reason', btrim(p_reason)
         ))
   WHERE action_id = p_action_id
     AND state = p_expected_state;
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 1 THEN
    RAISE EXCEPTION 'lifecycle compare-and-swap failed'
      USING ERRCODE = '40001';
  END IF;
  RETURN true;
END;
$$;

DROP FUNCTION IF EXISTS agentz_authz.transition_action(text,text,text,text);
ALTER FUNCTION agentz_authz.transition_action(text,text,text,text,text)
  OWNER TO authichain_replay_owner;
REVOKE ALL ON FUNCTION agentz_authz.transition_action(text,text,text,text,text)
  FROM PUBLIC, service_role, authichain_replay_admin;
DO $anon_revoke$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION agentz_authz.transition_action(text,text,text,text,text) FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION agentz_authz.transition_action(text,text,text,text,text) FROM authenticated';
  END IF;
END;
$anon_revoke$;
GRANT EXECUTE ON FUNCTION agentz_authz.transition_action(text,text,text,text,text)
  TO authichain_replay_runtime;
RESET ROLE;
REVOKE authichain_replay_owner FROM postgres;
