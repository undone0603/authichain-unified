-- Reference only. Apply only to a dedicated Postgres database after creating:
-- authichain_replay_owner NOLOGIN (owns schema/tables/functions)
-- authichain_replay_runtime LOGIN (broker caller; EXECUTE claim only)
-- authichain_replay_admin LOGIN (owner control-plane caller; EXECUTE publish only)
CREATE SCHEMA IF NOT EXISTS agentz_authz;
REVOKE ALL ON SCHEMA agentz_authz FROM PUBLIC;

CREATE TABLE IF NOT EXISTS agentz_authz.control_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revocation_sequence bigint NOT NULL CHECK (revocation_sequence >= 0),
  snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO agentz_authz.control_state(singleton, revocation_sequence, snapshot_sha256)
VALUES (true, 0, repeat('0', 64)) ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS agentz_authz.revoked_delegations (
  delegation_id text PRIMARY KEY,
  revoked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revocation_sequence bigint NOT NULL CHECK (revocation_sequence > 0)
);

CREATE TABLE IF NOT EXISTS agentz_authz.claims (
  delegation_id text PRIMARY KEY,
  request_id text NOT NULL,
  action_scope text NOT NULL,
  source_sha text NOT NULL CHECK (source_sha ~ '^[0-9a-f]{40}$'),
  delegation_sha256 text NOT NULL CHECK (delegation_sha256 ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(action_scope, request_id),
  CHECK (request_id ~ '^[A-Za-z0-9._:-]{8,160}$'),
  CHECK (length(action_scope) BETWEEN 8 AND 192)
);
REVOKE ALL ON ALL TABLES IN SCHEMA agentz_authz FROM PUBLIC;

CREATE OR REPLACE FUNCTION agentz_authz.consume_delegation_once(
  p_delegation_id text, p_request_id text, p_action_scope text,
  p_source_sha text, p_delegation_sha256 text, p_expires_at timestamptz,
  p_expected_revocation_sequence bigint, p_expected_revocation_sha256 text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, agentz_authz
AS $$
DECLARE current_sequence bigint; current_snapshot text; inserted_rows integer;
BEGIN
  SELECT revocation_sequence, snapshot_sha256 INTO current_sequence, current_snapshot
    FROM agentz_authz.control_state WHERE singleton = true FOR SHARE;
  IF current_sequence IS NULL OR p_expected_revocation_sequence IS NULL
     OR p_expected_revocation_sha256 IS NULL
     OR current_sequence <> p_expected_revocation_sequence
     OR current_snapshot <> p_expected_revocation_sha256
     OR p_expected_revocation_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'stale revocation sequence' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM agentz_authz.revoked_delegations WHERE delegation_id = p_delegation_id) THEN
    RAISE EXCEPTION 'delegation revoked' USING ERRCODE = '42501';
  END IF;
  IF p_delegation_id IS NULL OR p_request_id IS NULL OR p_action_scope IS NULL
     OR p_source_sha IS NULL OR p_delegation_sha256 IS NULL OR p_expires_at IS NULL
     OR p_delegation_id !~ '^[A-Za-z0-9._:-]{8,160}$'
     OR p_request_id !~ '^[A-Za-z0-9._:-]{8,160}$'
     OR p_action_scope !~ '^[A-Za-z0-9._:/-]{8,192}$'
     OR p_source_sha !~ '^[0-9a-f]{40}$'
     OR p_delegation_sha256 !~ '^[0-9a-f]{64}$'
     OR p_expires_at <= clock_timestamp()
     OR p_expires_at > clock_timestamp() + interval '1 hour' THEN
    RAISE EXCEPTION 'invalid delegation claim fields' USING ERRCODE = '22023';
  END IF;
  INSERT INTO agentz_authz.claims(delegation_id, request_id, action_scope, source_sha, delegation_sha256, expires_at)
  VALUES (p_delegation_id, p_request_id, p_action_scope, p_source_sha, p_delegation_sha256, p_expires_at)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted_rows = ROW_COUNT;
  IF inserted_rows <> 1 THEN
    RAISE EXCEPTION 'delegation replay or request collision' USING ERRCODE = '23505';
  END IF;
  RETURN true;
END;
$$;

-- The owner control plane verifies the Ed25519 revocation snapshot BEFORE
-- calling this function. This function enforces monotonic, additive state.
CREATE OR REPLACE FUNCTION agentz_authz.publish_revocations(
  p_expected_sequence bigint, p_new_sequence bigint,
  p_snapshot_sha256 text, p_revoked_ids text[]
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, agentz_authz
AS $$
DECLARE current_sequence bigint; item text;
BEGIN
  SELECT revocation_sequence INTO current_sequence
    FROM agentz_authz.control_state WHERE singleton = true FOR UPDATE;
  IF current_sequence IS NULL OR p_expected_sequence IS NULL OR p_new_sequence IS NULL
     OR current_sequence <> p_expected_sequence
     OR p_new_sequence <> current_sequence + 1
     OR p_snapshot_sha256 IS NULL OR p_snapshot_sha256 !~ '^[0-9a-f]{64}$'
     OR p_revoked_ids IS NULL THEN
    RAISE EXCEPTION 'revocation sequence or snapshot invalid' USING ERRCODE = '22023';
  END IF;
  FOREACH item IN ARRAY p_revoked_ids LOOP
    IF item !~ '^[A-Za-z0-9._:-]{8,160}$' THEN
      RAISE EXCEPTION 'invalid revoked delegation identifier' USING ERRCODE = '22023';
    END IF;
    INSERT INTO agentz_authz.revoked_delegations(delegation_id, revocation_sequence)
    VALUES (item, p_new_sequence) ON CONFLICT (delegation_id) DO NOTHING;
  END LOOP;
  UPDATE agentz_authz.control_state
     SET revocation_sequence = p_new_sequence,
         snapshot_sha256 = p_snapshot_sha256,
         updated_at = clock_timestamp()
   WHERE singleton = true;
END;
$$;

-- Provision these NOLOGIN/LOGIN roles out-of-band first, then apply grants.
-- The owner role must own the schema, tables and SECURITY DEFINER functions.
ALTER SCHEMA agentz_authz OWNER TO authichain_replay_owner;
ALTER TABLE agentz_authz.control_state OWNER TO authichain_replay_owner;
ALTER TABLE agentz_authz.revoked_delegations OWNER TO authichain_replay_owner;
ALTER TABLE agentz_authz.claims OWNER TO authichain_replay_owner;
ALTER FUNCTION agentz_authz.consume_delegation_once(text,text,text,text,text,timestamptz,bigint,text) OWNER TO authichain_replay_owner;
ALTER FUNCTION agentz_authz.publish_revocations(bigint,bigint,text,text[]) OWNER TO authichain_replay_owner;
REVOKE ALL ON ALL TABLES IN SCHEMA agentz_authz FROM PUBLIC, authichain_replay_runtime, authichain_replay_admin;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA agentz_authz FROM PUBLIC;
GRANT USAGE ON SCHEMA agentz_authz TO authichain_replay_runtime, authichain_replay_admin;
GRANT EXECUTE ON FUNCTION agentz_authz.consume_delegation_once(text,text,text,text,text,timestamptz,bigint,text) TO authichain_replay_runtime;
GRANT EXECUTE ON FUNCTION agentz_authz.publish_revocations(bigint,bigint,text,text[]) TO authichain_replay_admin;
