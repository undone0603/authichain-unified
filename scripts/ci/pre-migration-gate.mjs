#!/usr/bin/env node
/**
 * Read-only pre-migration release gate.
 *
 * This script NEVER applies SQL, runs migrations, changes GitHub settings,
 * changes secrets, deploys Workers, or modifies DNS. It proves the required
 * preconditions and exits non-zero on any missing or ambiguous evidence.
 *
 * Run only inside the protected self-hosted release environment with these
 * variables injected by the secret manager (never paste values into chat):
 *
 * AUTHICHAIN_PRODUCTION_SUPABASE_DB_URL
 * AUTHICHAIN_PRODUCTION_SUPABASE_PROJECT_REF
 * EXPECTED_SUPABASE_REF (independent dispatch/configuration pin)
 * RUNTIME_EXPECTED_DB_SYSTEM_IDENTIFIER
 * RUNTIME_EXPECTED_DATABASE_NAME
 * RUNTIME_ATTESTATION_URL
 * RUNTIME_ATTESTATION_KEY
 * GH_TOKEN
 * REPOSITORY=undone0603/authichain-unified
 * EXPECTED_SHA=<exact current main commit>
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { assertPolicy } from "./verify-dpp-release-env.mjs";
import { inspectLive } from "./verify-runtime-attestation-live.mjs";

export const EXPECTED_REPOSITORY = "undone0603/authichain-unified";
export const REQUIRED_WORKFLOWS = [
  "deploy-authichain-com.yml",
  "deploy-authichain-app.yml",
];

const BYPASS_IDENTIFIER =
  /\b(?:SKIP_AUTH(?:ENTICATION)?|AUTH_DISABLED|DISABLE_AUTH_CHECKS|AUTH_BYPASS|BYPASS_AUTH|ADMIN_BYPASS|ALLOW_ADMIN_BYPASS|ALLOW_UNAUTHENTICATED_ADMIN)\b/i;
const IGNORED_FILE =
  /(?:\.test\.|\.spec\.|\/__tests__\/|\/tests?\/|\.md$|\.snap$|\.map$)/i;
const SOURCE_ROOTS = [
  "src",
  "server",
  "workers",
  "worker-app",
  ".github/workflows",
  "scripts/ci",
];

function required(env, name) {
  const value = env[name];
  if (typeof value !== "string" || value.trim() === "")
    throw new Error("missing required protected input: " + name);
  return value.trim();
}

export function validateProductionDbUrl(raw, projectRef) {
  if (typeof raw !== "string" || !raw.trim())
    throw new Error("production Supabase DB URL is missing");
  if (!/^[a-z0-9]{20}$/.test(projectRef || ""))
    throw new Error("expected Supabase project ref is malformed");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("production Supabase DB URL is malformed");
  }
  const protocolOk = url.protocol === "postgres:" || url.protocol === "postgresql:";
  const direct =
    url.hostname === "db." + projectRef + ".supabase.co" &&
    url.username === "postgres";
  const pooler =
    url.hostname.endsWith(".pooler.supabase.com") &&
    url.username === "postgres." + projectRef;
  if (
    !protocolOk ||
    !(direct || pooler) ||
    url.password.length < 1 ||
    url.searchParams.get("sslmode") === "disable"
  ) {
    throw new Error(
      "production Supabase DB URL does not identify the pinned project or enforce TLS"
    );
  }
  return { hostname: url.hostname, mode: direct ? "direct" : "pooler" };
}

export function assertReleaseRun(run, workflow, expectedSha) {
  if (
    !run ||
    run.event !== "workflow_dispatch" ||
    run.head_branch !== "main" ||
    run.head_sha !== expectedSha ||
    run.status !== "completed" ||
    run.conclusion !== "success"
  ) {
    throw new Error(
      workflow + " has no successful protected release for the exact expected main SHA"
    );
  }
  return true;
}

export function latestManualMainRun(payload, workflow, expectedSha) {
  const rows = Array.isArray(payload?.workflow_runs)
    ? payload.workflow_runs.filter(
        run =>
          run?.event === "workflow_dispatch" &&
          run?.head_branch === "main"
      )
    : [];
  rows.sort(
    (a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0)
  );
  if (rows.length === 0)
    throw new Error("no main workflow_dispatch release found: " + workflow);
  assertReleaseRun(rows[0], workflow, expectedSha);
  return rows[0];
}

function listSourceFiles(root, dir, out = []) {
  let entries;
  try {
    entries = readdirSync(join(root, dir), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const rel = dir + "/" + entry.name;
    if (
      entry.name === "node_modules" ||
      entry.name === ".next" ||
      entry.name === "dist" ||
      entry.name === "coverage" ||
      entry.name === "vendor"
    ) continue;
    if (entry.isDirectory()) listSourceFiles(root, rel, out);
    else if (
      entry.isFile() &&
      /\.(?:[cm]?js|tsx?|ya?ml)$/.test(entry.name) &&
      !IGNORED_FILE.test(rel)
    ) out.push(rel);
  }
  return out;
}

/**
 * Conservative static scan for high-confidence auth-disable/bypass controls.
 * It is a tripwire, not a formal proof that every authorization path is safe.
 * Findings are returned as file/line identifiers only; source lines and
 * environment values are never printed.
 */
