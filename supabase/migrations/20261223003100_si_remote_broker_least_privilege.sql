-- Dedicated remote SI broker database boundary. Source-only until separately approved.
-- The LOGIN role and its password are provisioned out-of-band by the owner.
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'si_broker_runtime') THEN
    CREATE ROLE si_broker_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.si_broker_receipts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id text NOT NULL UNIQUE,
  task_id text NOT NULL,
  delegation_jti text NOT NULL,
  nonce_digest text NOT NULL,
  operation text NOT NULL,
  target text NOT NULL,
  mode text NOT NULL,
  action_digest text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('ALLOW', 'DENY')),
  reason text NOT NULL,
  policy_version text NOT NULL,
  evaluated_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  dispatch_id uuid UNIQUE,
  agent_subject text NOT NULL,
  prev_receipt_digest text NOT NULL DEFAULT repeat('0', 64),
  receipt_digest text NOT NULL DEFAULT repeat('0', 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT si_broker_receipts_nonce_digest_check CHECK (nonce_digest ~ '^sha256:[0-9a-f]{64}$'),
  CONSTRAINT si_broker_receipts_action_digest_check CHECK (action_digest ~ '^sha256:[0-9a-f]{64}$'),
  CONSTRAINT si_broker_receipts_prev_digest_check CHECK (prev_receipt_digest ~ '^[0-9a-f]{64}$'),
  CONSTRAINT si_broker_receipts_digest_check CHECK (receipt_digest ~ '^[0-9a-f]{64}$')
);

ALTER TABLE public.si_broker_receipts ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.si_broker_receipt_seal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  previous_digest text;
  payload jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('authichain.si_broker_receipts'));
  SELECT receipt_digest INTO previous_digest
    FROM public.si_broker_receipts ORDER BY id DESC LIMIT 1;
  NEW.prev_receipt_digest := COALESCE(previous_digest, repeat('0', 64));
  NEW.created_at := clock_timestamp();
  payload := to_jsonb(NEW) - 'prev_receipt_digest' - 'receipt_digest';
  NEW.receipt_digest := encode(extensions.digest(
    convert_to(NEW.prev_receipt_digest || ':' || payload::text, 'UTF8'), 'sha256'
  ), 'hex');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS si_broker_receipts_seal ON public.si_broker_receipts;
CREATE TRIGGER si_broker_receipts_seal
  BEFORE INSERT ON public.si_broker_receipts
  FOR EACH ROW EXECUTE FUNCTION public.si_broker_receipt_seal();

CREATE OR REPLACE FUNCTION public.si_broker_receipts_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'SI broker receipts are append-only';
END;
$$;

DROP TRIGGER IF EXISTS si_broker_receipts_no_mutate ON public.si_broker_receipts;
CREATE TRIGGER si_broker_receipts_no_mutate
  BEFORE UPDATE OR DELETE ON public.si_broker_receipts
  FOR EACH ROW EXECUTE FUNCTION public.si_broker_receipts_immutable();

CREATE OR REPLACE FUNCTION public.si_broker_receipts_no_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'SI broker receipts cannot be truncated';
END;
$$;

DROP TRIGGER IF EXISTS si_broker_receipts_no_truncate ON public.si_broker_receipts;
CREATE TRIGGER si_broker_receipts_no_truncate
  BEFORE TRUNCATE ON public.si_broker_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION public.si_broker_receipts_no_truncate();


