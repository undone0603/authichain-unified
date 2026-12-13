-- Atomically consume an owner-signed delegation and authorize its action.
-- Depends on 20261212170000_founder_exit_verification_receipts.sql; apply that ledger correction first.
-- Broker DATABASE_URL and ADMIN_DATABASE_URL MUST point to this same database. Not applied.
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authichain_replay_owner') THEN CREATE ROLE authichain_replay_owner NOLOGIN NOINHERIT; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authichain_replay_runtime') THEN CREATE ROLE authichain_replay_runtime LOGIN NOINHERIT; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authichain_replay_admin') THEN CREATE ROLE authichain_replay_admin LOGIN NOINHERIT; END IF;
END $$;
-- CREATEROLE on hosted Supabase cannot change a role's SUPERUSER bit.
-- CREATE ROLE defaults every privilege attribute below to false; verify
-- existing roles are still least-privileged, then set only LOGIN/INHERIT.
DO $$ BEGIN
 IF EXISTS (
  SELECT 1 FROM pg_roles
  WHERE rolname IN ('authichain_replay_owner','authichain_replay_runtime','authichain_replay_admin')
    AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
 ) THEN
  RAISE EXCEPTION 'replay roles must not carry elevated PostgreSQL role attributes';
 END IF;
END $$;
ALTER ROLE authichain_replay_owner NOLOGIN NOINHERIT;
ALTER ROLE authichain_replay_runtime LOGIN NOINHERIT;
ALTER ROLE authichain_replay_admin LOGIN NOINHERIT;
DO $$
DECLARE runtime_oid oid := (SELECT oid FROM pg_roles WHERE rolname='authichain_replay_runtime');
        owner_oid oid := (SELECT oid FROM pg_roles WHERE rolname='authichain_replay_owner');
        admin_oid oid := (SELECT oid FROM pg_roles WHERE rolname='authichain_replay_admin');
        service_oid oid := (SELECT oid FROM pg_roles WHERE rolname='service_role');
        postgres_oid oid := (SELECT oid FROM pg_roles WHERE rolname='postgres');
        authenticator_oid oid := (SELECT oid FROM pg_roles WHERE rolname='authenticator');
        supabase_admin_oid oid := (SELECT oid FROM pg_roles WHERE rolname='supabase_admin');
        service_super boolean; service_createrole boolean; service_createdb boolean; service_replication boolean;
        actions_owner oid; public_schema_owner oid;
BEGIN
 IF service_oid IS NULL THEN RAISE EXCEPTION 'Supabase service_role is required for privilege hardening'; END IF;
 SELECT rolsuper,rolcreaterole,rolcreatedb,rolreplication INTO service_super,service_createrole,service_createdb,service_replication FROM pg_roles WHERE oid=service_oid;
 IF service_super OR service_createrole OR service_createdb OR service_replication THEN RAISE EXCEPTION 'service_role has excessive role-level authority'; END IF;
 -- Permit only Supabase-managed authenticator->service_role and
 -- postgres->service_role edges; reject all other memberships touching it.
 IF supabase_admin_oid IS NULL OR postgres_oid IS NULL OR authenticator_oid IS NULL THEN
  RAISE EXCEPTION 'required Supabase-managed role identities are missing';
 END IF;
 IF EXISTS (
  SELECT 1 FROM pg_auth_members m
  WHERE (m.member=service_oid OR m.roleid=service_oid)
    AND NOT (m.roleid=service_oid AND m.member=authenticator_oid
      AND m.grantor=supabase_admin_oid AND m.set_option
      AND NOT m.inherit_option AND NOT m.admin_option)
    AND NOT (m.roleid=service_oid AND m.member=postgres_oid
      AND m.grantor=supabase_admin_oid AND m.admin_option
      AND m.inherit_option AND m.set_option)
 ) THEN RAISE EXCEPTION 'service_role has an unmanaged role membership'; END IF;
 IF to_regclass('public.founder_exit_actions') IS NULL THEN RAISE EXCEPTION 'founder_exit_actions missing'; END IF;
 SELECT relowner INTO actions_owner FROM pg_class WHERE oid='public.founder_exit_actions'::regclass;
 SELECT nspowner INTO public_schema_owner FROM pg_namespace WHERE nspname='public';
 IF public_schema_owner=service_oid THEN RAISE EXCEPTION 'service_role must not own the public schema'; END IF;
 IF actions_owner=service_oid OR EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid=actions_owner AND member=service_oid) THEN RAISE EXCEPTION 'service_role must not own or inherit ownership of founder_exit_actions'; END IF;
 -- Permit only Supabase PG16+ bootstrap ADMIN edges from postgres.
 IF EXISTS (
  SELECT 1 FROM pg_auth_members m
  WHERE (m.roleid IN (owner_oid,runtime_oid,admin_oid)
      OR m.member IN (owner_oid,runtime_oid,admin_oid))
    AND NOT (m.roleid IN (owner_oid,runtime_oid,admin_oid)
      AND m.member=postgres_oid AND m.grantor=supabase_admin_oid
      AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option)
 ) THEN RAISE EXCEPTION 'replay roles have an unmanaged role membership'; END IF;

