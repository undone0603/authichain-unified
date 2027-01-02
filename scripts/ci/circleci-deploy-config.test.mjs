import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checkCircleciContexts,
  circleciWorkflowJobs,
  contextKeyLines,
  CIRCLECI_DEPLOY_CONTEXT,
  CIRCLECI_DEPLOY_GATES,
} from "./check-deploy-invariants.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const QUALITY = readFileSync(path.join(REPO_ROOT, ".circleci", "config.yml"), "utf8");
const DEPLOY = readFileSync(path.join(REPO_ROOT, ".circleci", "deploy.yml"), "utf8");

function check(deploy = DEPLOY, quality = QUALITY) {
  const root = mkdtempSync(path.join(os.tmpdir(), "circleci-ctx-"));
  mkdirSync(path.join(root, ".circleci"));
  if (quality !== null) writeFileSync(path.join(root, ".circleci", "config.yml"), quality);
  if (deploy !== null) writeFileSync(path.join(root, ".circleci", "deploy.yml"), deploy);
  try {
    return checkCircleciContexts(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
function replaceOnce(text, from, to) {
  assert.ok(text.includes(from), "fixture text not found: " + from);
  return text.replace(from, to);
}

test("the committed CircleCI configs satisfy the credential boundary", () => {
  assert.deepEqual(checkCircleciContexts(REPO_ROOT), []);
});

test("quality pipeline keeps its no-deploy, no-context header and has no context", () => {
  assert.match(QUALITY, /^# Credential-free quality checks only\. This configuration does not deploy\./);
  assert.deepEqual(contextKeyLines(QUALITY), []);
  assert.doesNotMatch(QUALITY, /wrangler|CLOUDFLARE_API_TOKEN/);
});

test("a context in config.yml is rejected", () => {
  const bad = replaceOnce(QUALITY, "      - quality:\n          filters: *quality-branches",
    "      - quality:\n          context: cloudflare-production\n          filters: *quality-branches");
  assert.match(check(DEPLOY, bad).join(" "), /config\.yml:\d+: the quality pipeline must stay credential-free/);
});

test("deploy.yml: only deploy-* jobs carry exactly the cloudflare-production context", () => {
  const { entries } = circleciWorkflowJobs(DEPLOY);
  const withContext = entries.filter(e => e.keys.context).map(e => e.name);
  const deploys = entries.filter(e => e.name.startsWith("deploy-")).map(e => e.name);
  assert.deepEqual(withContext, deploys);
  assert.deepEqual(deploys, ["deploy-authichain-com", "deploy-authichain-edge-router", "deploy-manufacturer-status"]);
  assert.equal(CIRCLECI_DEPLOY_CONTEXT, "cloudflare-production");
  assert.deepEqual(CIRCLECI_DEPLOY_GATES, ["hold", "release-policy", "gitleaks"]);
});

test("a context on a gate job is rejected", () => {
  const bad = replaceOnce(DEPLOY, "      - gitleaks:\n", "      - gitleaks:\n          context: cloudflare-production\n");
  assert.match(check(bad).join(" "), /gitleaks carries a context; only deploy-\* jobs may/);
});

test("a context declared outside a workflow job entry is rejected", () => {
  const bad = replaceOnce(DEPLOY, "  gitleaks:\n    executor: node\n", "  gitleaks:\n    executor: node\n    context: cloudflare-production\n");
  assert.match(check(bad).join(" "), /context is declared outside a deploy-\* workflow job entry/);
});

test("a different or extra context on a deploy job is rejected", () => {
  const other = replaceOnce(DEPLOY, "          context: cloudflare-production\n          serial-group: << pipeline.project.slug >>/deploy-authichain-com",
    "          context: [cloudflare-production, org-global]\n          serial-group: << pipeline.project.slug >>/deploy-authichain-com");
  assert.match(check(other).join(" "), /deploy-authichain-com context must be exactly cloudflare-production/);
  const missing = replaceOnce(DEPLOY, "          context: cloudflare-production\n          serial-group: << pipeline.project.slug >>/deploy-manufacturer-status",
    "          serial-group: << pipeline.project.slug >>/deploy-manufacturer-status");
  assert.match(check(missing).join(" "), /deploy-manufacturer-status has no cloudflare-production context/);
});

test("every deploy job must require hold, release-policy and gitleaks", () => {
  for (const gate of CIRCLECI_DEPLOY_GATES) {
    const kept = CIRCLECI_DEPLOY_GATES.filter(g => g !== gate).join(", ");
    const bad = replaceOnce(DEPLOY,
      "      - deploy-authichain-edge-router:\n          requires: [hold, release-policy, gitleaks]",
      `      - deploy-authichain-edge-router:\n          requires: [${kept}]`);
    assert.match(check(bad).join(" "), new RegExp(`deploy-authichain-edge-router must require .*missing ${gate}`));
  }
  const blockList = replaceOnce(DEPLOY,
    "      - deploy-authichain-com:\n          requires: [hold, release-policy, gitleaks]",
    "      - deploy-authichain-com:\n          requires:\n            - hold\n            - release-policy\n            - gitleaks");
  assert.deepEqual(check(blockList), []);
});

test("hold must be an approval job behind both gates", () => {
  const notApproval = replaceOnce(DEPLOY, "          type: approval\n", "");
  assert.match(check(notApproval).join(" "), /hold must be an approval job/);
  const early = replaceOnce(DEPLOY, "          type: approval\n          requires: [release-policy, gitleaks]",
    "          type: approval\n          requires: [release-policy]");
  assert.match(check(early).join(" "), /hold must be an approval job that requires release-policy and gitleaks/);
});

test("every deploy.yml workflow job is filtered to main", () => {
  const unfiltered = replaceOnce(DEPLOY,
    "          serial-group: << pipeline.project.slug >>/deploy-manufacturer-status\n          filters: *main-only\n",
    "          serial-group: << pipeline.project.slug >>/deploy-manufacturer-status\n");
  assert.match(check(unfiltered).join(" "), /deploy-manufacturer-status must be filtered/);
  const anyBranch = replaceOnce(DEPLOY, "              only: main", "              only: /.*/");
  assert.match(check(anyBranch).join(" "), /must be filtered to branches: only: main/);
});

test("deploy job names never reuse a quality job name (status impersonation)", () => {
  const bad = replaceOnce(DEPLOY, "\n  gitleaks:\n", "\n  quality:\n    executor: node\n    steps: [checkout]\n  gitleaks:\n");
  assert.match(check(bad).join(" "), /job quality reuses a quality-pipeline name/);
});

test("a missing deploy.yml or config.yml is reported", () => {
  assert.match(check(null).join(" "), /deploy\.yml: missing/);
  assert.match(check(DEPLOY, null).join(" "), /config\.yml: missing/);
});

test("deploy.yml mirrors the protected GitHub release gates", () => {
  assert.match(DEPLOY, /autonomous-release-gate\.mjs --circleci --wait/);
  assert.match(DEPLOY, /\.circleci\/gitleaks-check\.sh/);
  assert.match(DEPLOY, /test "\$\(git rev-parse HEAD\)" = "\$CIRCLE_SHA1"/);
  assert.match(DEPLOY, /git sparse-checkout disable/);
  // Each deploy job re-runs the release policy right before publishing.
  const jobs = DEPLOY.split(/\n  (?=deploy-[a-z-]+:\n)/).slice(1);
  assert.equal(jobs.length, 3);
  for (const job of jobs) {
    assert.match(job, /- recheck-release-policy\n/);
    assert.match(job, /- require-cloudflare-context\n/);
    assert.ok(job.search(/node \.\.\/scripts\/ci\/upload-worker-version\.mjs|versions upload --minify --keep-vars --config|wrangler deploy --minify --keep-vars\n/) > 0);
    assert.ok(job.indexOf("- recheck-release-policy") < job.search(/node \.\.\/scripts\/ci\/upload-worker-version\.mjs|versions upload --minify --keep-vars --config|wrangler deploy --minify --keep-vars\n/),
      "release policy recheck must precede the publish");
  }
  assert.doesNotMatch(DEPLOY, /secret put|secret bulk/);
  assert.match(DEPLOY, /4c1869b90f13f86940aa3747839bf420/);
});