export function scanAdminBypassFlags(root) {
  const findings = [];
  for (const base of SOURCE_ROOTS) {
    if (!existsSync(join(root, base)))
      throw new Error("production source scan root is missing: " + base);
    for (const file of listSourceFiles(root, base)) {
      if (file === "scripts/ci/pre-migration-gate.mjs") continue;
      let source;
      try {
        source = readFileSync(join(root, file), "utf8");
      } catch {
        throw new Error("could not inspect production source file: " + file);
      }
      const lines = source.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || /^(?:\/\/|\/\*|\*|#)/.test(line))
          continue;
        if (BYPASS_IDENTIFIER.test(line))
          findings.push({ file: relative(root, join(root, file)), line: i + 1 });
      }
    }
  }
  return findings;
}

/**
 * Explicit audit of the two active shared-admin credential handlers. X-Admin-Key
 * is a credential carrier, not an automatic bypass: it must match a separately
 * configured secret and the route must fail closed when that secret is absent.
 */
export function verifyAdminCredentialGuards(root) {
  const files = {
    helper: "src/lib/admin-key.ts",
    helperTests: "src/lib/admin-key.test.ts",
    adminRoute: "src/lib/require-admin-request.ts",
    gateway: "workers/authichain-api-gateway/src/index.ts",
  };
  const read = name => {
    const path = files[name];
    try {
      return readFileSync(join(root, path), "utf8");
    } catch {
      throw new Error("required admin credential control file is missing: " + path);
    }
  };
  const helper = read("helper");
  const tests = read("helperTests");
  const route = read("adminRoute");
  const gateway = read("gateway");
  const requiredMarkers = [
    ["minimum-length boundary", helper.includes("MIN_ADMIN_KEY_LENGTH = 16")],
    ["unset-secret fail-closed branch", helper.includes("if (!expected || expected.length < MIN_ADMIN_KEY_LENGTH) return false;")],
    ["constant-time comparison", helper.includes("return constantTimeEqual(presented, expected);")],
    ["explicit shared-key admin route guard", route.includes("if (checkAdminKey(request)) return null;")],
    ["session-role fallback", route.includes("requireAdmin(await createClient())")],
    ["shared-key failure tests", tests.includes("fails closed when ADMIN_DASHBOARD_KEY is unset or too short") && tests.includes("refuses a missing, empty or wrong key")],
    ["gateway admin-secret requirement", gateway.includes("if (!env.ADMIN_SECRET || !timingSafeEqual(adminKey, env.ADMIN_SECRET))")],
  ];
  const missing = requiredMarkers.filter(([, ok]) => !ok).map(([name]) => name);
  if (missing.length)
    throw new Error("admin credential guard verification failed: " + missing.join(", "));
  return { checked: requiredMarkers.length, result: "fail-closed credential checks present" };
}

async function githubJson(url, token, fetchImpl) {
  const response = await fetchImpl(url, {
    method: "GET",
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "authichain-pre-migration-gate",
    },
    redirect: "error",
    cache: "no-store",
  });
  if (!response.ok)
    throw new Error("GitHub read-only gate API returned HTTP " + response.status);
  return response.json();
}

async function verifyProtectedEnvironment({ repo, token, fetchImpl }) {
  const payload = await githubJson(
    "https://api.github.com/repos/" + repo + "/environments/production-supabase",
    token,
    fetchImpl
  );
  assertPolicy(payload);
  return true;
}

async function verifyWorkflowRelease({ repo, token, workflow, expectedSha, fetchImpl }) {
  const url =
    "https://api.github.com/repos/" +
    repo +
    "/actions/workflows/" +
    workflow +
    "/runs?branch=main&event=workflow_dispatch&per_page=50";
  const payload = await githubJson(url, token, fetchImpl);
  return latestManualMainRun(payload, workflow, expectedSha);
}

