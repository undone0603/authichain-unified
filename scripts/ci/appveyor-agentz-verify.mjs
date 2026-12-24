import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const evidenceDir = path.join(root, "ci-evidence");
const logsDir = path.join(evidenceDir, "logs");
mkdirSync(logsDir, { recursive: true });
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const gitHeadResult = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
const gitHead = gitHeadResult.status === 0 ? gitHeadResult.stdout.trim() : null;
const triggerSha = process.env.APPVEYOR_REPO_COMMIT ?? null;
const runner = {
  provider: "AppVeyor",
  build_id: process.env.APPVEYOR_BUILD_ID ?? null,
  job_id: process.env.APPVEYOR_JOB_ID ?? null,
  build_number: process.env.APPVEYOR_BUILD_NUMBER ?? null,
  worker_image: process.env.APPVEYOR_BUILD_WORKER_IMAGE ?? null,
  worker_name: process.env.APPVEYOR_BUILD_WORKER_NAME ?? null,
  worker_cloud: process.env.APPVEYOR_BUILD_WORKER_CLOUD ?? null,
  hostname: os.hostname(),
  platform: os.platform(),
  architecture: os.arch(),
  os_release: os.release(),
  node: process.version,
  commit_sha: gitHead,
  trigger_commit_sha: triggerSha,
  commit_matches_trigger: Boolean(gitHead && triggerSha && gitHead === triggerSha),
  branch: process.env.APPVEYOR_REPO_BRANCH ?? null,
  repository: process.env.APPVEYOR_REPO_NAME ?? null,
};
const commands = [
  { name: "commit-identity", command: 'test -n "$APPVEYOR_REPO_COMMIT" && test "$(git rev-parse HEAD)" = "$APPVEYOR_REPO_COMMIT" && git rev-parse HEAD' },
  { name: "runtime-node", command: "node --version" },
  { name: "runtime-python", command: "python3 --version" },
  { name: "python-venv", command: "python3 -m venv .venv" },
  { name: "python-test-dependencies", command: ".venv/bin/pip install --disable-pip-version-check 'mcp>=1,<2' pytest 'fastapi>=0.136,<0.137' 'supabase>=2.31,<3'" },
  { name: "install-pnpm", command: "npm install --global pnpm@10.28.2" },
  { name: "install-root-dependencies", command: "pnpm install --frozen-lockfile --prefer-offline" },
  { name: "lint-autonomy-node-syntax", command: "for f in scripts/autonomy/*.mjs; do node --check \"$f\" || exit $?; done" },
  { name: "lint-prettier-eslint", command: "pnpm run --dir \"$PWD\" lint:ci" },
  { name: "lint-workflow-cannot-fail", command: "node scripts/check-workflow-cannot-fail.mjs" },
  { name: "lint-deploy-invariants", command: "node scripts/ci/check-deploy-invariants.mjs" },
  { name: "lint-node-test-runner-coverage", command: "node scripts/ci/check-node-test-runners.mjs" },
  { name: "lint-wrangler-durable-objects", command: "node scripts/check-wrangler-durable-objects.mjs" },
  { name: "test-agentz-capability-policy", command: ".venv/bin/python -m pytest -q agentz/tests/test_agentz_capability_policy.py" },
  { name: "test-agentz-browser-executor", command: ".venv/bin/python -m pytest -q agentz/tests/test_agentz_browser_executor.py" },
  { name: "test-agentz-navigation-dispatch", command: ".venv/bin/python -m pytest -q agentz/tests/test_agentz_navigation_dispatch.py" },
  { name: "test-agentz-code-proposals", command: ".venv/bin/python -m pytest -q agentz/tests/test_agentz_code_proposals.py" },
  { name: "test-agentz-mcp-readiness", command: ".venv/bin/python -m pytest -q agentz/tests/test_agentz_mcp_readiness.py" },
  { name: "test-ping-claw-agentz", command: ".venv/bin/python -m pytest -q agentz/tests/test_ping_claw_agentz.py" },
  { name: "test-gift-concierge", command: ".venv/bin/python -m pytest -q agentz/tests/test_gift_concierge.py" },
  { name: "test-gift-concierge-api", command: ".venv/bin/python -m pytest -q agentz/tests/test_gift_concierge_api.py" },
  { name: "test-agentz-edge-scheduler-node", command: "node --test agentz/cloudflare-mcp/worker-runtime.test.mjs agentz/cloudflare-mcp/automation-integration.test.mjs" },
  { name: "test-mcp-registration-smoke", command: ".venv/bin/python -c \"from agentz.mcp_browser_server import mcp; assert mcp is not None; print('MCP server imports successfully')\"" },
];
const steps = [];
for (const item of commands) {
  const started = new Date().toISOString();
  const filename = item.name + ".log";
  const logPath = path.join(logsDir, filename);
  const fd = openSync(logPath, "w");
  const result = spawnSync("bash", ["-lc", item.command], {
    cwd: root, env: process.env, stdio: ["ignore", fd, fd],
    maxBuffer: 64 * 1024 * 1024,
  });
  closeSync(fd);
  const output = readFileSync(logPath);
  if (result.error) writeFileSync(logPath, Buffer.concat([output, Buffer.from("\nSPAWN_ERROR: " + result.error.message + "\n")]));
  const finalOutput = readFileSync(logPath);
  const exitCode = result.error ? 127 : (result.status ?? 1);
  const entry = {
    name: item.name, command: item.command, started_at: started,
    finished_at: new Date().toISOString(), exit_code: exitCode,
    signal: result.signal ?? null, log: "logs/" + filename,
    log_sha256: sha256(finalOutput), log_bytes: finalOutput.length,
    spawn_error: result.error?.message ?? null,
  };
  steps.push(entry);
  console.log("STEP " + item.name + " exit_code=" + exitCode + " log_sha256=" + entry.log_sha256);
  if (finalOutput.length) console.log(finalOutput.toString("utf8").split("\n").slice(-12).join("\n"));
}
const manifest = {
  schema: "authichain-independent-ci-evidence/1",
  provider: "AppVeyor", recorded_at: new Date().toISOString(),
  runner, steps,
  summary: {
    total: steps.length,
    passed: steps.filter((s) => s.exit_code === 0).length,
    failed: steps.filter((s) => s.exit_code !== 0).length,
  },
};
writeFileSync(path.join(evidenceDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
const files = ["manifest.json", ...readdirSync(logsDir).sort().map((name) => "logs/" + name)];
const sums = files.map((relative) =>
  sha256(readFileSync(path.join(evidenceDir, relative))) + "  " + relative
).join("\n") + "\n";
writeFileSync(path.join(evidenceDir, "SHA256SUMS"), sums);
const sumsHash = sha256(readFileSync(path.join(evidenceDir, "SHA256SUMS")));
console.log("CI_EVIDENCE_SHA256SUMS_SHA256=" + sumsHash);
console.log("CI_EVIDENCE_SUMMARY=" + JSON.stringify(manifest.summary));
process.exitCode = manifest.summary.failed === 0 ? 0 : 1;
