/**
 * Map Worker secrets onto the env names agentz.core.credentials.get() reads.
 *
 * credentials.get keys → env vars:
 *   agent_secret         → AGENT_SECRET
 *   supabase_url         → SUPABASE_URL
 *   supabase_service_key → SUPABASE_SERVICE_ROLE_KEY
 *
 * Operators may also set SUPABASE_SERVICE_KEY (shorter alias). Either name
 * is forwarded as SUPABASE_SERVICE_ROLE_KEY so get("supabase_service_key") works.
 */
export type AgentZSecretBindings = {
  AGENT_SECRET?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SI_OWNER_SUBJECT?: string;
  SI_OWNER_ISSUER?: string;
  SI_OWNER_KEY_ID?: string;
  SI_OWNER_PUBLIC_KEY?: string;
  SI_APPRAISAL_PUBLIC_KEY?: string;
  SI_APPRAISAL_KEY_ID?: string;
  SI_APPRAISER_SUBJECT?: string;
  AGENTZ_KEY_DIR?: string;
  SI_CYCLE_ENVELOPE_JSON?: string;
  SI_TASK_ENVELOPES_JSON?: string;
  SI_EVIDENCE_INVENTORY_JSON?: string;
  SI_OBJECTIVE?: string;
  SI_AUDIENCE?: string;
  SI_REASONING_PLAN_JSON?: string;
};

export function containerEnvFromBindings(
  bindings: AgentZSecretBindings
): Record<string, string> {
  const out: Record<string, string> = {};
  if (bindings.AGENT_SECRET) {
    out.AGENT_SECRET = bindings.AGENT_SECRET;
  }
  if (bindings.SUPABASE_URL) {
    out.SUPABASE_URL = bindings.SUPABASE_URL;
  }
  const serviceKey =
    bindings.SUPABASE_SERVICE_ROLE_KEY || bindings.SUPABASE_SERVICE_KEY || "";
  if (serviceKey) {
    out.SUPABASE_SERVICE_ROLE_KEY = serviceKey;
    out.SUPABASE_SERVICE_KEY = serviceKey;
  }
  // SI authority keys are owner/appraiser trust roots. Forward only explicit
  // Worker secrets; never derive them from AgentZ identity or a model response.
  for (const name of [
    "SI_OWNER_SUBJECT",
    "SI_OWNER_ISSUER",
    "SI_OWNER_KEY_ID",
    "SI_OWNER_PUBLIC_KEY",
    "SI_APPRAISAL_PUBLIC_KEY",
    "SI_APPRAISAL_KEY_ID",
    "SI_APPRAISER_SUBJECT",
    "AGENTZ_KEY_DIR",
    "SI_CYCLE_ENVELOPE_JSON",
    "SI_TASK_ENVELOPES_JSON",
    "SI_EVIDENCE_INVENTORY_JSON",
    "SI_OBJECTIVE",
    "SI_AUDIENCE",
    "SI_REASONING_PLAN_JSON",
  ] as const) {
    const value = bindings[name];
    if (value) out[name] = value;
  }
  return out;
}