function verifyReadOnlyDatabase(env, root, execImpl = execFileSync) {
  const projectRef = required(env, "AUTHICHAIN_PRODUCTION_SUPABASE_PROJECT_REF");
  const expectedRef = required(env, "EXPECTED_SUPABASE_REF");
  if (expectedRef !== projectRef)
    throw new Error("independent Supabase project pin does not match protected secret");
  const dbUrl = required(env, "AUTHICHAIN_PRODUCTION_SUPABASE_DB_URL");
  validateProductionDbUrl(dbUrl, expectedRef);
  required(env, "RUNTIME_EXPECTED_DB_SYSTEM_IDENTIFIER");
  required(env, "RUNTIME_EXPECTED_DATABASE_NAME");
  // Existing script pins the URL to the expected Supabase ref, sets
  // PGSSLMODE=require and default_transaction_read_only=on, then checks the
  // independent PostgreSQL system identifier, DB name, migration, and RPC ACL.
  try {
    const result = execImpl(
      "bash",
      [join(root, "scripts/ci/verify-runtime-attestation-production.sh")],
      {
        cwd: root,
        env: {
          ...env,
          EXPECTED_SUPABASE_REF: expectedRef,
        },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30000,
      }
    );
    if (!String(result).includes("RUNTIME_ATTESTATION_DB_READY"))
      throw new Error("DB identity script did not emit its readiness marker");
  } catch {
    throw new Error(
      "read-only production DB identity, migration-presence, or server-role ACL check failed"
    );
  }
  return true;
}

export async function runPreMigrationGate({
  env = process.env,
  root = process.cwd(),
  fetchImpl = fetch,
  execImpl = execFileSync,
} = {}) {
  const repo = required(env, "REPOSITORY");
  if (repo !== EXPECTED_REPOSITORY)
    throw new Error("repository identity does not match the protected AuthiChain repo");
  const token = required(env, "GH_TOKEN");
  const expectedSha = required(env, "EXPECTED_SHA");
  if (!/^[a-f0-9]{40}$/.test(expectedSha))
    throw new Error("EXPECTED_SHA must be a full lowercase main commit SHA");

  const projectRef = required(env, "AUTHICHAIN_PRODUCTION_SUPABASE_PROJECT_REF");
  const expectedRef = required(env, "EXPECTED_SUPABASE_REF");
  if (expectedRef !== projectRef)
    throw new Error("independent Supabase project pin does not match protected secret");
  required(env, "AUTHICHAIN_PRODUCTION_SUPABASE_DB_URL");
  validateProductionDbUrl(
    env.AUTHICHAIN_PRODUCTION_SUPABASE_DB_URL,
    expectedRef
  );

  const adminCredentialGuards = verifyAdminCredentialGuards(root);
  const findings = scanAdminBypassFlags(root);
  if (findings.length) {
    throw new Error(
      "high-confidence auth-bypass control identifiers found: " +
        findings.map(item => item.file + ":" + item.line).join(", ")
    );
  }

  await verifyProtectedEnvironment({ repo, token, fetchImpl });

  const releaseRuns = {};
  for (const workflow of REQUIRED_WORKFLOWS) {
    const run = await verifyWorkflowRelease({
      repo,
      token,
      workflow,
      expectedSha,
      fetchImpl,
    });
    releaseRuns[workflow] = run.run_number;
  }

  verifyReadOnlyDatabase(env, root, execImpl);

  const attestationUrl = required(env, "RUNTIME_ATTESTATION_URL");
  const attestationKey = required(env, "RUNTIME_ATTESTATION_KEY");
  await inspectLive({
    url: attestationUrl,
    token: attestationKey,
    sha: expectedSha,
    fetchImpl,
  });

  return {
    passed: true,
    repository: repo,
    expected_sha: expectedSha,
    releases: releaseRuns,
    database_url_identity: "validated",
    environment_policy: "main-only + required reviewer + no admin bypass",
    admin_credential_guards: adminCredentialGuards,
    auth_probe: "anonymous 401; server Bearer 200; two database paths matched",
    migration_executed: false,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runPreMigrationGate()
    .then(result => {
      console.log("PRE_MIGRATION_GATE=PASS");
      console.log(JSON.stringify(result));
    })
    .catch(error => {
      console.error(
        "::error::PRE_MIGRATION_GATE=HOLD: " +
          (error instanceof Error ? error.message : "unknown preflight failure")
      );
      process.exitCode = 1;
    });
}
