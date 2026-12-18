#!/usr/bin/env node
/**
 * Buyer-authorized, non-production interoperability assurance runner.
 *
 * Dry run (default):
 *   node scripts/pilot/remote-interoperability-assurance.mjs \
 *     --plan pilot-plan.json --out ./pilot-output
 *
 * Execute only after written buyer authorization:
 *   PILOT_API_TOKEN=<credential> node scripts/pilot/remote-interoperability-assurance.mjs \
 *     --plan pilot-plan.json --approval buyer-authorization.json --execute --out ./pilot-output
 *
 * The credential is read from the environment, never from the plan or approval
 * file, and is never written to output. No redirects are followed. DELETE and
 * other destructive methods are not supported.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const VERSION = "authichain-remote-assurance-runner/1.0";
const MAX_REQUESTS = 50;
const MAX_RECORDS = 50;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_PLAN_BYTES = 1024 * 1024;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT"]);
const SAFE_HEADERS = new Set(["accept", "content-type", "idempotency-key", "x-test-case"]);
const SECRET_KEY = /authorization|cookie|password|passwd|secret|token|api[_-]?key|private[_-]?key|credential/i;
const NO_REDIRECT = "manual";

function sha256(bytes) {
  return "sha256:" + createHash("sha256").update(bytes).digest("hex");
}

function stableJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  const object = value;
  return "{" + Object.keys(object).sort().filter((key) => object[key] !== undefined)
    .map((key) => JSON.stringify(key) + ":" + stableJson(object[key])).join(",") + "}";
}

function safeId(value, label) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(value)
    ? value
    : fail(label + " must be a 1-100 character safe identifier");
}

function fail(message) {
  const error = new Error(message);
  error.code = "PILOT_VALIDATION";
  throw error;
}

function parseOrigin(raw, label) {
  let url;
  try { url = new URL(raw); } catch { return fail(label + " must be an absolute URL"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    return fail(label + " must be an origin only (no path, credentials, query, or fragment)");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    return fail(label + " must use HTTPS (HTTP is allowed only for loopback fixtures)");
  }
  return url.origin;
}

function pathAllowed(path, patterns) {
  return patterns.some((pattern) => {
    if (typeof pattern !== "string" || !pattern.startsWith("/") || pattern.includes("..")) return false;
    if (pattern.endsWith("*")) return path.startsWith(pattern.slice(0, -1));
    return path === pattern;
  });
}

function inspectNoSecrets(value, where) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => inspectNoSecrets(item, where + "[" + index + "]"));
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) fail(where + " contains a sensitive field name (" + key + "); credentials must be supplied only by environment");
    inspectNoSecrets(item, where + "." + key);
  }
}

function validatePlan(plan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) fail("plan must be a JSON object");
  const pilotId = safeId(plan.pilot_id, "pilot_id");
  const origin = parseOrigin(plan.target_origin, "target_origin");
  if (!Array.isArray(plan.cases) || plan.cases.length === 0 || plan.cases.length > MAX_REQUESTS) {
    fail("cases must contain 1-" + MAX_REQUESTS + " test cases");
  }
  const ids = new Set();
  let requestCount = 0;
  let recordCount = 0;
  const cases = plan.cases.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) fail("case " + index + " must be an object");
    const id = safeId(item.id, "case id");
    if (ids.has(id)) fail("duplicate case id: " + id);
    ids.add(id);
    const method = String(item.method || "").toUpperCase();
    if (!METHODS.has(method)) fail("case " + id + " has unsupported method; use GET, HEAD, POST, or PUT");
    if (typeof item.path !== "string" || !item.path.startsWith("/") ||
        item.path.startsWith("//") || item.path.includes("..") ||
        item.path.includes("?") || item.path.includes("#")) {
      fail("case " + id + " path must be a relative, query-free URL path without traversal");
    }
    if (!item.expected || typeof item.expected !== "object" ||
        !Array.isArray(item.expected.statuses) || item.expected.statuses.length === 0 ||
        !item.expected.statuses.every((status) => Number.isInteger(status) && status >= 100 && status <= 599)) {
      fail("case " + id + " must declare expected.statuses");
    }
    const repeat = item.repeat === undefined ? 1 : item.repeat;
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > 3) fail("case " + id + " repeat must be 1-3");
    const headers = item.headers || {};
    if (!headers || typeof headers !== "object" || Array.isArray(headers)) fail("case " + id + " headers must be an object");
    for (const key of Object.keys(headers)) {
      if (!SAFE_HEADERS.has(key.toLowerCase())) fail("case " + id + " header is not allowed in a plan: " + key);
      if (SECRET_KEY.test(key)) fail("case " + id + " must not store credentials in the plan");
    }
    if (item.body !== undefined) inspectNoSecrets(item.body, "case " + id + ".body");
    if (Array.isArray(item.body?.records)) recordCount += item.body.records.length;
    else if (Array.isArray(item.body)) recordCount += item.body.length;
    requestCount += repeat;
    return {
      id,
      method,
      path: item.path,
      ...(item.body !== undefined ? { body: item.body } : {}),
      headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), String(value)])),
      expected: {
        statuses: item.expected.statuses,
        json: Array.isArray(item.expected.json) ? item.expected.json : [],
      },
      repeat,
    };
  });
  if (requestCount > MAX_REQUESTS) fail("planned HTTP requests exceed " + MAX_REQUESTS);
  if (recordCount > MAX_RECORDS) fail("batch contains more than " + MAX_RECORDS + " record entries");
  return {
    pilot_id: pilotId,
    target_origin: origin,
    description: typeof plan.description === "string" ? plan.description.slice(0, 500) : "",
    cases,
    request_count: requestCount,
    record_count: recordCount,
  };
}

function validateApproval(approval, plan, now = new Date()) {
  if (!approval || typeof approval !== "object" || Array.isArray(approval)) fail("approval must be a JSON object");
  if (approval.environment !== "nonproduction") fail("buyer approval must explicitly identify a nonproduction environment");
  if (typeof approval.authorized_by !== "string" || !approval.authorized_by.trim()) fail("authorized_by is required");
  if (typeof approval.authorization_reference !== "string" || !approval.authorization_reference.trim()) {
    fail("authorization_reference is required");
  }
  const origin = parseOrigin(approval.origin, "approval.origin");
  if (origin !== plan.target_origin) fail("approval origin does not match the plan target_origin");
  const expires = Date.parse(approval.expires_at);
  if (!Number.isFinite(expires) || expires <= now.getTime()) fail("buyer authorization is expired or has an invalid expires_at");
  if (!Array.isArray(approval.allowed_paths) || approval.allowed_paths.length === 0) fail("allowed_paths is required");
  const maxRequests = approval.max_requests;
  if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > MAX_REQUESTS ||
      plan.request_count > maxRequests) {
    fail("planned requests exceed the buyer-authorized max_requests");
  }
  for (const item of plan.cases) {
    if (!pathAllowed(item.path, approval.allowed_paths)) {
      fail("case " + item.id + " path is outside the buyer-authorized allowlist");
    }
  }
  return {
    authorized_by: approval.authorized_by,
    authorization_reference: approval.authorization_reference,
    environment: approval.environment,
    origin,
    expires_at: new Date(expires).toISOString(),
    max_requests: maxRequests,
    allowed_paths: approval.allowed_paths,
  };
}

function redactJson(value) {
  if (Array.isArray(value)) return value.map(redactJson);
  if (!value || typeof value !== "object") return value;
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    output[key] = SECRET_KEY.test(key) ? "[REDACTED]" : redactJson(item);
  }
  return output;
}

function safeResponseHeaders(headers) {
  const keep = new Set(["content-type", "content-length", "etag", "last-modified", "x-request-id", "retry-after"]);
  const output = {};
  for (const [key, value] of headers.entries()) {
    if (keep.has(key.toLowerCase())) output[key.toLowerCase()] = value;
  }
  return output;
}

function getPath(value, path) {
  return path.split(".").reduce((current, part) => {
    if (current === null || current === undefined) return undefined;
    if (/^\d+$/.test(part)) return current[Number(part)];
    return current[part];
  }, value);
}

function evaluate(result, expected) {
  const reasons = [];
  if (!expected.statuses.includes(result.status)) reasons.push("unexpected_http_status");
  for (const check of expected.json) {
    if (!check || typeof check.path !== "string" || !("equals" in check)) {
      reasons.push("malformed_json_assertion");
      continue;
    }
    if (!result.json_ok) reasons.push("response_not_json");
    else if (JSON.stringify(getPath(result.json, check.path)) !== JSON.stringify(check.equals)) {
      reasons.push("json_assertion_failed:" + check.path);
    }
  }
  return { verdict: reasons.length === 0 ? "PASS" : "FAIL", reasons };
}

async function executeCase(testCase, plan, token, fetchImpl = fetch) {
  const url = new URL(testCase.path, plan.target_origin);
  const headers = new Headers(testCase.headers);
  headers.set("accept", headers.get("accept") || "application/json");
  if (token) headers.set("authorization", "Bearer " + token);
  let body;
  if (testCase.body !== undefined) {
    headers.set("content-type", headers.get("content-type") || "application/json");
    body = JSON.stringify(testCase.body);
  }
  const cases = [];
  for (let repeatIndex = 0; repeatIndex < testCase.repeat; repeatIndex++) {
    const startedAt = new Date().toISOString();
    try {
      const response = await fetchImpl(url, {
        method: testCase.method,
        headers,
        ...(body !== undefined ? { body } : {}),
        redirect: NO_REDIRECT,
        signal: AbortSignal.timeout(15000),
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > MAX_RESPONSE_BYTES) {
        cases.push({
          repeat: repeatIndex + 1,
          started_at: startedAt,
          status: response.status,
          headers: safeResponseHeaders(response.headers),
          response_bytes: bytes.byteLength,
          response_sha256: sha256(bytes),
          json_ok: false,
          body: "[BLOCKED: response exceeded 1 MiB capture limit]",
          verdict: "BLOCKED",
          reasons: ["response_too_large"],
        });
        continue;
      }
      const text = new TextDecoder().decode(bytes);
      let json;
      let jsonOk = false;
      try { json = redactJson(JSON.parse(text)); jsonOk = true; } catch { /* not JSON */ }
      const result = {
        repeat: repeatIndex + 1,
        started_at: startedAt,
        status: response.status,
        headers: safeResponseHeaders(response.headers),
        response_bytes: bytes.byteLength,
        response_sha256: sha256(bytes),
        json_ok: jsonOk,
        ...(jsonOk ? { body: json } : { body_text_preview: text.slice(0, 1000).replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]") }),
      };
      const decision = evaluate({ status: response.status, json_ok: jsonOk, json }, testCase.expected);
      cases.push({ ...result, verdict: decision.verdict, reasons: decision.reasons });
    } catch (error) {
      cases.push({
        repeat: repeatIndex + 1,
        started_at: startedAt,
        verdict: "BLOCKED",
        reasons: ["request_error:" + (error?.name || "Error")],
        error: String(error?.message || error).slice(0, 300),
      });
    }
  }
  return {
    id: testCase.id,
    method: testCase.method,
    path: testCase.path,
    expected: testCase.expected,
    request_sha256: sha256(Buffer.from(stableJson({
      method: testCase.method,
      path: testCase.path,
      headers: testCase.headers,
      body: testCase.body,
    }), "utf8")),
    request_body: testCase.body ?? null,
    request_headers: testCase.headers,
    runs: cases,
    verdict: cases.every((item) => item.verdict === "PASS") ? "PASS" :
      cases.some((item) => item.verdict === "FAIL") ? "FAIL" : "BLOCKED",
  };
}

