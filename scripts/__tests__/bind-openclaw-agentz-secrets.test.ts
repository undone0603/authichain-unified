import { describe, expect, it } from "vitest";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const workflowPath = join(repoRoot, ".github", "workflows", "deploy-workers.yml");
const scriptPath = join(repoRoot, "scripts", "ci", "bind-openclaw-agentz-secrets.sh");

function clawBindStep(yml: string): string {
  const start = yml.indexOf("- name: Bind claw AGENTZ_* secrets");
  expect(start).toBeGreaterThan(-1);
  const rest = yml.slice(start);
  const next = rest.search(/\n      - name: /);
  return next === -1 ? rest : rest.slice(0, next);
}

function runBind(env: NodeJS.ProcessEnv, wranglerLog: string, wranglerExit = 0) {
  const fakeBin = mkdtempSync(join(tmpdir(), "wrangler-fake-"));
  const wrangler = join(fakeBin, "wrangler");
  writeFileSync(
    wrangler,
    `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "${wranglerLog}"
if [ "${1:-}" = "secret" ] && [ "${2:-}" = "put" ]; then cat >/dev/null; fi
exit ${wranglerExit}
`
  );
  chmodSync(wrangler, 0o755);
  try {
    return spawnSync("bash", [scriptPath], {
      env: { ...process.env, ...env, WRANGLER_BIN: wrangler },
      encoding: "utf8",
    });
  } finally {
    rmSync(fakeBin, { recursive: true, force: true });
  }
}

const scoped = {
  AGENTZ_BRIDGE_API_KEY: "bridge-secret-do-not-log",
  AGENTZ_API_READ_KEY: "read-secret-do-not-log",
  AGENTZ_API_RUN_KEY: "run-secret-do-not-log",
};

describe("deploy-workers Claw scoped-key bind", () => {
  it("keeps authichain-openclaw on the $0 matrix and never deploys authichain-agentz", () => {
    const yml = readFileSync(workflowPath, "utf8");
    const buildStart = yml.indexOf("workers=$(jq -nc '[");
    const buildEnd = yml.indexOf("]')", buildStart);
    const defaultList = yml.slice(buildStart, buildEnd + 2);
    expect(defaultList).toContain('"authichain-openclaw"');
    expect(defaultList).not.toContain("authichain-agentz");
    expect(yml).not.toMatch(/\$w \+ \["authichain-agentz"\]/);
    expect(yml).not.toMatch(/deploy_agentz/);
  });

  it("passes distinct bridge, read, and run secrets, never AGENT_SECRET", () => {
    const yml = readFileSync(workflowPath, "utf8");
    const step = clawBindStep(yml);
    expect(step).toContain("AGENTZ_BRIDGE_API_KEY: ${{ secrets.AGENTZ_BRIDGE_API_KEY }}");
    expect(step).toContain("AGENTZ_API_READ_KEY: ${{ secrets.AGENTZ_API_READ_KEY }}");
    expect(step).toContain("AGENTZ_API_RUN_KEY: ${{ secrets.AGENTZ_API_RUN_KEY }}");
    expect(step).not.toContain("AGENT_SECRET");
  });
});

describe("bind-openclaw-agentz-secrets.sh", () => {
  it("always binds the URL but skips all credential binds when any scoped secret is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "openclaw-bind-"));
    const log = join(dir, "wrangler.log");
    writeFileSync(log, "");
    try {
      const result = runBind({ ...scoped, AGENTZ_API_RUN_KEY: "" }, log);
      const combined = `${result.stdout}\n${result.stderr}`;
      expect(result.status).toBe(0);
      expect(combined).toMatch(/::warning::/);
      expect(combined).toMatch(/skipping all Claw bridge\/read\/run credential binds/);
      const calls = readFileSync(log, "utf8");
      expect(calls).toMatch(/secret put AGENTZ_API_URL --name authichain-openclaw/);
      expect(calls).not.toMatch(/secret put AGENTZ_API_KEY /);
      expect(calls).not.toMatch(/AGENTZ_API_READ_KEY/);
      expect(calls).not.toMatch(/AGENTZ_API_RUN_KEY/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("binds the three distinct credentials without printing their values", () => {
    const dir = mkdtempSync(join(tmpdir(), "openclaw-bind-"));
    const log = join(dir, "wrangler.log");
    writeFileSync(log, "");
    try {
      const result = runBind(scoped, log);
      const combined = `${result.stdout}\n${result.stderr}`;
      expect(result.status).toBe(0);
      expect(combined).not.toMatch(/::warning::|::error::/);
      expect(combined).toContain("bound AgentZ bridge, read, and run credentials");
      for (const value of Object.values(scoped)) expect(combined).not.toContain(value);
      const calls = readFileSync(log, "utf8");
      expect(calls).toMatch(/secret put AGENTZ_API_URL --name authichain-openclaw/);
      expect(calls).toMatch(/secret put AGENTZ_BRIDGE_API_KEY --name authichain-openclaw/);
      expect(calls).toMatch(/secret put AGENTZ_API_READ_KEY --name authichain-openclaw/);
      expect(calls).toMatch(/secret put AGENTZ_API_RUN_KEY --name authichain-openclaw/);
      for (const value of Object.values(scoped)) expect(calls).not.toContain(value);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not swallow a wrangler URL bind failure when scoped credentials are missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "openclaw-bind-"));
    const log = join(dir, "wrangler.log");
    writeFileSync(log, "");
    try {
      const result = runBind({ ...scoped, AGENTZ_API_RUN_KEY: "" }, log, 1);
      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).not.toMatch(/skipping all Claw/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
