import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  validateProductionDbUrl,
  latestManualMainRun,
  scanAdminBypassFlags,
  verifyAdminCredentialGuards,
} from "./pre-migration-gate.mjs";

const REF = "abcdefghijabcdefghij";
const SHA = "a".repeat(40);
const workflow = "deploy-authichain-app.yml";

function run(overrides = {}) {
  return {
    path: ".github/workflows/" + workflow,
    event: "workflow_dispatch",
    head_branch: "main",
    head_sha: SHA,
    status: "completed",
    conclusion: "success",
    run_number: 13,
    created_at: "2026-12-20T12:00:00Z",
    ...overrides,
  };
}

test("DB URL gate accepts only direct or project-scoped pooler endpoints", () => {
  assert.deepEqual(
    validateProductionDbUrl(
      "postgresql://postgres:secret@db." + REF + ".supabase.co:5432/postgres?sslmode=require",
      REF
    ),
    { hostname: "db." + REF + ".supabase.co", mode: "direct" }
  );
  assert.deepEqual(
    validateProductionDbUrl(
      "postgresql://postgres." + REF + ":secret@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require",
      REF
    ),
    { hostname: "aws-0-us-east-1.pooler.supabase.com", mode: "pooler" }
  );
  for (const bad of [
    "postgresql://postgres:secret@db.otherprojectref1234.supabase.co:5432/postgres?sslmode=require",
    "postgresql://postgres:secret@localhost:5432/postgres?sslmode=require",
    "postgresql://postgres:secret@db." + REF + ".supabase.co:5432/postgres?sslmode=disable",
    "https://db." + REF + ".supabase.co",
  ]) {
    assert.throws(() => validateProductionDbUrl(bad, REF));
  }
});

test("release gate requires the latest manual main run to succeed at the exact SHA", () => {
  const payload = {
    workflow_runs: [
      run({ run_number: 13, created_at: "2026-12-20T11:00:00Z" }),
      run({ run_number: 12, created_at: "2026-12-19T11:00:00Z", head_sha: "b".repeat(40) }),
    ],
  };
  assert.equal(latestManualMainRun(payload, workflow, SHA).run_number, 13);
  assert.throws(() =>
    latestManualMainRun(
      { workflow_runs: [run({ conclusion: "failure" })] },
      workflow,
      SHA
    )
  );
  assert.throws(() =>
    latestManualMainRun(
      { workflow_runs: [run({ head_sha: "b".repeat(40) })] },
      workflow,
      SHA
    )
  );
  assert.throws(() =>
    latestManualMainRun(
      { workflow_runs: [run({ status: "in_progress", conclusion: null })] },
      workflow,
      SHA
    )
  );
});

test("active admin credential routes fail closed instead of bypassing authorization", () => {
  const result = verifyAdminCredentialGuards(process.cwd());
  assert.equal(result.result, "fail-closed credential checks present");
  assert.equal(result.checked, 7);
});

test("auth bypass tripwire ignores comments and test fixtures but catches active identifiers", () => {
  const root = mkdtempSync(join(tmpdir(), "authichain-gate-"));
  try {
    for (const directory of ["src", "server", "workers", "worker-app", ".github/workflows", "scripts/ci"]) {
      mkdirSync(join(root, directory), { recursive: true });
    }
    writeFileSync(
      join(root, "src", "comment.ts"),
      "// SKIP_AUTH is prohibited; this is just a comment.\nexport const ok = true;\n"
    );
    writeFileSync(
      join(root, "server", "unsafe.ts"),
      'const allow = process.env.ADMIN_BYPASS === "true";\n'
    );
    writeFileSync(
      join(root, "server", "unsafe.test.ts"),
      'const skip = process.env.SKIP_AUTH === "true";\n'
    );
    const found = scanAdminBypassFlags(root);
    assert.equal(found.length, 1);
    assert.equal(found[0].file, "server/unsafe.ts");
    assert.equal(found[0].line, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