function renderReport(result) {
  const lines = [
    "# Remote Interoperability Assurance Report",
    "",
    "- Pilot: " + result.pilot_id,
    "- Runner: " + VERSION,
    "- Target origin: " + result.target_origin,
    "- Mode: " + result.mode,
    "- Started: " + result.started_at,
    "- Overall: **" + result.verdict + "**",
    "- Requests: " + result.requests_executed + "/" + result.requests_planned,
    "",
    "## Case results",
    "",
    "| Case | Method | Path | Result | Details |",
    "|---|---|---|---|---|",
  ];
  for (const item of result.cases) {
    lines.push("| " + item.id + " | " + item.method + " | " + item.path + " | " + item.verdict + " | " +
      (item.runs.flatMap((run) => run.reasons || []).join(", ") || "expected behavior observed") + " |");
  }
  lines.push("", "## Interpretation", "",
    "PASS means the captured response satisfied the buyer-authored expected status and JSON assertions. FAIL means at least one expectation was not met. BLOCKED means a request was not executed or could not be evaluated. A PASS does not certify regulatory compliance, security, production readiness, or physical-product authenticity.",
    "",
    "## Evidence integrity", "",
    "The accompanying manifest contains SHA-256 digests for the plan snapshot, results, and this report. Preserve original buyer-supplied inputs and recompute the digests independently.");
  return lines.join("\n") + "\n";
}

