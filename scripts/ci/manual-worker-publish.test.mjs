import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const targets = [
  ".github/workflows/deploy-qron-space.yml",
  ".github/workflows/deploy-qron-ai-api.yml",
  ".github/workflows/deploy-manufacturer-status.yml",
  ".github/workflows/deploy-first-dollar-desk.yml",
  ".github/workflows/deploy-verifier-web.yml",
];

for (const path of targets) {
  test(path + " cannot auto-publish from a push and pins protected main", () => {
    const source = readFileSync(join(process.cwd(), path), "utf8");
    const onBlock = source.match(/^on:\n([\s\S]*?)(?=^(?:permissions|concurrency|jobs):)/m)?.[1];
    assert.ok(onBlock, "expected an explicit workflow trigger block");
    assert.match(onBlock, /^  workflow_dispatch:/m);
    assert.doesNotMatch(onBlock, /^  (?:push|pull_request|schedule|workflow_run|repository_dispatch):/m);

    const deployJob = source.match(/^jobs:\n  deploy:\n([\s\S]*)$/m)?.[1];
    assert.ok(deployJob, "expected a deploy job");
    assert.match(deployJob, /^    if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/m);
    assert.match(deployJob, /github\.ref_protected/);
    assert.match(deployJob, /github\.sha == inputs\.expected_sha/);
    assert.match(source, /expected_sha:[\s\S]*required: true/);
    assert.match(source, /verifyLive/);
    assert.match(source, /name: production-cloudflare/);
    assert.ok(source.includes("ref: " + "${{ inputs.expected_sha }}"));
    assert.match(deployJob, /(?:wrangler(?:@\d[\d.]*)?\s+deploy|wrangler(?:@\d[\d.]*)?\s+versions\s+upload|npx\s+wrangler\s+deploy|npx\s+--yes\s+wrangler@\S+\s+versions\s+upload)/);
  });
}

// Regression: shell Node must be available before the exact-main gate; public smoke
// must reject redirects (including Access login) rather than treating 3xx as success.
for (const path of [...targets, ".github/workflows/deploy-workers.yml"]) {
  test(path + " initializes Node before the release-policy gate", () => {
    const source = readFileSync(join(process.cwd(), path), "utf8");
    const setup = source.indexOf("      - name: Initialize Node 22 for release policy verification");
    const gate = source.indexOf("      - name: Verify exact protected main and release policy");
    assert.ok(setup >= 0 && gate > setup);
    const block = source.slice(setup, gate);
    assert.match(block, /uses: actions\/setup-node@v7/);
    assert.match(block, /node-version: 22/);
    assert.match(block, /package-manager-cache: false/);
  });
}
for (const path of [".github/workflows/deploy-qron-space.yml", ".github/workflows/deploy-verifier-web.yml"]) {
  test(path + " requires HTTP 200 without following redirects", () => {
    const source = readFileSync(join(process.cwd(), path), "utf8");
    const line = source.split("\n").find(line => line.includes("status=$(curl"));
    assert.ok(line);
    assert.ok(line.includes("--write-out '%{http_code}'"));
    assert.doesNotMatch(line, /(?:--location|\s-L(?:\s|$))/);
    assert.ok(source.includes('test "$status" = 200'));
  });
}