END $$;
CREATE SCHEMA IF NOT EXISTS agentz_authz;
REVOKE ALL ON SCHEMA agentz_authz FROM PUBLIC,service_role,authichain_replay_runtime,authichain_replay_admin;
CREATE TABLE IF NOT EXISTS agentz_authz.control_state (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 revocation_sequence bigint NOT NULL CHECK(revocation_sequence>=0),
 snapshot_sha256 text NOT NULL CHECK(snapshot_sha256 ~ '^[0-9a-f]{64}$'),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO agentz_authz.control_state(singleton,revocation_sequence,snapshot_sha256)
VALUES(true,0,repeat('0',64)) ON CONFLICT(singleton) DO NOTHING;
CREATE TABLE IF NOT EXISTS agentz_authz.revoked_delegations (
 delegation_id text PRIMARY KEY, revoked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 revocation_sequence bigint NOT NULL CHECK(revocation_sequence>0)
);
ALTER TABLE public.founder_exit_actions
 ADD COLUMN IF NOT EXISTS output_evidence_hashes jsonb NOT NULL DEFAULT '[]'::jsonb,
 ADD COLUMN IF NOT EXISTS verification_receipt jsonb;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.founder_exit_actions'::regclass AND contype='c'
  AND pg_get_constraintdef(oid) ILIKE '%output_evidence_hashes%' AND pg_get_constraintdef(oid) ILIKE '%jsonb_typeof%')
  OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.founder_exit_actions'::regclass AND contype='c'
  AND pg_get_constraintdef(oid) ILIKE '%verification_receipt%' AND pg_get_constraintdef(oid) ILIKE '%result_independently_verified%'
  AND pg_get_constraintdef(oid) ILIKE '%verification_status%') THEN
  RAISE EXCEPTION 'ledger verification-receipt migration must be applied before AgentZ atomic authorization';
 END IF;