export async function runPilot({ plan, approval, execute = false, token = process.env.PILOT_API_TOKEN, fetchImpl = fetch }) {
  const normalizedPlan = validatePlan(plan);
  const now = new Date();
  const normalizedApproval = execute ? validateApproval(approval, normalizedPlan, now) : null;
  if (execute && (!token || token.length < 8)) fail("PILOT_API_TOKEN must be set in the environment for execution");
  const startedAt = now.toISOString();
  const cases = [];
  let executed = 0;
  for (const item of normalizedPlan.cases) {
    if (!execute) {
      cases.push({
        id: item.id, method: item.method, path: item.path, expected: item.expected,
        verdict: "BLOCKED", runs: [{ verdict: "BLOCKED", reasons: ["dry_run_only_no_buyer_requests_sent"] }],
      });
      continue;
    }
    const result = await executeCase(item, normalizedPlan, token, fetchImpl);
    executed += result.runs.length;
    cases.push(result);
  }
  const verdict = !execute ? "BLOCKED" :
    cases.some((item) => item.verdict === "FAIL") ? "FAIL" :
      cases.some((item) => item.verdict === "BLOCKED") ? "BLOCKED" : "PASS";
  return {
    schema: "authichain.remote-interoperability-assurance/1",
    runner: VERSION,
    pilot_id: normalizedPlan.pilot_id,
    target_origin: normalizedPlan.target_origin,
    mode: execute ? "buyer-authorized-nonproduction" : "dry-run",
    ...(normalizedApproval ? { authorization: normalizedApproval } : {}),
    started_at: startedAt,
    verdict,
    requests_planned: normalizedPlan.request_count,
    requests_executed: executed,
    records_in_plan: normalizedPlan.record_count,
    cases,
  };
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--execute") out.execute = true;
    else if (["--plan", "--approval", "--out"].includes(argv[i])) out[argv[i].slice(2)] = argv[++i];
    else fail("unknown argument: " + argv[i]);
  }
  if (!out.plan) fail("--plan is required");
  return out;
}

