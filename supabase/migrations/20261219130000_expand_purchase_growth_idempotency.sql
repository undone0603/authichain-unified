-- Expand the server-only, idempotent growth writer to every paid loop.
--
-- Deploy this migration before deploying the Stripe webhook code that calls
-- growth_record_event_idempotent for DPP and Passport purchases. It preserves
-- the existing Starter checkout_abandoned event and purchase event contract.
-- The Stripe Checkout Session ID is SHA-256 hashed by the webhook and used as
-- the stable per-event idempotency key, so retries cannot duplicate purchase
-- analytics after the catalog grant has already succeeded.
--
-- This is a staged migration. Do not apply it until the protected release
-- sequence and post-release server-credential RPC verification are complete.

CREATE OR REPLACE FUNCTION public.growth_record_event_idempotent(
  p_event text,
  p_loop text,
  p_sku text,
  p_founder boolean,
  p_email_hash text,
  p_occurred_at timestamptz,
  p_idempotency_key text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_event IS NULL OR p_loop IS NULL OR p_sku IS NULL OR NOT (
    (
      p_loop = 'loop_03_qron_starter'
      AND p_sku = 'starter'
      AND p_event IN ('checkout_abandoned', 'purchase_starter_succeeded')
    )
    OR (
      p_loop = 'loop_02_dpp_check'
      AND p_sku = 'dpp_readiness'
      AND p_event = 'purchase_dpp_succeeded'
    )
    OR (
      p_loop = 'loop_01_passport_scan'
      AND p_sku = 'strainchain_passport'
      AND p_event = 'purchase_passport_succeeded'
    )
  ) THEN
    RAISE EXCEPTION 'invalid_idempotent_growth_event'
      USING ERRCODE = '22023';
  END IF;

  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'idempotency_key_must_be_sha256_hex'
      USING ERRCODE = '22023';
  END IF;

  IF p_email_hash IS NOT NULL AND p_email_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'email_hash_must_be_sha256_hex'
      USING ERRCODE = '22023';
  END IF;

  IF p_occurred_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'occurred_at_in_future'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.growth_loop_events
    (event, loop, sku, founder, email_hash, occurred_at, idempotency_key)
  VALUES
    (
      p_event,
      p_loop,
      p_sku,
      coalesce(p_founder, false),
      p_email_hash,
      coalesce(p_occurred_at, now()),
      p_idempotency_key
    )
  ON CONFLICT (event, idempotency_key)
    WHERE idempotency_key IS NOT NULL
    DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.growth_record_event_idempotent(
  text, text, text, boolean, text, timestamptz, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.growth_record_event_idempotent(
  text, text, text, boolean, text, timestamptz, text
) TO service_role;
