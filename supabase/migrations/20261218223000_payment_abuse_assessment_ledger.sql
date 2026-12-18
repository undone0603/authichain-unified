-- Durable shadow-mode assessment ledger.
-- Every assessment is tied to one already-verified Stripe event and records
-- the exact policy version and explainable reasons that produced the score.

CREATE TABLE IF NOT EXISTS public.payment_abuse_assessments (
  stripe_event_id text PRIMARY KEY
    REFERENCES public.payment_abuse_events(stripe_event_id)
    ON DELETE CASCADE,
  policy_version text NOT NULL,
  score smallint NOT NULL CHECK (score BETWEEN 0 AND 100),
  proposed_action text NOT NULL CHECK (
    proposed_action IN ('allow', 'challenge', 'cooldown', 'manual_review', 'block_attempt')
  ),
  hard_stop boolean NOT NULL,
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(reasons) = 'array'
  ),
  evaluation_mode text NOT NULL DEFAULT 'shadow_only' CHECK (
    evaluation_mode = 'shadow_only'
  ),
  evaluated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_abuse_assessments_score_time_idx
  ON public.payment_abuse_assessments (score DESC, evaluated_at DESC);

CREATE INDEX IF NOT EXISTS payment_abuse_assessments_action_time_idx
  ON public.payment_abuse_assessments (proposed_action, evaluated_at DESC);

ALTER TABLE public.payment_abuse_assessments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.payment_abuse_assessments
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.payment_abuse_assessments
  TO service_role;
