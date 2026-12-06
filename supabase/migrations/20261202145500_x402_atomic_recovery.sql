-- Shared, permanent authorization claim and receipt ledger. Apply only via protected release.
-- Intentionally unseeded: an independently verified operator must configure
-- the existing production cap and verify-tier price through protected review.
-- supabase-grants-exempt: public.x402_atomic_policy SECURITY DEFINER RPC-only; direct table privileges intentionally revoked from all roles; access only through x402_atomic_recovery
CREATE TABLE public.x402_atomic_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 cap_atomic bigint NOT NULL CHECK (cap_atomic>0),
 verify_atomic bigint NOT NULL CHECK (verify_atomic>0)
);
ALTER TABLE public.x402_atomic_policy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.x402_atomic_policy FROM PUBLIC,anon,authenticated,service_role;
-- supabase-grants-exempt: public.x402_atomic_claims SECURITY DEFINER RPC-only; direct table privileges intentionally revoked from all roles; access only through x402_atomic_recovery
CREATE TABLE public.x402_atomic_claims (
 k text PRIMARY KEY CHECK (k ~ '^8453:0x[0-9a-f]{40}:0x[0-9a-f]{40}:0x[0-9a-f]{64}$'),
 amount_atomic bigint NOT NULL CHECK (amount_atomic > 0),
 binding text NOT NULL CHECK (length(binding) BETWEEN 1 AND 4096),
 body jsonb, tx text UNIQUE CHECK (tx ~ '^0x[0-9a-f]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz,
 CHECK ((body IS NULL) = (tx IS NULL))
);
-- supabase-grants-exempt: public.x402_recovery_challenges SECURITY DEFINER RPC-only; direct table privileges intentionally revoked from all roles; access only through x402_atomic_recovery
CREATE TABLE public.x402_recovery_challenges (
 c uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 k text NOT NULL REFERENCES public.x402_atomic_claims(k),
 expires timestamptz NOT NULL DEFAULT (now()+interval '120 seconds'),
 used boolean NOT NULL DEFAULT false
);
ALTER TABLE public.x402_atomic_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.x402_recovery_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.x402_atomic_claims,public.x402_recovery_challenges FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.x402_atomic_recovery(p_op text,p_key text,p_binding text DEFAULT NULL,p_challenge uuid DEFAULT NULL,p_body jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v public.x402_atomic_claims%ROWTYPE; c uuid; n integer; t text;
 payer text; amount bigint; cap bigint; verify_amount bigint; reserved numeric; legacy numeric; policy_cap bigint; policy_verify bigint;
BEGIN
 IF p_op='claim' THEN
  payer:=split_part(p_key,':',3);
  amount:=(p_body->>'amountAtomic')::bigint;
  cap:=(p_body->>'capAtomic')::bigint;
  verify_amount:=(p_body->>'verifyAtomic')::bigint;
  IF payer !~ '^0x[0-9a-f]{40}$' OR amount IS NULL OR cap IS NULL OR verify_amount IS NULL
    OR amount<=0 OR cap<=0 OR verify_amount<=0 OR amount>cap THEN
   RAISE EXCEPTION 'invalid spend reservation';
  END IF;
  SELECT cap_atomic,verify_atomic INTO policy_cap,policy_verify
   FROM public.x402_atomic_policy WHERE singleton FOR SHARE;
  IF NOT FOUND OR cap<>policy_cap OR verify_amount<>policy_verify THEN
   RAISE EXCEPTION 'atomic spend policy unavailable or mismatched';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('x402:base:payer:'||payer,0));
  IF EXISTS(SELECT 1 FROM public.x402_atomic_claims WHERE k=p_key) THEN RETURN 'false'::jsonb; END IF;
  SELECT COALESCE(sum(amount_atomic),0) INTO reserved FROM public.x402_atomic_claims
   WHERE split_part(k,':',3)=payer AND (completed_at IS NULL OR completed_at>clock_timestamp()-interval '24 hours');
  -- Conservative transition: existing legacy spend is counted as well as reservations.
  -- New legacy ledger entries may be double-counted until migration completes, never under-counted.
  SELECT COALESCE(sum(CASE workflow_name WHEN 'x402_spend_ping' THEN 10000
    WHEN 'x402_spend_evidence' THEN 100000 ELSE verify_amount END),0) INTO legacy
   FROM public.automation_logs WHERE lower(payload::text)=payer
   AND workflow_name IN ('x402_spend','x402_spend_ping','x402_spend_evidence')
   AND created_at>(clock_timestamp()-interval '24 hours') AT TIME ZONE 'UTC';
  IF reserved+legacy+amount>cap THEN RETURN 'false'::jsonb; END IF;
  INSERT INTO public.x402_atomic_claims(k,binding,amount_atomic) VALUES(p_key,p_binding,amount) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n=ROW_COUNT;
  RETURN to_jsonb(n=1);
 END IF;
 SELECT * INTO v FROM public.x402_atomic_claims WHERE k=p_key FOR UPDATE;
 IF NOT FOUND OR v.binding IS DISTINCT FROM p_binding THEN
  IF p_op='read' THEN RETURN 'null'::jsonb; END IF;
  IF p_op='valid' THEN RETURN 'false'::jsonb; END IF;
  RAISE EXCEPTION 'claim mismatch';
 END IF;
 IF p_op='read' THEN RETURN COALESCE(v.body,'null'::jsonb); END IF;
 IF p_op='issue' THEN
  INSERT INTO public.x402_recovery_challenges(k) VALUES(p_key) RETURNING public.x402_recovery_challenges.c INTO c;
  RETURN to_jsonb(c);
 END IF;
 IF p_op='valid' THEN
  RETURN to_jsonb(EXISTS(SELECT 1 FROM public.x402_recovery_challenges WHERE x402_recovery_challenges.c=p_challenge AND k=p_key AND NOT used AND expires>clock_timestamp()));
 END IF;
 IF p_op='finish' THEN
  UPDATE public.x402_recovery_challenges SET used=true WHERE x402_recovery_challenges.c=p_challenge AND k=p_key AND NOT used AND expires>clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid challenge'; END IF;
  t:=p_body->>'txHash';
  IF t IS NULL OR t !~ '^0x[0-9a-f]{64}$' OR jsonb_typeof(p_body)<>'object' THEN RAISE EXCEPTION 'invalid receipt'; END IF;
  IF v.tx IS NOT NULL AND v.tx<>t THEN RAISE EXCEPTION 'conflicting transaction'; END IF;
  IF v.body IS NULL THEN
   UPDATE public.x402_atomic_claims SET body=p_body,tx=t,completed_at=clock_timestamp() WHERE k=p_key;
   RETURN p_body;
  END IF;
  RETURN v.body;
 END IF;
 RAISE EXCEPTION 'invalid operation';
END $$;
REVOKE ALL ON FUNCTION public.x402_atomic_recovery(text,text,text,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.x402_atomic_recovery(text,text,text,uuid,jsonb) TO service_role;