async function main() {
  const options = args(process.argv.slice(2));
  const planBytes = readFileSync(resolve(options.plan));
  if (planBytes.byteLength > MAX_PLAN_BYTES) fail("plan exceeds 1 MiB");
  const plan = JSON.parse(planBytes.toString("utf8"));
  const approval = options.execute
    ? JSON.parse(readFileSync(resolve(options.approval || fail("--approval is required with --execute")), "utf8"))
    : null;
  const result = await runPilot({
    plan,
    approval,
    execute: options.execute === true,
  });
  const outDir = resolve(options.out || "./pilot-output/" + result.pilot_id);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const planSnapshot = JSON.stringify(plan, null, 2) + "\n";
  const results = JSON.stringify(result, null, 2) + "\n";
  const report = renderReport(result);
  const files = {
    "plan.snapshot.json": planSnapshot,
    "results.json": results,
    "report.md": report,
  };
  const digests = [];
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(resolve(outDir, name), value, { mode: 0o600 });
    digests.push(sha256(Buffer.from(value, "utf8")).replace(/^sha256:/, "") + "  " + name);
  }
  writeFileSync(resolve(outDir, "SHA256SUMS.txt"), digests.join("\n") + "\n", { mode: 0o600 });
  process.stdout.write(JSON.stringify({
    verdict: result.verdict,
    mode: result.mode,
    report: resolve(outDir, "report.md"),
    manifest: resolve(outDir, "SHA256SUMS.txt"),
    requests_executed: result.requests_executed,
  }, null, 2) + "\n");
  if (result.verdict === "FAIL") process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write("pilot runner: " + String(error?.message || error) + "\n");
    process.exitCode = 2;
  });
}
