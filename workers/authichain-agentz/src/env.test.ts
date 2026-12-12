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

test("SUPABASE_SERVICE_KEY alias becomes SUPABASE_SERVICE_ROLE_KEY", () => {
  const env = containerEnvFromBindings({
    SUPABASE_SERVICE_KEY: "role-from-alias",
  });
  assert.equal(env.SUPABASE_SERVICE_ROLE_KEY, "role-from-alias");
  assert.equal(env.SUPABASE_SERVICE_KEY, "role-from-alias");
});

test("SUPABASE_SERVICE_ROLE_KEY wins over the alias", () => {
  const env = containerEnvFromBindings({
    SUPABASE_SERVICE_ROLE_KEY: "canonical",
    SUPABASE_SERVICE_KEY: "alias",
  });
  assert.equal(env.SUPABASE_SERVICE_ROLE_KEY, "canonical");
});

test("forwards the runtime source SHA binding", () => {
  const env = containerEnvFromBindings({ AGENTZ_SOURCE_SHA: "a".repeat(40) });
  assert.equal(env.AGENTZ_SOURCE_SHA, "a".repeat(40));
});

test("omits unset secrets so placeholders are not invented", () => {
  const env = containerEnvFromBindings({});
  assert.deepEqual(env, {});
});

test("API Dockerfile uses requirements-agentz.txt and uvicorn :8000", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const dockerfile = readFileSync(join(here, "..", "Dockerfile"), "utf8");
  assert.match(dockerfile, /COPY requirements-agentz\.txt/);
  assert.match(dockerfile, /ARG AGENTZ_BUILD_SOURCE_SHA/);
  assert.match(dockerfile, /COPY --chown=root:root agentz \.\/agentz/);
  assert.match(dockerfile, /chmod 0444/);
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
