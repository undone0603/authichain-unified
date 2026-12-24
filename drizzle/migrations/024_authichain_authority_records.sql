CREATE SCHEMA IF NOT EXISTS extensions;

-- Dedicated, narrowly scoped AuthiChain authority-record surface.
-- This is not a generic table writer: only sales_authority_record documents
-- can be created or replaced through the audited RPC below.

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.authichain_authority_records (
    record_ref text PRIMARY KEY,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.authichain_authority_record_events (
    event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    episode_id text NOT NULL,
    authorization_event_ref text NOT NULL,
    policy_sha256 text NOT NULL CHECK (policy_sha256 ~ '^[0-9a-f]{64}$'),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_authorization_event_ref text,
    p_policy_sha256 text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_authorization_event_ref IS NULL OR length(trim(p_authorization_event_ref)) = 0
       OR p_policy_sha256 IS NULL OR p_policy_sha256 !~ '^[0-9a-f]{64} IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_authorization_event_ref || E'\n' ||
        p_policy_sha256 || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key || E'\n' ||
        p_evidence_refs::text, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, authorization_event_ref, policy_sha256, record_ref, record_type,
         idempotency_key, request_sha256, before_sha256, after_sha256,
         validated_event_ref, rollback_plan_ref, rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_authorization_event_ref, p_policy_sha256, p_record_ref,
         p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();

       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_authorization_event_ref text,
    p_policy_sha256 text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_authorization_event_ref IS NULL OR length(trim(p_authorization_event_ref)) = 0
       OR p_policy_sha256 IS NULL OR p_policy_sha256 !~ '^[0-9a-f]{64} IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_authorization_event_ref || E'\n' ||
        p_policy_sha256 || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key || E'\n' ||
        p_evidence_refs::text, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, authorization_event_ref, policy_sha256, record_ref, record_type,
         idempotency_key, request_sha256, before_sha256, after_sha256,
         validated_event_ref, rollback_plan_ref, rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_authorization_event_ref, p_policy_sha256, p_record_ref,
         p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();

       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_authorization_event_ref text,
    p_policy_sha256 text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_authorization_event_ref IS NULL OR length(trim(p_authorization_event_ref)) = 0
       OR p_policy_sha256 IS NULL OR p_policy_sha256 !~ '^[0-9a-f]{64} IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_authorization_event_ref || E'\n' ||
        p_policy_sha256 || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key || E'\n' ||
        p_evidence_refs::text, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, authorization_event_ref, policy_sha256, record_ref, record_type,
         idempotency_key, request_sha256, before_sha256, after_sha256,
         validated_event_ref, rollback_plan_ref, rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_authorization_event_ref, p_policy_sha256, p_record_ref,
         p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();

       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_authorization_event_ref text,
    p_policy_sha256 text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_authorization_event_ref IS NULL OR length(trim(p_authorization_event_ref)) = 0
       OR p_policy_sha256 IS NULL OR p_policy_sha256 !~ '^[0-9a-f]{64} IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_authorization_event_ref || E'\n' ||
        p_policy_sha256 || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key || E'\n' ||
        p_evidence_refs::text, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, authorization_event_ref, policy_sha256, record_ref, record_type,
         idempotency_key, request_sha256, before_sha256, after_sha256,
         validated_event_ref, rollback_plan_ref, rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_authorization_event_ref, p_policy_sha256, p_record_ref,
         p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();

       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_authorization_event_ref text,
    p_policy_sha256 text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_authorization_event_ref IS NULL OR length(trim(p_authorization_event_ref)) = 0
       OR p_policy_sha256 IS NULL OR p_policy_sha256 !~ '^[0-9a-f]{64} IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_authorization_event_ref || E'\n' ||
        p_policy_sha256 || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key || E'\n' ||
        p_evidence_refs::text, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, authorization_event_ref, policy_sha256, record_ref, record_type,
         idempotency_key, request_sha256, before_sha256, after_sha256,
         validated_event_ref, rollback_plan_ref, rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_authorization_event_ref, p_policy_sha256, p_record_ref,
         p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();

       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_authorization_event_ref text,
    p_policy_sha256 text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_authorization_event_ref IS NULL OR length(trim(p_authorization_event_ref)) = 0
       OR p_policy_sha256 IS NULL OR p_policy_sha256 !~ '^[0-9a-f]{64} IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_authorization_event_ref || E'\n' ||
        p_policy_sha256 || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key || E'\n' ||
        p_evidence_refs::text, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, authorization_event_ref, policy_sha256, record_ref, record_type,
         idempotency_key, request_sha256, before_sha256, after_sha256,
         validated_event_ref, rollback_plan_ref, rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_authorization_event_ref, p_policy_sha256, p_record_ref,
         p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();

       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_authorization_event_ref text,
    p_policy_sha256 text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_authorization_event_ref IS NULL OR length(trim(p_authorization_event_ref)) = 0
       OR p_policy_sha256 IS NULL OR p_policy_sha256 !~ '^[0-9a-f]{64} IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_authorization_event_ref || E'\n' ||
        p_policy_sha256 || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key || E'\n' ||
        p_evidence_refs::text, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, authorization_event_ref, policy_sha256, record_ref, record_type,
         idempotency_key, request_sha256, before_sha256, after_sha256,
         validated_event_ref, rollback_plan_ref, rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_authorization_event_ref, p_policy_sha256, p_record_ref,
         p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();

       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_authorization_event_ref text,
    p_policy_sha256 text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_authorization_event_ref IS NULL OR length(trim(p_authorization_event_ref)) = 0
       OR p_policy_sha256 IS NULL OR p_policy_sha256 !~ '^[0-9a-f]{64} IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_authorization_event_ref || E'\n' ||
        p_policy_sha256 || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key || E'\n' ||
        p_evidence_refs::text, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, authorization_event_ref, policy_sha256, record_ref, record_type,
         idempotency_key, request_sha256, before_sha256, after_sha256,
         validated_event_ref, rollback_plan_ref, rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_authorization_event_ref, p_policy_sha256, p_record_ref,
         p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();

       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
),
    record_ref text NOT NULL,
    record_type text NOT NULL CHECK (record_type = 'sales_authority_record'),
    idempotency_key text NOT NULL UNIQUE,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    before_sha256 text NOT NULL CHECK (before_sha256 ~ '^[0-9a-f]{64}$'),
    after_sha256 text NOT NULL CHECK (after_sha256 ~ '^[0-9a-f]{64}$'),
    validated_event_ref text NOT NULL,
    rollback_plan_ref text NOT NULL,
    rollback_test_ref text NOT NULL,
    evidence_refs jsonb NOT NULL CHECK (jsonb_typeof(evidence_refs) = 'array'),
    record_version bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS authichain_authority_record_events_record_idx
    ON public.authichain_authority_record_events(record_ref, created_at);

ALTER TABLE public.authichain_authority_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authichain_authority_record_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.authichain_authority_records FROM anon, authenticated, service_role;
REVOKE ALL ON public.authichain_authority_record_events FROM anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_authichain_authority_record_change(
    p_episode_id text,
    p_record_ref text,
    p_record_type text,
    p_change_set_canonical text,
    p_change_set_sha256 text,
    p_preimage_sha256 text,
    p_validated_event_ref text,
    p_rollback_plan_ref text,
    p_rollback_test_ref text,
    p_idempotency_key text,
    p_evidence_refs jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions
AS $$
DECLARE
    v_payload jsonb;
    v_before_sha256 text;
    v_after_sha256 text;
    v_request_sha256 text;
    v_version bigint;
    v_event public.authichain_authority_record_events%ROWTYPE;
    v_existing public.authichain_authority_record_events%ROWTYPE;
BEGIN
    IF p_record_type IS DISTINCT FROM 'sales_authority_record' THEN
        RAISE EXCEPTION 'record type is not allowlisted';
    END IF;
    IF p_episode_id IS NULL OR length(trim(p_episode_id)) = 0
       OR p_record_ref IS NULL OR length(trim(p_record_ref)) = 0
       OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0
       OR p_validated_event_ref IS NULL OR length(trim(p_validated_event_ref)) = 0
       OR p_rollback_plan_ref IS NULL OR length(trim(p_rollback_plan_ref)) = 0
       OR p_rollback_test_ref IS NULL OR length(trim(p_rollback_test_ref)) = 0
       OR p_evidence_refs IS NULL OR jsonb_typeof(p_evidence_refs) <> 'array' THEN
        RAISE EXCEPTION 'required authority-record fields are missing';
    END IF;
    IF jsonb_array_length(p_evidence_refs) = 0 THEN
        RAISE EXCEPTION 'one or more evidence references are required';
    END IF;
    IF p_change_set_canonical IS NULL OR p_change_set_sha256 IS NULL
       OR p_preimage_sha256 IS NULL OR p_change_set_sha256 !~ '^[0-9a-f]{64}$'
       OR p_preimage_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid change-set or preimage digest';
    END IF;

    v_payload := p_change_set_canonical::jsonb;
    IF jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'change set must be a JSON object';
    END IF;
    v_after_sha256 := encode(digest(convert_to(p_change_set_canonical, 'UTF8'), 'sha256'), 'hex');
    IF v_after_sha256 <> p_change_set_sha256 THEN
        RAISE EXCEPTION 'change-set digest mismatch';
    END IF;
    v_request_sha256 := encode(digest(convert_to(
        p_episode_id || E'\n' || p_record_ref || E'\n' || p_record_type || E'\n' ||
        p_change_set_sha256 || E'\n' || p_preimage_sha256 || E'\n' ||
        p_validated_event_ref || E'\n' || p_rollback_plan_ref || E'\n' ||
        p_rollback_test_ref || E'\n' || p_idempotency_key, 'UTF8'), 'sha256'), 'hex');

    -- Idempotency is checked before the preimage so an exact retry returns
    -- the original receipt; changed intent under the same key is rejected.
    SELECT * INTO v_existing
      FROM public.authichain_authority_record_events
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.request_sha256 <> v_request_sha256 THEN
            RAISE EXCEPTION 'idempotency key already used for different intent';
        END IF;
        RETURN jsonb_build_object(
            'event_id', v_existing.event_id,
            'record_ref', v_existing.record_ref,
            'record_version', v_existing.record_version,
            'before_sha256', v_existing.before_sha256,
            'after_sha256', v_existing.after_sha256,
            'request_sha256', v_existing.request_sha256,
            'created_at', v_existing.created_at,
            'idempotent_replay', true
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_record_ref, 0));
    SELECT payload_sha256, version INTO v_before_sha256, v_version
      FROM public.authichain_authority_records
     WHERE record_ref = p_record_ref
     FOR UPDATE;

    IF NOT FOUND THEN
        v_before_sha256 := encode(digest(convert_to('{}', 'UTF8'), 'sha256'), 'hex');
        v_version := 0;
    END IF;
    IF v_before_sha256 <> p_preimage_sha256 THEN
        RAISE EXCEPTION 'preimage mismatch; record changed or initial-state digest is wrong';
    END IF;

    INSERT INTO public.authichain_authority_records
        (record_ref, record_type, payload, payload_sha256, version, updated_at)
    VALUES
        (p_record_ref, p_record_type, v_payload, v_after_sha256, v_version + 1, now())
    ON CONFLICT (record_ref) DO UPDATE
       SET record_type = EXCLUDED.record_type,
           payload = EXCLUDED.payload,
           payload_sha256 = EXCLUDED.payload_sha256,
           version = EXCLUDED.version,
           updated_at = now();

    INSERT INTO public.authichain_authority_record_events
        (episode_id, record_ref, record_type, idempotency_key, request_sha256,
         before_sha256, after_sha256, validated_event_ref, rollback_plan_ref,
         rollback_test_ref, evidence_refs, record_version)
    VALUES
        (p_episode_id, p_record_ref, p_record_type, p_idempotency_key, v_request_sha256,
         v_before_sha256, v_after_sha256, p_validated_event_ref, p_rollback_plan_ref,
         p_rollback_test_ref, p_evidence_refs, v_version + 1)
    RETURNING * INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event.event_id,
        'record_ref', v_event.record_ref,
        'record_version', v_event.record_version,
        'before_sha256', v_event.before_sha256,
        'after_sha256', v_event.after_sha256,
        'request_sha256', v_event.request_sha256,
        'created_at', v_event.created_at,
        'idempotent_replay', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_authichain_authority_record_change(
    text, text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;

-- Event rows are immutable even for privileged API callers.
CREATE OR REPLACE FUNCTION public.reject_authichain_authority_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'authority record events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS authichain_authority_events_no_update
    ON public.authichain_authority_record_events;
CREATE TRIGGER authichain_authority_events_no_update
    BEFORE UPDATE OR DELETE ON public.authichain_authority_record_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_authichain_authority_event_mutation();
