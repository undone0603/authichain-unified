import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  selectAutoDeployWorkers,
  AUTO_DEPLOY_ALLOWLIST,
  expandSharedWorkerDirs,
} from "./select-autodeploy-workers.mjs";

// This is the Review Focus case from
// docs/superpowers/plans/2026-09-30-gs1-resolver-autonomous-ops.md: a push
// that touches an allow-listed worker's dir alongside another worker's dir
// in the same commit must deploy only the allow-listed one.
test("selectAutoDeployWorkers narrows to only the allow-listed worker on a mixed-path push", () => {
  const result = selectAutoDeployWorkers(
    ["gs1-resolver", "authichain-com"],
    ["gs1-resolver"]
  );
  assert.deepEqual(result, ["gs1-resolver"]);
});

test("selectAutoDeployWorkers returns empty when only unrelated workers changed", () => {
  const result = selectAutoDeployWorkers(
    ["authichain-com", "qron-space"],
    ["gs1-resolver"]
  );
  assert.deepEqual(result, []);
});

test("selectAutoDeployWorkers returns the worker when it's the only thing changed", () => {
  const result = selectAutoDeployWorkers(["gs1-resolver"], ["gs1-resolver"]);
  assert.deepEqual(result, ["gs1-resolver"]);
});

test("selectAutoDeployWorkers returns empty on an empty changed-dirs list", () => {
  assert.deepEqual(selectAutoDeployWorkers([], ["gs1-resolver"]), []);
});

test("selectAutoDeployWorkers never returns a worker not on the allowlist, even if it changed", () => {
  // Guards against a future edit accidentally widening this to "anything
  // that changed" instead of "anything that changed AND is allow-listed".
  const result = selectAutoDeployWorkers(
    ["authichain-com", "gs1-resolver", "qron-space"],
    ["gs1-resolver"]
  );
  assert.deepEqual(result, ["gs1-resolver"]);
  assert.equal(result.includes("authichain-com"), false);
  assert.equal(result.includes("qron-space"), false);
});

test("selectAutoDeployWorkers preserves allowlist order, not changed-dirs order", () => {
  const result = selectAutoDeployWorkers(
    ["worker-b", "worker-a"],
    ["worker-a", "worker-b"]
  );
  assert.deepEqual(result, ["worker-a", "worker-b"]);
});

test("a workers/_shared-only change redeploys sister sites but not protected authichain-com", () => {
  const expanded = expandSharedWorkerDirs(["_shared"]);
  const shipped = selectAutoDeployWorkers(expanded, AUTO_DEPLOY_ALLOWLIST);
  assert.deepEqual(shipped, [
    "qron-space",
    "strainchain-io",
    "govchain-us",
  ]);
});

test("expandSharedWorkerDirs leaves a normal worker diff alone", () => {
  assert.deepEqual(expandSharedWorkerDirs(["gs1-resolver"]), ["gs1-resolver"]);
});

test("the production allowlist ships the public workers and not paid or archived ones", () => {
  for (const worker of [
    "authichain-api",
    "authichain-api-gateway",
    "qron-space",
    "strainchain-io",
    "govchain-us",
    "gs1-resolver",
    "dpp-fulfillment",
  ]) {
    assert.equal(AUTO_DEPLOY_ALLOWLIST.includes(worker), true, worker);
  }
  assert.equal(AUTO_DEPLOY_ALLOWLIST.includes("authichain-agentz"), false);
  assert.equal(AUTO_DEPLOY_ALLOWLIST.includes("authichain-verify-worker"), false);
  assert.equal(AUTO_DEPLOY_ALLOWLIST.includes("passport-demo"), false);
  const shipped = selectAutoDeployWorkers(
    ["authichain-com", "passport-demo", "gs1-resolver"],
    AUTO_DEPLOY_ALLOWLIST
  );
  assert.deepEqual(shipped, ["gs1-resolver"]);
  assert.equal(AUTO_DEPLOY_ALLOWLIST.includes("authichain-com"), false);
});

// A payment-fix merge may not publish the Stripe Worker by itself.
test("stripe-webhook is not in the push auto-deploy allowlist", () => {
  assert.equal(AUTO_DEPLOY_ALLOWLIST.includes("stripe-webhook"), false);
  assert.deepEqual(selectAutoDeployWorkers(["stripe-webhook"], AUTO_DEPLOY_ALLOWLIST), []);
});

test("generic worker deployment is manual-only and requires one exact-main target", () => {
  const source = readFileSync(
    new URL("../../.github/workflows/deploy-workers.yml", import.meta.url),
    "utf8"
  );
  const onBlock = source.match(/^on:\\n([\\s\\S]*?)(?=^(?:concurrency|permissions|jobs):)/m)?.[1];
  assert.ok(onBlock);
  assert.match(onBlock, /^  workflow_dispatch:/m);
  assert.doesNotMatch(onBlock, /^  push:/m);
  assert.match(source, /expected_sha:/);
  assert.match(source, /REF_PROTECTED/);
  assert.match(source, /worker is required; broad matrix deployment is disabled/);
  assert.doesNotMatch(source, /deploy_agentz_containers/);
});

test("generic worker deployment is one exact-main target behind the protected environment", () => {
  const source = readFileSync(
    new URL("../../.github/workflows/deploy-workers.yml", import.meta.url),
    "utf8"
  );
  assert.ok(source.includes('description: "Single worker directory under workers/ to deploy."'));
  assert.ok(source.includes("expected_sha:"));
  assert.ok(source.includes('test "${REF}" = "refs/heads/main"'));
  assert.ok(source.includes("github.ref_protected"));
  assert.ok(source.includes("verifyLive"));
  assert.ok(source.includes("name: production-cloudflare"));
  assert.ok(source.includes("authichain-verify-worker"));
  assert.ok(source.includes("authichain-agentz"));
  assert.equal(source.includes("deploy_agentz_containers"), false);
  assert.ok(source.includes("worker is required; broad matrix deployment is disabled"));
});
