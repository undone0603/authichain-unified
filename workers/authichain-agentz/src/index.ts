/**
 * authichain-agentz — Cloudflare Containers host for the AgentZ FastAPI.
 *
 *   claw.authichain.com  ──HTTP──►  this Worker  ──getContainer().fetch──►  uvicorn :8000
 *   agentz.authichain.com ────────────────────────────────────────────────────┘
 *
 * Keep Cloudflare Access on agentz.* and claw.*. Do not enable social publish.
 * OPENCLAW_GATEWAY_URL is owner-set on the claw Worker, not invented here.
 */

import { Container, getContainer } from "@cloudflare/containers";
import { containerEnvFromBindings } from "./env";

export interface Env {
  AGENTZ: DurableObjectNamespace<AgentZContainer>;
  AGENT_SECRET: string;
  SUPABASE_URL: string;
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
}

export class AgentZContainer extends Container<Env> {
  defaultPort = 8000;
  sleepAfter = "10m";
  enableInternet = true;
  pingEndpoint = "localhost/health";

  constructor(ctx: DurableObjectState, env: Env) {
    // The containers package types this argument as DurableObjectState<{}>.
    super(ctx as DurableObjectState<{}>, env);
    this.envVars = containerEnvFromBindings(env);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return getContainer(env.AGENTZ).fetch(request);
  },
};