CREATE TABLE IF NOT EXISTS public.si_broker_dispatch_consumptions (
  dispatch_id uuid PRIMARY KEY,
  request_id text NOT NULL,
  receipt_id bigint NOT NULL,
  task_id text NOT NULL,
  action_digest text NOT NULL CHECK (action_digest ~ '^sha256:[0-9a-f]{64} AgentZ and the project-wide key
-- cannot consume SI nonces or read/write the dedicated broker receipt ledger.
REVOKE ALL PRIVILEGES ON TABLE public.si_delegation_revocations
  FROM PUBLIC, anon, authenticated, authichain_app, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.si_task_nonces
  FROM PUBLIC, anon, authenticated, authichain_app, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.si_broker_receipts
  FROM PUBLIC, anon, authenticated, authichain_app, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.si_broker_dispatch_consumptions
  FROM PUBLIC, anon, authenticated, authichain_app, service_role;

GRANT USAGE ON SCHEMA public TO si_broker_runtime;
GRANT SELECT ON TABLE public.si_delegation_revocations TO si_broker_runtime;
GRANT INSERT ON TABLE public.si_task_nonces TO si_broker_runtime;
GRANT INSERT ON TABLE public.si_broker_receipts TO si_broker_runtime;
GRANT SELECT (id, receipt_digest, request_id, task_id, dispatch_id, nonce_digest,
  action_digest, operation, target, mode, decision, agent_subject, expires_at)
  ON TABLE public.si_broker_receipts TO si_broker_runtime;
GRANT INSERT ON TABLE public.si_broker_dispatch_consumptions TO si_broker_runtime;
GRANT USAGE, SELECT ON SEQUENCE public.si_broker_receipts_id_seq TO si_broker_runtime;

DROP POLICY IF EXISTS si_broker_revocations_read ON public.si_delegation_revocations;
CREATE POLICY si_broker_revocations_read ON public.si_delegation_revocations
  FOR SELECT TO si_broker_runtime USING (true);

DROP POLICY IF EXISTS si_broker_nonce_insert ON public.si_task_nonces;
CREATE POLICY si_broker_nonce_insert ON public.si_task_nonces
  FOR INSERT TO si_broker_runtime WITH CHECK (true);

DROP POLICY IF EXISTS si_broker_receipt_read ON public.si_broker_receipts;
CREATE POLICY si_broker_receipt_read ON public.si_broker_receipts
  FOR SELECT TO si_broker_runtime USING (true);

DROP POLICY IF EXISTS si_broker_dispatch_insert ON public.si_broker_dispatch_consumptions;
CREATE POLICY si_broker_dispatch_insert ON public.si_broker_dispatch_consumptions
  FOR INSERT TO si_broker_runtime WITH CHECK (true);

DROP POLICY IF EXISTS si_broker_receipt_insert ON public.si_broker_receipts;
CREATE POLICY si_broker_receipt_insert ON public.si_broker_receipts
  FOR INSERT TO si_broker_runtime WITH CHECK (true);

REVOKE ALL ON FUNCTION public.si_broker_receipt_seal() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.si_broker_receipts_immutable() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.si_broker_receipts_no_truncate() FROM PUBLIC;

COMMENT ON ROLE si_broker_runtime IS
  'NOLOGIN least-privilege role for the isolated SI broker. Grant to a separately provisioned login only after owner approval.';
COMMENT ON TABLE public.si_broker_dispatch_consumptions IS
  'Append-only single-use dispatch redemption ledger. A broker decision is not dispatchable until its exact dispatch ID is consumed once.';
COMMENT ON TABLE public.si_broker_receipts IS
  'Append-only, trigger-sealed SI remote broker decisions. Internal broker receipts are not independent appraisal or external acceptance.';
),
  agent_subject text NOT NULL,
  consumed_at timestamptz NOT NULL
);
ALTER TABLE public.si_broker_dispatch_consumptions ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS si_broker_dispatch_consumptions_no_mutate ON public.si_broker_dispatch_consumptions;
CREATE TRIGGER si_broker_dispatch_consumptions_no_mutate
  BEFORE UPDATE OR DELETE ON public.si_broker_dispatch_consumptions
  FOR EACH ROW EXECUTE FUNCTION public.si_broker_receipts_immutable();
DROP TRIGGER IF EXISTS si_broker_dispatch_consumptions_no_truncate ON public.si_broker_dispatch_consumptions;
CREATE TRIGGER si_broker_dispatch_consumptions_no_truncate
  BEFORE TRUNCATE ON public.si_broker_dispatch_consumptions
  FOR EACH STATEMENT EXECUTE FUNCTION public.si_broker_receipts_no_truncate();

-- Remove the old shared service_role path. AgentZ and the project-wide key
-- cannot consume SI nonces or read/write the dedicated broker receipt ledger.
REVOKE ALL PRIVILEGES ON TABLE public.si_delegation_revocations
  FROM PUBLIC, anon, authenticated, authichain_app, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.si_task_nonces
  FROM PUBLIC, anon, authenticated, authichain_app, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.si_broker_receipts
  FROM PUBLIC, anon, authenticated, authichain_app, service_role;

GRANT USAGE ON SCHEMA public TO si_broker_runtime;
GRANT SELECT ON TABLE public.si_delegation_revocations TO si_broker_runtime;
GRANT INSERT ON TABLE public.si_task_nonces TO si_broker_runtime;
GRANT INSERT ON TABLE public.si_broker_receipts TO si_broker_runtime;
GRANT SELECT (id, receipt_digest) ON TABLE public.si_broker_receipts TO si_broker_runtime;
GRANT USAGE, SELECT ON SEQUENCE public.si_broker_receipts_id_seq TO si_broker_runtime;

DROP POLICY IF EXISTS si_broker_revocations_read ON public.si_delegation_revocations;
CREATE POLICY si_broker_revocations_read ON public.si_delegation_revocations
  FOR SELECT TO si_broker_runtime USING (true);

DROP POLICY IF EXISTS si_broker_nonce_insert ON public.si_task_nonces;
CREATE POLICY si_broker_nonce_insert ON public.si_task_nonces
  FOR INSERT TO si_broker_runtime WITH CHECK (true);

DROP POLICY IF EXISTS si_broker_receipt_read ON public.si_broker_receipts;
CREATE POLICY si_broker_receipt_read ON public.si_broker_receipts
  FOR SELECT TO si_broker_runtime USING (true);

DROP POLICY IF EXISTS si_broker_receipt_insert ON public.si_broker_receipts;
CREATE POLICY si_broker_receipt_insert ON public.si_broker_receipts
  FOR INSERT TO si_broker_runtime WITH CHECK (true);

REVOKE ALL ON FUNCTION public.si_broker_receipt_seal() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.si_broker_receipts_immutable() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.si_broker_receipts_no_truncate() FROM PUBLIC;

COMMENT ON ROLE si_broker_runtime IS
  'NOLOGIN least-privilege role for the isolated SI broker. Grant to a separately provisioned login only after owner approval.';
COMMENT ON TABLE public.si_broker_receipts IS
  'Append-only, trigger-sealed SI remote broker decisions. Internal broker receipts are not independent appraisal or external acceptance.';
