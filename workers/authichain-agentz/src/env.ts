/**
 * AgentZ receives its own identity material, bounded signed envelopes, broker
 * verification endpoint, and scoped READ/RUN API tokens. The full operator
 * token, credentials token, broker-only trust roots, and DB credentials are
 * never forwarded into the AgentZ process.
 */
export type AgentZSecretBindings = {
  AGENT_SECRET_READ?: string;
  AGENT_SECRET_RUN?: string;
  SUPABASE_URL?: string;
  AGENTZ_KEY_DIR?: string;
  SI_CYCLE_ENVELOPE_JSON?: string;
  SI_TASK_ENVELOPES_JSON?: string;
  SI_EVIDENCE_INVENTORY_JSON?: string;
  SI_REASONING_PLAN_JSON?: string;
  SI_OBJECTIVE?: string;
  SI_BROKER_URL?: string;
  SI_BROKER_PUBLIC_KEY?: string;
};

export function containerEnvFromBindings(
  bindings: AgentZSecretBindings
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of [
    "AGENT_SECRET_READ",
    "AGENT_SECRET_RUN",
    "SUPABASE_URL",
    "AGENTZ_KEY_DIR",
    "SI_CYCLE_ENVELOPE_JSON",
    "SI_TASK_ENVELOPES_JSON",
    "SI_EVIDENCE_INVENTORY_JSON",
    "SI_REASONING_PLAN_JSON",
    "SI_OBJECTIVE",
    "SI_BROKER_URL",
    "SI_BROKER_PUBLIC_KEY",
  ] as const) {
    const value = bindings[name];
    if (value) out[name] = value;
  }
  return out;
}