END $$;
-- Row DELETE is trigger-blocked; also remove TRUNCATE/trigger-creation paths
-- that would bypass row triggers or replace the enforcement boundary.
REVOKE DELETE,TRUNCATE,TRIGGER,REFERENCES ON public.founder_exit_actions FROM PUBLIC,service_role;
REVOKE CREATE ON SCHEMA public FROM service_role;
DO $$ BEGIN
 IF has_table_privilege('service_role','public.founder_exit_actions','DELETE')
  OR has_table_privilege('service_role','public.founder_exit_actions','TRUNCATE')
  OR has_table_privilege('service_role','public.founder_exit_actions','TRIGGER')
  OR has_schema_privilege('service_role','public','CREATE') THEN
  RAISE EXCEPTION 'service_role retains a trigger or destructive privilege on founder_exit_actions';
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS agentz_authz.claims (
 delegation_id text PRIMARY KEY, request_id text NOT NULL, action_scope text NOT NULL,
 source_sha text NOT NULL CHECK(source_sha ~ '^[0-9a-f]{40}$'),
 delegation_sha256 text NOT NULL CHECK(delegation_sha256 ~ '^[0-9a-f]{64}$'),
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[0-9a-f]{64}$'),
 transition_capability_sha256 text NOT NULL CHECK(transition_capability_sha256 ~ '^[0-9a-f]{64}$'),
 expires_at timestamptz NOT NULL, action_id text NOT NULL,
 claimed_txid bigint NOT NULL, claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(action_scope,request_id), CONSTRAINT agentz_claims_action_unique UNIQUE(action_id),
 CONSTRAINT agentz_claims_transition_capability_unique UNIQUE(transition_capability_sha256),
 CHECK(request_id ~ '^[A-Za-z0-9._:-]{8,160}$'),
 CHECK(length(action_scope) BETWEEN 8 AND 192),
 CHECK(action_id ~ '^agentz:[0-9a-f]{64}$')
);
ALTER TABLE agentz_authz.claims ADD COLUMN IF NOT EXISTS action_id text;
ALTER TABLE agentz_authz.claims ADD COLUMN IF NOT EXISTS claimed_txid bigint;
ALTER TABLE agentz_authz.claims ADD COLUMN IF NOT EXISTS request_sha256 text;
ALTER TABLE agentz_authz.claims ADD COLUMN IF NOT EXISTS transition_capability_sha256 text;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM agentz_authz.claims WHERE action_id IS NULL OR claimed_txid IS NULL OR request_sha256 IS NULL
  OR transition_capability_sha256 IS NULL) THEN
  RAISE EXCEPTION 'legacy replay claims require explicit reconciliation before atomic migration';
 END IF;
END $$;
ALTER TABLE agentz_authz.claims ALTER COLUMN action_id SET NOT NULL;
ALTER TABLE agentz_authz.claims ALTER COLUMN claimed_txid SET NOT NULL;
ALTER TABLE agentz_authz.claims ALTER COLUMN request_sha256 SET NOT NULL;
ALTER TABLE agentz_authz.claims ALTER COLUMN transition_capability_sha256 SET NOT NULL;
DO $agentz$ BEGIN
 IF EXISTS (
  SELECT 1 FROM agentz_authz.claims
  GROUP BY transition_capability_sha256 HAVING count(*)>1
 ) THEN
  RAISE EXCEPTION 'duplicate transition capability digests require explicit reconciliation';
 END IF;
 IF NOT EXISTS (
  SELECT 1 FROM pg_constraint
  WHERE conname='agentz_claims_transition_capability_unique'
    AND conrelid='agentz_authz.claims'::regclass
 ) THEN
  ALTER TABLE agentz_authz.claims
   ADD CONSTRAINT agentz_claims_transition_capability_unique
   UNIQUE(transition_capability_sha256);
 END IF;
END $agentz$;
DO $agentz_fk$ BEGIN
 ALTER TABLE agentz_authz.claims DROP CONSTRAINT IF EXISTS agentz_claims_action_fk;
 ALTER TABLE agentz_authz.claims ADD CONSTRAINT agentz_claims_action_fk
  FOREIGN KEY(action_id) REFERENCES public.founder_exit_actions(action_id) DEFERRABLE INITIALLY DEFERRED;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='agentz_claims_action_unique' AND conrelid='agentz_authz.claims'::regclass) THEN
  ALTER TABLE agentz_authz.claims ADD CONSTRAINT agentz_claims_action_unique UNIQUE(action_id);
 END IF;
