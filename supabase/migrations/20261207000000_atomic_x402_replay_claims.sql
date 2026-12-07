-- Atomic, durable x402 replay claims. This migration is intentionally additive.
-- The application must call these RPCs with the Supabase service-role key.
CREATE TABLE IF NOT EXISTS public.x402_replay_claims (
  replay_key text PRIMARY KEY,
  claim_token uuid NOT NULL,
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS x402_replay_claims_expires_at_idx
  ON public.x402_replay_claims (expires_at);

ALTER TABLE public.x402_replay_claims ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.x402_replay_claims TO service_role;
REVOKE ALL ON TABLE public.x402_replay_claims FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.claim_x402_replay(
  p_keys text[],
  p_claim_token uuid,
  p_value text,
  p_ttl_seconds integer
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_key text;
  v_inserted integer;
BEGIN
  IF p_keys IS NULL OR cardinality(p_keys) = 0 OR p_claim_token IS NULL
     OR p_value IS NULL OR p_ttl_seconds IS NULL
     OR p_ttl_seconds < 1 OR p_ttl_seconds > 604800
     OR array_position(p_keys, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'invalid replay claim input' USING ERRCODE = '22023';
  END IF;

  -- This exception block is a subtransaction: a conflict rolls back every
  -- earlier insert in this all-or-none multi-key claim.
  BEGIN
    -- Opportunistic indexed cleanup prevents unbounded accumulation of old nonces.
    DELETE FROM public.x402_replay_claims
    WHERE expires_at <= clock_timestamp();

    FOR v_key IN SELECT DISTINCT unnest(p_keys) LOOP
      INSERT INTO public.x402_replay_claims
        (replay_key, claim_token, value, expires_at)
      VALUES
        (v_key, p_claim_token, p_value,
         clock_timestamp() + make_interval(secs => p_ttl_seconds))
      ON CONFLICT (replay_key) DO NOTHING;
      GET DIAGNOSTICS v_inserted = ROW_COUNT;
      IF v_inserted <> 1 THEN
        RAISE EXCEPTION 'replay claim conflict' USING ERRCODE = 'P0001';
      END IF;
    END LOOP;
    RETURN true;
  EXCEPTION
    WHEN SQLSTATE 'P0001' THEN
      RETURN false;
  END;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_x402_replay(
  p_keys text[],
  p_claim_token uuid
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted integer;
  v_expected integer;
BEGIN
  IF p_keys IS NULL OR cardinality(p_keys) = 0 OR p_claim_token IS NULL THEN
    RAISE EXCEPTION 'invalid replay release input' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.x402_replay_claims
  WHERE replay_key = ANY(p_keys) AND claim_token = p_claim_token;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  SELECT count(DISTINCT k) INTO v_expected FROM unnest(p_keys) AS k;
  RETURN v_deleted = v_expected;
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_x402_replay(
  p_keys text[],
  p_claim_token uuid,
  p_value text,
  p_ttl_seconds integer,
  p_tx_key text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_updated integer;
  v_expected integer;
  v_inserted integer;
BEGIN
  IF p_keys IS NULL OR cardinality(p_keys) = 0 OR p_claim_token IS NULL
     OR p_value IS NULL OR p_ttl_seconds IS NULL
     OR p_ttl_seconds < 1 OR p_ttl_seconds > 604800 THEN
    RAISE EXCEPTION 'invalid replay settlement input' USING ERRCODE = '22023';
  END IF;

  BEGIN
    UPDATE public.x402_replay_claims
    SET value = p_value,
        expires_at = clock_timestamp() + make_interval(secs => p_ttl_seconds)
    WHERE replay_key = ANY(p_keys)
      AND claim_token = p_claim_token
      AND expires_at > clock_timestamp();
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    SELECT count(DISTINCT k) INTO v_expected FROM unnest(p_keys) AS k;
    IF v_updated <> v_expected THEN
      RAISE EXCEPTION 'replay claim ownership lost' USING ERRCODE = 'P0001';
    END IF;

    IF p_tx_key IS NOT NULL AND NOT (p_tx_key = ANY(p_keys)) THEN
      DELETE FROM public.x402_replay_claims
      WHERE replay_key = p_tx_key AND expires_at <= clock_timestamp();
      INSERT INTO public.x402_replay_claims
        (replay_key, claim_token, value, expires_at)
      VALUES
        (p_tx_key, p_claim_token, p_value,
         clock_timestamp() + make_interval(secs => p_ttl_seconds))
      ON CONFLICT (replay_key) DO NOTHING;
      GET DIAGNOSTICS v_inserted = ROW_COUNT;
      IF v_inserted <> 1 THEN
        RAISE EXCEPTION 'transaction replay key already claimed' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    RETURN true;
  EXCEPTION
    WHEN SQLSTATE 'P0001' THEN
      RETURN false;
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_x402_replay(text[], uuid, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_x402_replay(text[], uuid, text, integer)
  TO service_role;
REVOKE ALL ON FUNCTION public.release_x402_replay(text[], uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_x402_replay(text[], uuid)
  TO service_role;
REVOKE ALL ON FUNCTION public.settle_x402_replay(text[], uuid, text, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_x402_replay(text[], uuid, text, integer, text)
  TO service_role;
