-- Shared, atomic AgentZ workflow budget ledger.
-- This closes the runs.jsonl gap: GitHub Actions checkout cleanup removes
-- workspace logs, so a missing local file must never mean a $0 spend balance.
-- Data is written only through service_role-executable SECURITY DEFINER RPCs.
-- No provider-payment credential, request payload, or personal information is stored.
-- supabase-grants-exempt: public.agentz_workflow_budget_runs RPC-only table accessed via service_role-executable SECURITY DEFINER functions; direct table grants intentionally prohibited.

CREATE TABLE IF NOT EXISTS public.agentz_workflow_budget_runs (
  run_id uuid PRIMARY KEY,
  workflow_id text NOT NULL CHECK (length(workflow_id) BETWEEN 1 AND 128),
  state text NOT NULL CHECK (state IN ('reserved', 'settled')),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz,
  reserved_usd numeric(14,6) NOT NULL DEFAULT 0 CHECK (reserved_usd >= 0),
  actual_cost_usd numeric(14,6) CHECK (actual_cost_usd IS NULL OR actual_cost_usd >= 0),
  daily_limit_usd numeric(14,6) NOT NULL CHECK (daily_limit_usd > 0),
  result_status text CHECK (
    result_status IS NULL OR
    result_status IN ('ok', 'skipped', 'failed', 'blocked', 'interrupted')
  ),
  CHECK (
    (state = 'reserved' AND settled_at IS NULL AND actual_cost_usd IS NULL
      AND result_status IS NULL AND reserved_usd > 0)
    OR
    (state = 'settled' AND settled_at IS NOT NULL AND actual_cost_usd IS NOT NULL
      AND result_status IS NOT NULL AND reserved_usd = 0)
  )
);

CREATE INDEX IF NOT EXISTS agentz_workflow_budget_runs_spend_idx
  ON public.agentz_workflow_budget_runs(workflow_id, settled_at)
  WHERE state = 'settled';

CREATE INDEX IF NOT EXISTS agentz_workflow_budget_runs_reserved_idx
  ON public.agentz_workflow_budget_runs(workflow_id, started_at)
  WHERE state = 'reserved';

ALTER TABLE public.agentz_workflow_budget_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agentz_workflow_budget_runs
  FROM PUBLIC, anon, authenticated, service_role;
-- RPC-only table. No browser, authenticated-user or direct service-role table access.