END $agentz_fk$;
CREATE OR REPLACE FUNCTION agentz_authz.authorize_action_once(
 p_delegation_id text,p_request_id text,p_action_scope text,p_source_sha text,
 p_delegation_sha256 text,p_expires_at timestamptz,
 p_expected_revocation_sequence bigint,p_expected_revocation_sha256 text,p_action_id text,
 p_request_sha256 text,p_transition_capability_sha256 text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,agentz_authz AS $$
DECLARE current_sequence bigint; current_snapshot text; changed integer; now_at timestamptz;
BEGIN
 IF session_user<>'authichain_replay_runtime' THEN RAISE EXCEPTION 'runtime database login required' USING ERRCODE='42501'; END IF;
 SELECT revocation_sequence,snapshot_sha256 INTO current_sequence,current_snapshot
 FROM agentz_authz.control_state WHERE singleton=true FOR SHARE;
 now_at:=clock_timestamp();
 IF current_sequence IS NULL OR p_expected_revocation_sequence IS NULL OR p_expected_revocation_sha256 IS NULL
  OR current_sequence<>p_expected_revocation_sequence OR current_snapshot<>p_expected_revocation_sha256 OR p_expected_revocation_sha256 !~ '^[0-9a-f]{64}$' THEN
  RAISE EXCEPTION 'stale revocation sequence' USING ERRCODE='42501';
 END IF;
 IF p_delegation_id IS NULL OR p_request_id IS NULL OR p_action_scope IS NULL
  OR p_source_sha IS NULL OR p_delegation_sha256 IS NULL OR p_expires_at IS NULL OR p_action_id IS NULL
  OR p_request_sha256 IS NULL OR p_transition_capability_sha256 IS NULL
  OR p_delegation_id !~ '^[A-Za-z0-9._:-]{8,160}$'
  OR p_request_id !~ '^[A-Za-z0-9._:-]{8,160}$'
  OR p_action_scope !~ '^[A-Za-z0-9._:/-]{8,192}$'
  OR p_source_sha !~ '^[0-9a-f]{40}$' OR p_delegation_sha256 !~ '^[0-9a-f]{64}$'
  OR p_action_id !~ '^agentz:[0-9a-f]{64}$'
  OR p_request_sha256 !~ '^[0-9a-f]{64}$'
  OR p_transition_capability_sha256 !~ '^[0-9a-f]{64}$'
  OR p_expires_at<=now_at OR p_expires_at>now_at+interval '1 hour' THEN
  RAISE EXCEPTION 'invalid delegation claim fields' USING ERRCODE='22023';
 END IF;
 IF EXISTS(SELECT 1 FROM agentz_authz.revoked_delegations WHERE delegation_id=p_delegation_id) THEN
  RAISE EXCEPTION 'delegation revoked' USING ERRCODE='42501';
 END IF;
 INSERT INTO agentz_authz.claims(delegation_id,request_id,action_scope,source_sha,
  delegation_sha256,request_sha256,transition_capability_sha256,expires_at,action_id,claimed_txid)
 VALUES(p_delegation_id,p_request_id,p_action_scope,p_source_sha,
  p_delegation_sha256,p_request_sha256,p_transition_capability_sha256,p_expires_at,p_action_id,txid_current());
 INSERT INTO public.founder_exit_actions(
  action_id,idempotency_key,action_type,agent_id,agent_identity_version,
  delegation_chain,created_at,updated_at,state,authorization_decision,policy_version,
  input_evidence_refs,economic_event_refs,retry_count,measurement_definition,
  verification_status,correlation_id,request_submitted,request_accepted,
  external_completed,result_independently_verified,result_reconciled,history
 ) VALUES(
  p_action_id,'agentz-owner-delegation:'||p_delegation_id,p_action_scope,
  'agentz-runtime',p_source_sha,
  jsonb_build_array(p_delegation_id,'sha256:'||p_delegation_sha256),
  now_at,now_at,'queued','awaiting_approval','agentz-owner-delegation-v1',
  jsonb_build_array('owner-delegation-sha256:'||p_delegation_sha256,
                    'request-sha256:'||p_request_sha256,'revocation-snapshot-sha256:'||p_expected_revocation_sha256),
  '[]'::jsonb,0,'owner-signed one-shot delegation must be consumed before execution',
  'unknown',p_request_id,false,false,false,false,false,
  jsonb_build_array(jsonb_build_object('at',now_at,'from',NULL,'to','queued',
   'actor','agentz-replay-broker','reason','action registered pending owner authorization'))
 );
 UPDATE public.founder_exit_actions SET state='authorized',authorization_decision='permitted',
  updated_at=clock_timestamp(),history=history||jsonb_build_array(jsonb_build_object(
   'at',clock_timestamp(),'from','queued','to','authorized','actor','agentz-replay-broker',
   'reason','owner-signed one-shot delegation consumed atomically'))
 WHERE action_id=p_action_id AND state='queued' AND authorization_decision='awaiting_approval';
 GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed<>1 THEN RAISE EXCEPTION 'atomic action authorization transition failed' USING ERRCODE='40001'; END IF;
 RETURN true;
END $$;
CREATE OR REPLACE FUNCTION agentz_authz.publish_revocations(
 p_expected_sequence bigint,p_new_sequence bigint,p_snapshot_sha256 text,p_revoked_ids text[]
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,agentz_authz AS $$
DECLARE current_sequence bigint; current_snapshot text; bootstrap boolean:=false; item text;
BEGIN
 IF session_user<>'authichain_replay_admin' THEN RAISE EXCEPTION 'admin database login required' USING ERRCODE='42501'; END IF;
 SELECT revocation_sequence,snapshot_sha256 INTO current_sequence,current_snapshot
 FROM agentz_authz.control_state WHERE singleton=true FOR UPDATE;
 IF current_sequence IS NULL OR p_expected_sequence IS NULL OR p_new_sequence IS NULL
  OR p_snapshot_sha256 IS NULL OR p_snapshot_sha256 !~ '^[0-9a-f]{64}$' OR p_revoked_ids IS NULL THEN
  RAISE EXCEPTION 'revocation sequence or snapshot invalid' USING ERRCODE='22023';
 END IF;
 bootstrap := current_sequence=0 AND current_snapshot=repeat('0',64)
  AND p_expected_sequence=0 AND p_new_sequence>=0
  AND NOT EXISTS(SELECT 1 FROM agentz_authz.claims)
  AND NOT EXISTS(SELECT 1 FROM agentz_authz.revoked_delegations);
 IF p_new_sequence=0 AND cardinality(p_revoked_ids)<>0 THEN RAISE EXCEPTION 'sequence zero must be an empty revocation snapshot' USING ERRCODE='22023'; END IF;
 IF NOT bootstrap AND (current_sequence<>p_expected_sequence OR p_new_sequence<>current_sequence+1) THEN
  RAISE EXCEPTION 'revocation sequence or snapshot invalid' USING ERRCODE='22023';
 END IF;
 FOREACH item IN ARRAY p_revoked_ids LOOP
  IF item !~ '^[A-Za-z0-9._:-]{8,160}$' THEN RAISE EXCEPTION 'invalid revoked delegation identifier' USING ERRCODE='22023'; END IF;
  INSERT INTO agentz_authz.revoked_delegations(delegation_id,revocation_sequence)
  VALUES(item,p_new_sequence) ON CONFLICT(delegation_id) DO NOTHING;
 END LOOP;
 UPDATE agentz_authz.control_state SET revocation_sequence=p_new_sequence,
  snapshot_sha256=p_snapshot_sha256,updated_at=clock_timestamp() WHERE singleton=true;
END $$;

CREATE OR REPLACE FUNCTION public.founder_exit_actions_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,agentz_authz AS $$
DECLARE i integer; allowed boolean:=false; claim_in_tx boolean:=false;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'delete_forbidden' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.agent_id='agentz-runtime' THEN
   SELECT EXISTS(SELECT 1 FROM agentz_authz.claims c WHERE c.action_id=NEW.action_id AND c.claimed_txid=txid_current()) INTO claim_in_tx;
  END IF;
  IF NEW.agent_id='agentz-runtime' AND (NOT claim_in_tx OR NEW.state<>'queued' OR NEW.authorization_decision<>'awaiting_approval'
   OR NEW.verification_status<>'unknown' OR NEW.verification_receipt IS NOT NULL
   OR NEW.result_independently_verified IS NOT FALSE OR NEW.result_reconciled IS NOT FALSE
   OR NEW.external_completed IS NOT FALSE OR NEW.request_submitted IS NOT FALSE OR NEW.request_accepted IS NOT FALSE
   OR NEW.measurement_result IS NOT NULL
   OR jsonb_typeof(NEW.output_evidence_refs)<>'array' OR jsonb_array_length(NEW.output_evidence_refs)<>0
   OR jsonb_typeof(NEW.output_evidence_hashes)<>'array' OR jsonb_array_length(NEW.output_evidence_hashes)<>0
   OR jsonb_typeof(NEW.economic_event_refs)<>'array' OR jsonb_array_length(NEW.economic_event_refs)<>0
   OR jsonb_typeof(NEW.history)<>'array' OR jsonb_array_length(NEW.history)<>1
   OR NEW.history->0->>'to'<>'queued' OR NEW.history->0->>'actor'<>'agentz-replay-broker') THEN
   RAISE EXCEPTION 'agentz_action_must_begin_queued' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.action_id IS DISTINCT FROM OLD.action_id OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key THEN
   RAISE EXCEPTION 'identity_immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.agent_id='agentz-runtime' OR NEW.agent_id='agentz-runtime' THEN
   IF NEW.agent_id IS DISTINCT FROM OLD.agent_id OR NEW.action_type IS DISTINCT FROM OLD.action_type
    OR NEW.agent_identity_version IS DISTINCT FROM OLD.agent_identity_version
    OR NEW.delegation_chain IS DISTINCT FROM OLD.delegation_chain
    OR NEW.policy_version IS DISTINCT FROM OLD.policy_version
    OR NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
    OR NEW.parent_action_id IS DISTINCT FROM OLD.parent_action_id
    OR NEW.supersedes_action_id IS DISTINCT FROM OLD.supersedes_action_id
    OR NEW.trace_id IS DISTINCT FROM OLD.trace_id
    OR NEW.measurement_definition IS DISTINCT FROM OLD.measurement_definition
    OR NEW.input_evidence_refs IS DISTINCT FROM OLD.input_evidence_refs
    OR NEW.output_evidence_refs IS DISTINCT FROM OLD.output_evidence_refs
    OR NEW.output_evidence_hashes IS DISTINCT FROM OLD.output_evidence_hashes
    OR NEW.economic_event_refs IS DISTINCT FROM OLD.economic_event_refs
    OR NEW.measurement_result IS DISTINCT FROM OLD.measurement_result
    OR NEW.verification_status IS DISTINCT FROM OLD.verification_status
    OR NEW.verification_receipt IS DISTINCT FROM OLD.verification_receipt
    OR NEW.result_independently_verified IS DISTINCT FROM OLD.result_independently_verified
    OR NEW.result_reconciled IS DISTINCT FROM OLD.result_reconciled
    OR NEW.external_completed IS DISTINCT FROM OLD.external_completed
    OR NEW.request_submitted IS DISTINCT FROM OLD.request_submitted
    OR NEW.request_accepted IS DISTINCT FROM OLD.request_accepted
    THEN
    RAISE EXCEPTION 'agentz_action_binding_immutable' USING ERRCODE='23514';
   END IF;
   IF OLD.authorization_decision='permitted' AND NEW.authorization_decision IS DISTINCT FROM OLD.authorization_decision THEN
    RAISE EXCEPTION 'agentz_authorization_decision_immutable' USING ERRCODE='23514';
   END IF;
   IF NEW.state IS DISTINCT FROM OLD.state THEN
    allowed:=CASE OLD.state
     WHEN 'queued' THEN NEW.state IN ('authorized','denied','blocked','cancelled')
     WHEN 'authorized' THEN NEW.state IN ('running','blocked','cancelled','denied','reconciliation_required')
     WHEN 'running' THEN NEW.state IN ('awaiting_external_result','succeeded','retryable_failure','permanent_failure','reconciliation_required','blocked')
     WHEN 'awaiting_external_result' THEN NEW.state IN ('succeeded','retryable_failure','permanent_failure','reconciliation_required')
     WHEN 'retryable_failure' THEN NEW.state IN ('permanent_failure','blocked','reconciliation_required')
     WHEN 'reconciliation_required' THEN NEW.state IN ('succeeded','permanent_failure','blocked')
     WHEN 'blocked' THEN NEW.state IN ('cancelled','denied') ELSE false END;
    IF NOT allowed THEN RAISE EXCEPTION 'agentz_action_transition_invalid' USING ERRCODE='23514'; END IF;
    IF NEW.state='succeeded' AND (NEW.verification_receipt IS NULL OR NEW.result_independently_verified IS NOT TRUE OR NEW.verification_status<>'verified') THEN
     RAISE EXCEPTION 'agentz_success_requires_independent_verification' USING ERRCODE='42501';
    END IF;
   END IF;
   IF NEW.state='authorized' AND OLD.state IS DISTINCT FROM 'authorized' THEN
    IF OLD.state<>'queued' THEN RAISE EXCEPTION 'agentz_reauthorization_requires_new_action' USING ERRCODE='42501'; END IF;
    SELECT EXISTS(SELECT 1 FROM agentz_authz.claims c WHERE c.action_id=NEW.action_id AND c.claimed_txid=txid_current()) INTO claim_in_tx;
    IF NOT claim_in_tx THEN RAISE EXCEPTION 'agentz_authorization_requires_same_transaction_claim' USING ERRCODE='42501'; END IF;
   END IF;
   IF NEW.authorization_decision='permitted' AND OLD.authorization_decision IS DISTINCT FROM 'permitted' THEN
    SELECT EXISTS(SELECT 1 FROM agentz_authz.claims c WHERE c.action_id=NEW.action_id AND c.claimed_txid=txid_current()) INTO claim_in_tx;
    IF NOT claim_in_tx OR NEW.state<>'authorized' THEN RAISE EXCEPTION 'agentz_permitted_requires_atomic_claim' USING ERRCODE='42501'; END IF;
   END IF;
  END IF;
  IF OLD.agent_id='agentz-runtime' AND (NEW.state IS DISTINCT FROM OLD.state OR NEW.history IS DISTINCT FROM OLD.history) THEN
   IF NEW.state IS NOT DISTINCT FROM OLD.state OR jsonb_array_length(NEW.history)<>jsonb_array_length(OLD.history)+1
    OR NEW.history->(jsonb_array_length(NEW.history)-1)->>'from' IS DISTINCT FROM OLD.state
    OR NEW.history->(jsonb_array_length(NEW.history)-1)->>'to' IS DISTINCT FROM NEW.state THEN
    RAISE EXCEPTION 'agentz_history_must_match_state_transition' USING ERRCODE='23514';
   END IF;
  END IF;
  IF OLD.verification_receipt IS NOT NULL AND NEW.verification_receipt IS DISTINCT FROM OLD.verification_receipt THEN RAISE EXCEPTION 'verification_receipt_immutable' USING ERRCODE='23514'; END IF;
  IF jsonb_typeof(NEW.history) IS DISTINCT FROM 'array' OR jsonb_typeof(OLD.history) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'history_must_be_array' USING ERRCODE='23514'; END IF;
  IF jsonb_array_length(NEW.history)<jsonb_array_length(OLD.history) THEN RAISE EXCEPTION 'history_shortened' USING ERRCODE='23514'; END IF;
  FOR i IN 0..jsonb_array_length(OLD.history)-1 LOOP
   IF (NEW.history->i) IS DISTINCT FROM (OLD.history->i) THEN RAISE EXCEPTION 'history_rewritten' USING ERRCODE='23514'; END IF;
  END LOOP;
 END IF;
 RETURN NEW;
END $$;
-- Hosted Supabase postgres is not SUPERUSER; its bootstrap ADMIN membership
-- has SET=FALSE. Add a temporary, non-inheriting SET path for ownership work.
GRANT authichain_replay_owner TO postgres WITH SET TRUE, INHERIT FALSE;
GRANT CREATE ON SCHEMA agentz_authz TO authichain_replay_owner;
GRANT USAGE,CREATE ON SCHEMA public TO authichain_replay_owner;
GRANT SELECT,INSERT,UPDATE ON public.founder_exit_actions TO authichain_replay_owner;
-- Transfer contained objects while postgres still owns the schema; otherwise
-- the old schema owner loses implicit access before the remaining ALTERs.
ALTER TABLE agentz_authz.control_state OWNER TO authichain_replay_owner;
ALTER TABLE agentz_authz.revoked_delegations OWNER TO authichain_replay_owner;
ALTER TABLE agentz_authz.claims OWNER TO authichain_replay_owner;
ALTER FUNCTION agentz_authz.authorize_action_once(text,text,text,text,text,timestamptz,bigint,text,text,text,text) OWNER TO authichain_replay_owner;
ALTER FUNCTION agentz_authz.publish_revocations(bigint,bigint,text,text[]) OWNER TO authichain_replay_owner;
ALTER FUNCTION public.founder_exit_actions_guard() OWNER TO authichain_replay_owner;
-- postgres owns the ledger table and needs EXECUTE solely while it replaces
-- the row trigger. Grant as the function owner, then return to postgres for
-- the table-owner trigger DDL.
SET ROLE authichain_replay_owner;
GRANT EXECUTE ON FUNCTION public.founder_exit_actions_guard() TO postgres;
RESET ROLE;
DROP TRIGGER IF EXISTS founder_exit_actions_insert_guard ON public.founder_exit_actions;
DROP TRIGGER IF EXISTS founder_exit_actions_atomic_guard ON public.founder_exit_actions;
CREATE TRIGGER founder_exit_actions_atomic_guard BEFORE INSERT OR UPDATE OR DELETE ON public.founder_exit_actions FOR EACH ROW EXECUTE FUNCTION public.founder_exit_actions_guard();
GRANT USAGE ON SCHEMA agentz_authz TO authichain_replay_owner,authichain_replay_runtime,authichain_replay_admin;
DROP POLICY IF EXISTS founder_exit_replay_owner_write ON public.founder_exit_actions;
CREATE POLICY founder_exit_replay_owner_write ON public.founder_exit_actions FOR ALL TO authichain_replay_owner USING(true) WITH CHECK(true);
-- Change schema owner only after all schema-contained DDL as postgres is done.
ALTER SCHEMA agentz_authz OWNER TO authichain_replay_owner;
SET ROLE authichain_replay_owner;
REVOKE EXECUTE ON FUNCTION public.founder_exit_actions_guard() FROM postgres;
REVOKE ALL ON ALL TABLES IN SCHEMA agentz_authz FROM PUBLIC,service_role,authichain_replay_runtime,authichain_replay_admin;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA agentz_authz FROM PUBLIC,service_role,authichain_replay_runtime,authichain_replay_admin;
REVOKE ALL ON FUNCTION public.founder_exit_actions_guard() FROM PUBLIC,service_role;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
  EXECUTE 'REVOKE ALL ON SCHEMA agentz_authz FROM anon';
  EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA agentz_authz FROM anon';
  EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA agentz_authz FROM anon';
  EXECUTE 'REVOKE ALL ON FUNCTION public.founder_exit_actions_guard() FROM anon';
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
  EXECUTE 'REVOKE ALL ON SCHEMA agentz_authz FROM authenticated';
  EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA agentz_authz FROM authenticated';
  EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA agentz_authz FROM authenticated';
  EXECUTE 'REVOKE ALL ON FUNCTION public.founder_exit_actions_guard() FROM authenticated';
 END IF;
END $$;
DROP FUNCTION IF EXISTS agentz_authz.authorize_action_once(text,text,text,text,text,timestamptz,bigint,text,text);
GRANT EXECUTE ON FUNCTION agentz_authz.authorize_action_once(text,text,text,text,text,timestamptz,bigint,text,text,text,text) TO authichain_replay_runtime;
GRANT EXECUTE ON FUNCTION agentz_authz.publish_revocations(bigint,bigint,text,text[]) TO authichain_replay_admin;
DROP FUNCTION IF EXISTS agentz_authz.consume_delegation_once(text,text,text,text,text,timestamptz,bigint,text);
RESET ROLE;
-- Remove only the temporary grant created above; Supabase's bootstrap ADMIN
-- membership (grantor supabase_admin, SET/INHERIT false) remains intact.
REVOKE CREATE ON SCHEMA public FROM authichain_replay_owner;
REVOKE authichain_replay_owner FROM postgres;
