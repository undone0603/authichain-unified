-- Tighten the SI authority tables against inherited/default grants.
-- AgentZ needs SELECT/INSERT only. No app role or service role may update,
-- delete, truncate, alter triggers, or grant privileges on these tables.
REVOKE ALL PRIVILEGES ON TABLE public.si_delegation_revocations
  FROM PUBLIC, anon, authenticated, authichain_app, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.si_task_nonces
  FROM PUBLIC, anon, authenticated, authichain_app, service_role;

GRANT SELECT, INSERT ON TABLE public.si_delegation_revocations TO service_role;
GRANT SELECT, INSERT ON TABLE public.si_task_nonces TO service_role;

CREATE OR REPLACE FUNCTION public.si_authority_no_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'SI authority tables cannot be truncated';
END;
$$;

DROP TRIGGER IF EXISTS si_delegation_revocations_no_truncate ON public.si_delegation_revocations;
CREATE TRIGGER si_delegation_revocations_no_truncate
  BEFORE TRUNCATE ON public.si_delegation_revocations
  FOR EACH STATEMENT EXECUTE FUNCTION public.si_authority_no_truncate();

DROP TRIGGER IF EXISTS si_task_nonces_no_truncate ON public.si_task_nonces;
CREATE TRIGGER si_task_nonces_no_truncate
  BEFORE TRUNCATE ON public.si_task_nonces
  FOR EACH STATEMENT EXECUTE FUNCTION public.si_authority_no_truncate();
