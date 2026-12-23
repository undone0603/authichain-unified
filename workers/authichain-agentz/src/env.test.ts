/**
 * Guard the credentials.get() env mapping so a rename cannot silently
 * starve the FastAPI process of AGENT_SECRET / SUPABASE_*.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { containerEnvFromBindings } from "./env.ts";

test("forwards AGENT_SECRET and SUPABASE_URL unchanged", () => {
  const env = containerEnvFromBindings({
    AGENT_SECRET: "s",
    SUPABASE_URL: "https://example.supabase.co",
  });
  assert.equal(env.AGENT_SECRET, "s");
  assert.equal(env.SUPABASE_URL, "https://example.supabase.co");
});

test("does not forward broker-only service credentials or trust roots into AgentZ", () => {
  const env = containerEnvFromBindings({
    AGENT_SECRET: "agent-secret",
    SUPABASE_URL: "https://example.supabase.co",
    AGENTZ_KEY_DIR: "/run/agentz-key",
    SI_BROKER_URL: "https://si-broker.authichain.com",
    SI_BROKER_PUBLIC_KEY: "broker-public-key",
    SUPABASE_SERVICE_ROLE_KEY: "must-not-forward",
    SI_OWNER_PUBLIC_KEY: "must-not-forward",
    SI_APPRAISAL_PUBLIC_KEY: "must-not-forward",
    SI_APPRAISER_PUBLIC_KEY: "must-not-forward",
    SI_APPRAISER_KEY_ID: "must-not-forward",
    SI_APPRAISER_SUBJECT: "must-not-forward",
    SI_BROKER_PRIVATE_KEY: "must-not-forward",
    SI_BROKER_DB_LOGIN: "must-not-forward",
    SI_AGENT_PUBLIC_KEY: "must-not-forward",
    SI_OWNER_ISSUER: "must-not-forward",
    SI_OWNER_KEY_ID: "must-not-forward",
  } as any);
  assert.equal(env.AGENT_SECRET, "agent-secret");
  assert.equal(env.SI_BROKER_URL, "https://si-broker.authichain.com");
  assert.equal(env.SI_BROKER_PUBLIC_KEY, "broker-public-key");
  assert.equal(env.SUPABASE_SERVICE_ROLE_KEY, undefined);
  assert.equal(env.SI_OWNER_PUBLIC_KEY, undefined);
  assert.equal(env.SI_APPRAISAL_PUBLIC_KEY, undefined);
  assert.equal(env.SI_APPRAISER_PUBLIC_KEY, undefined);
  assert.equal(env.SI_APPRAISER_KEY_ID, undefined);
  assert.equal(env.SI_APPRAISER_SUBJECT, undefined);
  assert.equal(env.SI_BROKER_PRIVATE_KEY, undefined);
  assert.equal(env.SI_BROKER_DB_LOGIN, undefined);
  assert.equal(env.SI_AGENT_PUBLIC_KEY, undefined);
  assert.equal(env.SI_OWNER_ISSUER, undefined);
  assert.equal(env.SI_OWNER_KEY_ID, undefined);
});

test("forwards owner-signed SI autonomy envelopes without inventing defaults", () => {
  const env = containerEnvFromBindings({
    SI_CYCLE_ENVELOPE_JSON: '{"task_id":"cycle"}',
    SI_TASK_ENVELOPES_JSON: '{"launch_observe":{"task_id":"observe"}}',
    SI_EVIDENCE_INVENTORY_JSON: '[{"evidence_id":"repo-source"}]',
    SI_OBJECTIVE: "read-only observation",
    SI_REASONING_PLAN_JSON: '{"plan_digest":"sha256:abc"}',
  });
  assert.equal(env.SI_CYCLE_ENVELOPE_JSON, '{"task_id":"cycle"}');
  assert.equal(env.SI_TASK_ENVELOPES_JSON, '{"launch_observe":{"task_id":"observe"}}');
  assert.equal(env.SI_EVIDENCE_INVENTORY_JSON, '[{"evidence_id":"repo-source"}]');
  assert.equal(env.SI_OBJECTIVE, "read-only observation");
  assert.equal(env.SI_REASONING_PLAN_JSON, '{"plan_digest":"sha256:abc"}');
});

test("omits unset secrets so placeholders are not invented", () => {
  const env = containerEnvFromBindings({});
  assert.deepEqual(env, {});
});

test("API Dockerfile uses requirements-agentz.txt and uvicorn :8000", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const dockerfile = readFileSync(join(here, "..", "Dockerfile"), "utf8");
  assert.match(dockerfile, /COPY requirements-agentz\.txt/);
  assert.match(dockerfile, /playwright install-deps chromium/);
  assert.match(dockerfile, /playwright install chromium/);
  assert.match(dockerfile, /^USER agentz/m);
  assert.match(dockerfile, /ARG AGENTZ_UID=10001/);
  assert.match(dockerfile, /chgrp -R 0/);
  assert.match(dockerfile, /chmod -R g=u/);
  assert.match(dockerfile, /XDG_CONFIG_HOME=\/app\/\.xdg\/config/);
  assert.match(dockerfile, /BROWSER_USE_CONFIG_DIR=\/app\/\.xdg\/config\/browseruse/);
  assert.doesNotMatch(dockerfile, /chmod -R 777/);
  assert.doesNotMatch(dockerfile, /playwright install firefox/);
  assert.doesNotMatch(dockerfile, /playwright install webkit/);
  assert.match(dockerfile, /EXPOSE 8000/);
  assert.match(
    dockerfile,
    /CMD \["uvicorn", "agentz\.api\.main:app", "--host", "0\.0\.0\.0", "--port", "8000"\]/
  );
  const wrangler = readFileSync(join(here, "..", "wrangler.jsonc"), "utf8");
  assert.match(wrangler, /"image":\s*"\.\/Dockerfile"/);
  assert.match(wrangler, /"image_build_context":\s*"\.\.\/\.\."/);
  const worker = readFileSync(join(here, "index.ts"), "utf8");
  assert.match(worker, /defaultPort = 8000/);
});