CREATE OR REPLACE FUNCTION public.agentz_workflow_budget_reserve(
  p_run_id uuid,
  p_workflow_id text,
  p_daily_limit_usd numeric
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $body$
DECLARE
  v_existing public.agentz_workflow_budget_runs%ROWTYPE;
  v_day_start timestamptz;
  v_spent numeric(14,6);
  v_reserved numeric(14,6);
  v_remaining numeric(14,6);
BEGIN
  IF p_run_id IS NULL
    OR p_workflow_id IS NULL
    OR length(btrim(p_workflow_id)) NOT BETWEEN 1 AND 128
    OR p_daily_limit_usd IS NULL
    OR p_daily_limit_usd <= 0
    OR p_daily_limit_usd > 1000000 THEN
    RAISE EXCEPTION 'agentz_budget_invalid_reservation';
  END IF;

  -- Serialize every admission for this workflow, including runs crossing UTC midnight.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_workflow_id, 0));

  SELECT * INTO v_existing
  FROM public.agentz_workflow_budget_runs
  WHERE run_id = p_run_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.workflow_id <> p_workflow_id THEN
      RAISE EXCEPTION 'agentz_budget_run_id_workflow_mismatch';
    END IF;
    IF v_existing.state = 'reserved' THEN
      RETURN jsonb_build_object(
        'approved', true,
        'run_id', p_run_id,
        'workflow_id', p_workflow_id,
        'reserved_usd', v_existing.reserved_usd,
        'idempotent_replay', true
      );
    END IF;
    RETURN jsonb_build_object(
      'approved', false,
      'reason', 'run_already_settled',
      'run_id', p_run_id
    );
  END IF;

  v_day_start := date_trunc('day', timezone('UTC', clock_timestamp())) AT TIME ZONE 'UTC';

  SELECT COALESCE(sum(actual_cost_usd), 0)
    INTO v_spent
  FROM public.agentz_workflow_budget_runs
  WHERE workflow_id = p_workflow_id
    AND state = 'settled'
    AND settled_at >= v_day_start
    AND settled_at < v_day_start + interval '1 day';

  -- Hold the full remaining balance while one run is active. This prevents
  -- concurrent runs from each spending against the same apparent remainder.
  SELECT COALESCE(sum(reserved_usd), 0)
    INTO v_reserved
  FROM public.agentz_workflow_budget_runs
  WHERE workflow_id = p_workflow_id
    AND state = 'reserved';

  v_remaining := p_daily_limit_usd - v_spent - v_reserved;
  IF v_remaining <= 0 THEN
    RETURN jsonb_build_object(
      'approved', false,
      'reason', 'daily_budget_exhausted',
      'spent_usd', v_spent,
      'reserved_usd', v_reserved,
      'remaining_usd', 0
    );
  END IF;

  INSERT INTO public.agentz_workflow_budget_runs (
    run_id, workflow_id, state, reserved_usd, daily_limit_usd
  ) VALUES (
    p_run_id, p_workflow_id, 'reserved', v_remaining, p_daily_limit_usd
  );

  RETURN jsonb_build_object(
    'approved', true,
    'run_id', p_run_id,
    'workflow_id', p_workflow_id,
    'spent_usd', v_spent,
    'reserved_usd', v_remaining,
    'remaining_usd', v_remaining,
    'idempotent_replay', false
  );
END;
$body$;

CREATE OR REPLACE FUNCTION public.agentz_workflow_budget_finish(
  p_run_id uuid,
  p_actual_cost_usd numeric,
  p_result_status text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $body$
DECLARE
  v_row public.agentz_workflow_budget_runs%ROWTYPE;
  v_over_budget boolean;
BEGIN
  IF p_run_id IS NULL
    OR p_actual_cost_usd IS NULL
    OR p_actual_cost_usd < 0
    OR p_actual_cost_usd > 1000000
    OR p_result_status IS NULL
    OR p_result_status NOT IN ('ok', 'skipped', 'failed', 'blocked', 'interrupted') THEN
    RAISE EXCEPTION 'agentz_budget_invalid_completion';
  END IF;

  SELECT * INTO v_row
  FROM public.agentz_workflow_budget_runs
  WHERE run_id = p_run_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'agentz_budget_reservation_not_found';
  END IF;

  IF v_row.state = 'settled' THEN
    IF v_row.actual_cost_usd = p_actual_cost_usd
      AND v_row.result_status = p_result_status THEN
      RETURN jsonb_build_object(
        'status', 'settled',
        'idempotent_replay', true,
        'actual_cost_usd', v_row.actual_cost_usd
      );
    END IF;
    RAISE EXCEPTION 'agentz_budget_completion_conflict';
  END IF;

  UPDATE public.agentz_workflow_budget_runs
  SET state = 'settled',
      settled_at = clock_timestamp(),
      reserved_usd = 0,
      actual_cost_usd = p_actual_cost_usd,
      result_status = p_result_status
  WHERE run_id = p_run_id;

  v_over_budget := p_actual_cost_usd > v_row.reserved_usd;
  RETURN jsonb_build_object(
    'status', 'settled',
    'idempotent_replay', false,
    'actual_cost_usd', p_actual_cost_usd,
    'reserved_usd', v_row.reserved_usd,
    'over_reserved_amount', v_over_budget
  );
END;
$body$;

REVOKE ALL ON FUNCTION public.agentz_workflow_budget_reserve(uuid, text, numeric)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.agentz_workflow_budget_finish(uuid, numeric, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agentz_workflow_budget_reserve(uuid, text, numeric)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.agentz_workflow_budget_finish(uuid, numeric, text)
  TO service_role;
