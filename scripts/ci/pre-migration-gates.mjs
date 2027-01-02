#!/usr/bin/env node
/**
 * Read-only, fail-closed production pre-migration gate.
 *
 * No SQL migration, D1 write, Supabase write, deployment, payment, or email is
 * performed here. The only database command delegates to the repository's
 * existing PGOPTIONS=default_transaction_read_only=on attestation script.
 */
import {createHash} from "node:crypto";
import {appendFileSync, readFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {assertPolicy as assertSupabaseEnvironmentPolicy} from "./verify-dpp-release-env.mjs";
import {inspectLive, validateEndpoint} from "./verify-runtime-attestation-live.mjs";

export const REPOSITORY = "undone0603/authichain-unified";
export const SUPABASE_ENVIRONMENT = "production-supabase";
export const WORKFLOWS = {
  authichainCom: "deploy-authichain-com.yml",
  authichainApp: "deploy-authichain-app.yml",
};
const SHA = /^[a-f0-9]{40}$/;
const REF = /^[a-z0-9]{20}$/;

export const UNSAFE_AUTH_BYPASS_PATTERN = new RegExp(
  String.raw`(^|[^A-Za-z0-9_])(SKIP_AUTH|SKIP_AUTHENTICATION|ALLOW_ADMIN|ALLOW_ADMIN_BYPASS|AUTH_BYPASS|BYPASS_AUTH|DISABLE_AUTH|x-admin-bypass)([^A-Za-z0-9_]|$)`,
  "i",
);

// A service credential must never fall back to an anonymous credential.
// The two operands are inspected independently so negated presence guards such
// as `if (!ANON_KEY || !SERVICE_ROLE_KEY)` are not classified
// as credential fallback chains.
const SERVICE_ROLE_KEY_ACCESS = /\bSUPABASE_SERVICE_ROLE_KEY\b|\benvVar\s*\(\s*["']SUPABASE_SERVICE_ROLE_KEY["']\s*\)/gi;
const ANON_KEY_ACCESS = /\bSUPABASE_ANON_KEY\b|\bNEXT_PUBLIC_SUPABASE_ANON_KEY\b/gi;

function hasPositiveCredentialAccess(operand, accessPattern) {
  const expression = new RegExp(accessPattern.source, "gi");
  for (const match of operand.matchAll(expression)) {
    const prefix = operand.slice(0, match.index);
    // A property-qualified access may follow !process.env. or !c.env?.;
    // recognize that full unary-negated access rather than only !KEY.
    const negated = /!\s*(?:[A-Za-z_$][\w$]*\s*(?:\?\.)?\.\s*)*$/.test(prefix);
    if (!negated) return true;
  }
  return false;
}

export function hasAnonymousServiceRoleFallback(source) {
  if (typeof source !== "string" || !source) return false;
  for (const statement of source.split(";")) {
    const operands = statement.split(/\|\||\?\?/);
    let serviceRoleSeen = false;
    let anonymousSeen = false;
    for (const operand of operands) {
      const serviceRoleHere = hasPositiveCredentialAccess(operand, SERVICE_ROLE_KEY_ACCESS);
      const anonymousHere = hasPositiveCredentialAccess(operand, ANON_KEY_ACCESS);
      // A fallback requires credentials to be alternative operands of ||/??.
      // Both keys in one operand (including an && guard) are not a fallback.
      if ((serviceRoleHere && anonymousSeen) || (anonymousHere && serviceRoleSeen)) return true;
      serviceRoleSeen ||= serviceRoleHere;
      anonymousSeen ||= anonymousHere;
    }
  }
  return false;
}

export const PRODUCTION_SOURCE_SCAN_EXCLUDES = Object.freeze({
  exactFiles: [
    "scripts/ci/pre-migration-gates.mjs",
    "scripts/ci/pre-migration-gates.test.mjs",
  ],
  directoryNames: [
    ".next", "coverage", "dist", "examples", "fixtures",
    "node_modules", "test", "tests", "__tests__",
  ],
  extensions: [".md", ".mdx"],
});

export function shouldScanProductionSource(filePath) {
  if (typeof filePath !== "string" || !filePath) return false;
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (PRODUCTION_SOURCE_SCAN_EXCLUDES.exactFiles.includes(normalized)) return false;
  const segments = normalized.split("/");
  if (segments.some(segment => PRODUCTION_SOURCE_SCAN_EXCLUDES.directoryNames.includes(segment))) return false;
  if (PRODUCTION_SOURCE_SCAN_EXCLUDES.extensions.some(extension => normalized.toLowerCase().endsWith(extension))) return false;
  if (/\.(?:test|spec)\.[^/]+$/i.test(normalized)) return false;
  return true;
}

function guard(ok, message) {
  if (!ok) throw new Error("pre-migration gate: " + message);
}

export function safeDatabaseIdentityFingerprint(systemIdentifier, databaseName) {
  guard(
    /^[1-9][0-9]{15,19}$/.test(systemIdentifier || "") &&
      /^[a-z][a-z0-9_]{0,62}$/.test(databaseName || ""),
    "independent database identity pins are malformed",
  );
  return "sha256:" + createHash("sha256")
    .update(systemIdentifier + ":" + databaseName)
    .digest("hex")
    .slice(0, 20);
}

export function assertNoAuthBypassSourceMatches(matches) {
  guard(Array.isArray(matches) && matches.length === 0,
    "production source/workflows contain a known auth-bypass flag or anonymous service-role fallback");
  return true;
}

export function verifyProductionSourceHasNoKnownBypass(
  execImpl = spawnSync,
  readFileImpl = readFileSync,
) {
  // Use Git's tracked-file inventory so new top-level and nested runtime roots
  // are covered automatically. git grep is line-oriented and therefore cannot
  // reliably detect a credential fallback wrapped across source lines.
  const inventory = execImpl("git", ["ls-files", "-z"], {
    cwd: process.cwd(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (inventory.status !== 0 || typeof inventory.stdout !== "string") {
    throw new Error("pre-migration gate: source bypass scan could not be completed");
  }

  const paths = inventory.stdout.split("\0").filter(Boolean);
  for (const filePath of paths) {
    if (!shouldScanProductionSource(filePath)) continue;

    let source;
    try {
      source = readFileImpl(filePath, "utf8");
    } catch {
      // A tracked source file that cannot be inspected must never be skipped.
      throw new Error("pre-migration gate: source bypass scan could not be completed");
    }
    if (typeof source !== "string") {
      throw new Error("pre-migration gate: source bypass scan could not be completed");
    }
    // Git tracks assets as well as source. NUL-delimited binary files cannot
    // contain executable text in a usable source representation.
    if (source.includes("\0")) continue;

    if (UNSAFE_AUTH_BYPASS_PATTERN.test(source) ||
        hasAnonymousServiceRoleFallback(source)) {
      assertNoAuthBypassSourceMatches([filePath]);
    }
  }
  return true;
}

export function assertSupabaseTarget({
  dbUrl,
  projectRef,
  expectedRef,
  supabaseUrl,
  anonKey,
}) {
  guard(REF.test(expectedRef || "") && projectRef === expectedRef,
    "protected Supabase project reference mismatch");
  guard(typeof dbUrl === "string" && dbUrl.length > 0,
    "protected production DB URL missing");
  let db;
  try { db = new URL(dbUrl); } catch {
    throw new Error("pre-migration gate: production DB URL is malformed");
  }
  guard(!db.search && !db.hash,
    "production DB URL must not contain query parameters or fragments");
  const direct = db.hostname === "db." + expectedRef + ".supabase.co" &&
    db.username === "postgres";
  const pooler = db.hostname.endsWith(".pooler.supabase.com") &&
    db.username === "postgres." + expectedRef;
  guard(["postgres:", "postgresql:"].includes(db.protocol) &&
    (direct || pooler) && Boolean(db.password),
    "production DB URL does not identify the protected project");
  let api;
  try { api = new URL(supabaseUrl); } catch {
    throw new Error("pre-migration gate: Supabase REST URL is malformed");
  }
  guard(api.protocol === "https:" &&
    api.hostname === expectedRef + ".supabase.co" &&
    !api.port && (api.pathname === "/" || api.pathname === "") &&
    !api.username && !api.password && !api.search && !api.hash,
    "Supabase REST URL does not identify the protected project");
  guard(typeof anonKey === "string" && anonKey.length > 20,
    "Supabase public API key missing");
  return {projectRef: expectedRef};
}

export function assertOnlyMainProtected(branches) {
  guard(Array.isArray(branches) && branches.length === 1 &&
    branches[0]?.name === "main" && branches[0]?.protected === true,
    "production-supabase must be deployable only from protected main");
  return true;
}

export function assertReleaseMatchesMain(releaseSha, mainSha, workflow) {
  guard(SHA.test(mainSha || "") && SHA.test(releaseSha || "") && releaseSha === mainSha,
    workflow + " release SHA does not match current protected main");
  return true;
}

export function assertDispatchMatchesMain(dispatchSha, mainSha) {
  guard(
    SHA.test(dispatchSha || "") && SHA.test(mainSha || "") && dispatchSha === mainSha,
    "workflow dispatch SHA does not match current protected main",
  );
  return true;
}

export function assertLatestSuccessfulRun(runs, {
  workflow,
  currentRunId,
  excludeCurrent = false,
}) {
  guard(Array.isArray(runs), workflow + " workflow run inventory unavailable");
  const candidates = runs
    .filter(run => run?.head_branch === "main")
    .filter(run => !(excludeCurrent && String(run.id) === String(currentRunId)))
    .sort((a, b) =>
      Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0));
  const latest = candidates[0];
  guard(Boolean(latest), workflow + " has no prior main-branch release run");
  guard(latest.status === "completed" && latest.conclusion === "success",
    workflow + " latest main-branch run is not a completed success");
  guard(SHA.test(latest.head_sha || ""),
    workflow + " latest successful run has no exact commit SHA");
  return {
    workflow,
    runId: latest.id,
    runNumber: latest.run_number,
    sha: latest.head_sha,
    completedAt: latest.updated_at,
  };
}

async function githubGet(path, token, fetchImpl) {
  const response = await fetchImpl("https://api.github.com/repos/" +
    REPOSITORY + path, {
      method: "GET",
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "error",
      cache: "no-store",
    });
  guard(response.ok, "GitHub read failed (" + response.status + ")");
  return response.json();
}

async function readLatestWorkflowRun(file, token, fetchImpl, options = {}) {
  const query = "?branch=main&per_page=20";
  const body = await githubGet(
    "/actions/workflows/" + encodeURIComponent(file) + "/runs" + query,
    token,
    fetchImpl,
  );
  return assertLatestSuccessfulRun(body.workflow_runs, {
    workflow: file,
    currentRunId: options.currentRunId,
    excludeCurrent: options.excludeCurrent === true,
  });
}

async function verifySupabaseRest({url, anonKey, fetchImpl}) {
  const response = await fetchImpl(url.replace(/\/+$/, "") + "/rest/v1/", {
    method: "GET",
    headers: {
      apikey: anonKey,
      Authorization: "Bearer " + anonKey,
      Accept: "application/openapi+json",
    },
    redirect: "error",
    cache: "no-store",
  });
  // Supabase's OpenAPI root may require authentication on some configurations;
  // 200 or 401 proves the REST route exists. A 404 is an endpoint/project error.
  guard(response.status === 200 || response.status === 401,
    "Supabase REST endpoint is not reachable (HTTP " + response.status + ")");
}

async function verifyEnvironmentAndBranch({token, fetchImpl, adminBypassAttestation}) {
  const env = await githubGet(
    "/environments/" + SUPABASE_ENVIRONMENT, token, fetchImpl);
  const adminBypass = assertSupabaseEnvironmentPolicy(env, adminBypassAttestation);
  const protectedBranches = await githubGet("/branches?protected=true&per_page=100", token, fetchImpl);
  assertOnlyMainProtected(protectedBranches);
  return adminBypass;
}

export function assertAnonymousDenied(status) {
  guard(status === 401 || status === 403,
    "anonymous runtime attestation call was not rejected (expected HTTP 401 or 403)");
  return true;
}

async function verifyNoAnonymousAccessAndServerConnections({
  url, token, appSha, expectedIdentity, fetchImpl,
}) {
  const target = validateEndpoint(url);
  const anonymous = await fetchImpl(target, {
    method: "GET",
    headers: {Accept: "application/json"},
    redirect: "error",
    cache: "no-store",
  });
  assertAnonymousDenied(anonymous.status);
  await inspectLive({url: target, token, sha: appSha, expectedIdentity, fetchImpl});
}

function verifyReadOnlyDatabaseIdentity(env, execFileSync = spawnSync) {
  const child = execFileSync("bash", [
    "scripts/ci/verify-runtime-attestation-production.sh",
  ], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...env,
      EXPECTED_SUPABASE_REF: env.EXPECTED_SUPABASE_REF,
      PGSSLMODE: "require",
      PGOPTIONS: "-c default_transaction_read_only=on -c statement_timeout=12000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  guard(child.status === 0,
    "read-only PostgreSQL project identity / server-role ACL check failed");
  return true;
}

function assertGitHubContext(env) {
  guard(env.REPOSITORY === REPOSITORY,
    "unexpected repository context");
  guard(typeof env.GITHUB_TOKEN === "string" && env.GITHUB_TOKEN.length > 0,
    "GitHub read token unavailable");
}

export async function runDatabaseEnvironmentGate(env = process.env, fetchImpl = fetch) {
  assertGitHubContext(env);
  guard(REF.test(env.AUTHICHAIN_PRODUCTION_SUPABASE_PROJECT_REF || "") &&
    REF.test(env.EXPECTED_SUPABASE_REF || "") &&
    env.EXPECTED_SUPABASE_REF === env.AUTHICHAIN_PRODUCTION_SUPABASE_PROJECT_REF,
    "protected and independently dispatched Supabase project refs must match");

  assertSupabaseTarget({
    dbUrl: env.AUTHICHAIN_PRODUCTION_SUPABASE_DB_URL,
    projectRef: env.AUTHICHAIN_PRODUCTION_SUPABASE_PROJECT_REF,
    expectedRef: env.EXPECTED_SUPABASE_REF,
    supabaseUrl: env.NEXT_PUBLIC_SUPABASE_URL,
    anonKey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });
  verifyReadOnlyDatabaseIdentity(env);
  const databaseIdentityFingerprint = safeDatabaseIdentityFingerprint(
    env.RUNTIME_EXPECTED_DB_SYSTEM_IDENTIFIER,
    env.RUNTIME_EXPECTED_DATABASE_NAME,
  );
  verifyProductionSourceHasNoKnownBypass();
  await verifySupabaseRest({
    url: env.NEXT_PUBLIC_SUPABASE_URL,
    anonKey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    fetchImpl,
  });

  const environmentEvidence = await verifyEnvironmentAndBranch({
    token: env.GITHUB_TOKEN,
    fetchImpl,
    adminBypassAttestation: {
      disabled: env.AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_DISABLED,
      evidenceSha256: env.AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_EVIDENCE_SHA256,
      verifiedAt: env.AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_VERIFIED_AT,
    },
  });

  return {
    database: "read_only_identity_and_acl_verified",
    database_identity_fingerprint: databaseIdentityFingerprint,
    supabase_rest: "reachable_without_404",
    environment: {
      branch_policy: "protected_main_required_reviewers",
      administrator_bypass: environmentEvidence.adminBypassEvidence,
    },
  };
}

export async function runReleaseAndRuntimeGate(env = process.env, fetchImpl = fetch) {
  assertGitHubContext(env);

  const [mainBranch, comRun, appRun] = await Promise.all([
    githubGet("/branches/main", env.GITHUB_TOKEN, fetchImpl),
    readLatestWorkflowRun(WORKFLOWS.authichainCom, env.GITHUB_TOKEN, fetchImpl),
    readLatestWorkflowRun(WORKFLOWS.authichainApp, env.GITHUB_TOKEN, fetchImpl),
  ]);
  const mainSha = mainBranch?.commit?.sha;
  guard(mainBranch?.protected === true && SHA.test(mainSha || ""),
    "current protected main SHA is unavailable");
  assertDispatchMatchesMain(env.DISPATCH_SHA, mainSha);
  assertReleaseMatchesMain(comRun.sha, mainSha, WORKFLOWS.authichainCom);
  assertReleaseMatchesMain(appRun.sha, mainSha, WORKFLOWS.authichainApp);

  await verifyNoAnonymousAccessAndServerConnections({
    url: env.RUNTIME_ATTESTATION_URL,
    token: env.RUNTIME_ATTESTATION_KEY,
    appSha: mainSha,
    expectedIdentity: env.EXPECTED_DATABASE_IDENTITY_FINGERPRINT,
    fetchImpl,
  });

  return {
    releases: {
      current_main_sha: mainSha,
      authichain_com: {run: comRun.runNumber, sha: comRun.sha},
      authichain_app: {run: appRun.runNumber, sha: appRun.sha},
    },
    runtime: "anonymous_401_or_403_server_attestation_200",
  };
}

export async function runPreMigrationGates(env = process.env, fetchImpl = fetch) {
  const database = await runDatabaseEnvironmentGate(env, fetchImpl);
  const runtime = await runReleaseAndRuntimeGate({
    ...env,
    EXPECTED_DATABASE_IDENTITY_FINGERPRINT:
      env.EXPECTED_DATABASE_IDENTITY_FINGERPRINT || database.database_identity_fingerprint,
  }, fetchImpl);
  return {
    status: "PRE_MIGRATION_GATES_PASSED",
    ...database,
    ...runtime,
    migrations_executed: false,
  };
}

if (process.argv[1] &&
    import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2] || "all";
  const run = mode === "database"
    ? runDatabaseEnvironmentGate
    : mode === "runtime"
      ? runReleaseAndRuntimeGate
      : mode === "all"
        ? runPreMigrationGates
        : null;
  if (!run) {
    console.error("::error::mode must be database, runtime, or all");
    process.exitCode = 1;
  } else {
    run().then(result => {
      console.log(JSON.stringify(result));
      if (mode === "database" && process.env.GITHUB_OUTPUT) {
        guard(
          /^sha256:[a-f0-9]{20}$/.test(result.database_identity_fingerprint || ""),
          "database identity fingerprint output is missing or malformed",
        );
        appendFileSync(
          process.env.GITHUB_OUTPUT,
          "identity_fingerprint=" + result.database_identity_fingerprint + "\n",
        );
      }
    }).catch(error => {
      console.error("::error::" + (error instanceof Error ? error.message : "pre-migration gate failed"));
      process.exitCode = 1;
    });
  }
}
