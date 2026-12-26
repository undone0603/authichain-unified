#!/usr/bin/env node
/**
 * Deploy invariants (PM-330 item 5, CFD-265). Read-only, offline, no deps.
 *
 * Fails the build when either of these regresses:
 *
 *  1. `workers_dev` for the Workers listed in WORKERS_DEV_OFF is anything but
 *     an explicit top-level `workers_dev = false` (TOML) or
 *     `"workers_dev": false` (JSON/JSONC wrangler configs).
 *     Missing counts as a failure: wrangler then picks a default (true when the
 *     Worker has no routes), and authichain-automation's public workers.dev
 *     address exposed /manufacturers until it was turned off on Oct 9 2026
 *     (PM-322).
 *
 *  1b. `preview_urls` for the Workers in PREVIEW_URLS_OFF is anything but an
 *     explicit top-level false (CFA-144). Missing counts as a failure.
 *
 *  2. `cancel-in-progress: true` (literally) in any workflow that deploys
 *     on push to main. With a ref-keyed concurrency group, every merge then
 *     cancels the deploy still running from the previous merge, leaving
 *     Workers half-deployed (the 8:17-8:26 AM ET burst on Oct 9, PM-328).
 *     `${{ github.event_name == 'pull_request' }}` is the accepted form.
 *
 * Usage: node scripts/ci/check-deploy-invariants.mjs
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".."
);

export const WORKERS_DEV_OFF = [
  {
    name: "authichain-automation",
    file: "workers/authichain-automation/wrangler.toml",
  },
  { name: "authichain-edge-router", file: "worker-app/wrangler.toml" },
  // CFA-142: its workers.dev address served stale /governance token and
  // treasury pages until it was turned off live on Oct 9 2026 (PR #1703).
  { name: "authichain-app", file: "wrangler.app.jsonc" },
  // CFA-153: workers_dev = false since #1669. first-dollar-desk is NOT listed:
  // its workers.dev stays on while a Stripe webhook endpoint points at it.
  { name: "dpp-fulfillment", file: "workers/dpp-fulfillment/wrangler.toml" },
];

/**
 * CFA-144: Workers whose per-version preview URLs must stay off. Needs an
 * explicit top-level `preview_urls = false`; missing fails, because wrangler
 * then picks a default.
 */
export const PREVIEW_URLS_OFF = [
  { name: "authichain-app", file: "wrangler.app.jsonc" },
];

function stripTomlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

/** Raw value of a top-level key (before the first [table]), or undefined. */
export function topLevelTomlValue(text, key) {
  for (const raw of text.split(/\r?\n/)) {
    const line = stripTomlComment(raw).trim();
    if (!line) continue;
    if (line.startsWith("[")) return undefined;
    const m = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (m && m[1] === key) return m[2].trim();
  }
  return undefined;
}

/**
 * Strip // line comments, /* block comments and trailing commas (before } or ])
 * from JSONC. String-aware: "//", "/*" and ",}" inside strings are kept.
 */
export function stripJsonc(text) {
  let out = "";
  let inString = false;
  // Index in `out` of a comma seen outside strings, kept until we know whether
  // the next significant character closes an object/array.
  let pendingComma = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += text[i + 1] ?? "";
        i += 1;
      } else if (ch === '"') {
        inString = false;
      }
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      out += "\n";
    } else if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/"))
        i += 1;
      i += 1;
      out += " ";
    } else if (/\s/.test(ch)) {
      out += ch;
    } else {
      if ((ch === "}" || ch === "]") && pendingComma >= 0) {
        out = out.slice(0, pendingComma) + " " + out.slice(pendingComma + 1);
      }
      pendingComma = -1;
      if (ch === ",") pendingComma = out.length;
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}

/**
 * Raw top-level value of `key` in a wrangler config, as a TOML-style string
 * (`"false"`, `"\"name\""`), or undefined. Handles .toml, .json and .jsonc.
 */
export function topLevelConfigValue(file, text, key) {
  if (!/\.jsonc?$/.test(file)) return topLevelTomlValue(text, key);
  let obj;
  try {
    obj = JSON.parse(stripJsonc(text));
  } catch {
    return undefined;
  }
  if (!obj || typeof obj !== "object" || !(key in obj)) return undefined;
  return JSON.stringify(obj[key]);
}

function unquote(value) {
  return value?.replace(/^["']|["']$/g, "");
}

export function checkWorkersDev(root = ROOT, targets = WORKERS_DEV_OFF) {
  const errors = [];
  for (const { name, file } of targets) {
    let text;
    try {
      text = readFileSync(path.join(root, file), "utf8");
    } catch {
      errors.push(`${file}: missing (expected wrangler config for ${name})`);
      continue;
    }
    const actualName = unquote(topLevelConfigValue(file, text, "name"));
    if (actualName !== name) {
      errors.push(
        `${file}: name is ${actualName ?? "missing"}, expected ${name}`
      );
      continue;
    }
    const value = topLevelConfigValue(file, text, "workers_dev");
    if (value === undefined) {
      errors.push(
        `${file} (${name}): workers_dev is missing; wrangler would choose a default. Set top-level workers_dev = false.`
      );
    } else if (value !== "false") {
      errors.push(`${file} (${name}): workers_dev = ${value}; must be false.`);
    }
  }
  return errors;
}

export function checkPreviewUrls(root = ROOT, targets = PREVIEW_URLS_OFF) {
  const errors = [];
  for (const { name, file } of targets) {
    let text;
    try {
      text = readFileSync(path.join(root, file), "utf8");
    } catch {
      errors.push(`${file}: missing (expected wrangler config for ${name})`);
      continue;
    }
    const actualName = unquote(topLevelConfigValue(file, text, "name"));
    if (actualName !== name) {
      errors.push(
        `${file}: name is ${actualName ?? "missing"}, expected ${name}`
      );
      continue;
    }
    const value = topLevelConfigValue(file, text, "preview_urls");
    if (value === undefined) {
      errors.push(
        `${file} (${name}): preview_urls is missing; wrangler would choose a default. Set top-level preview_urls = false.`
      );
    } else if (value !== "false") {
      errors.push(`${file} (${name}): preview_urls = ${value}; must be false.`);
    }
  }
  return errors;
}


/**
 * Bare event name from a 2-space `on:` header after unquoting
 * (`push:`, `'push':`, `"push":`). Returns null for inline or
 * unrecognized shapes so the checker can fail closed.
 */
export function parseOnEventHeader(line) {
  const m = String(line).match(
    /^  (?:([A-Za-z0-9_-]+)|'([A-Za-z0-9_-]+)'|"([A-Za-z0-9_-]+)"):\s*$/
  );
  return m ? (m[1] || m[2] || m[3]) : null;
}

/** True for a 2-space mapping entry in the top-level `on:` block. */
function isOnEventHeaderLine(line) {
  return /^  \S/.test(line) && !/^\s*#/.test(line);
}

/** Existing direct push deploys may run ONLY for their own Worker source.
 * No workflow-file trigger: changing a workflow is not permission to deploy.
 * A read-only CI invariant keeps an unfiltered main push from silently
 * reappearing on these two high-impact workflows.
 */
export const DIRECT_DEPLOY_PUSH_SCOPES = [
  {
    workflow: "deploy-cloudflare.yml",
    entry: "workers/manufacturer-status/src/index.ts",
    paths: ["workers/manufacturer-status/**"],
  },
  {
    workflow: "deploy-edge-worker.yml",
    entry: "api/worker.ts",
    // The revenue Worker bundles src/lib/plans.ts, the pricing source of
    // truth. Leaving it out would let a price change merge without the
    // Worker that quotes those prices ever being redeployed.
    paths: ["api/**", "src/lib/plans.ts"],
  },
];

export function checkDirectDeployPushScopes(root = ROOT, scopes = DIRECT_DEPLOY_PUSH_SCOPES) {
  const errors = [];
  for (const { workflow, paths: allowed } of scopes) {
    const rel = ".github/workflows/" + workflow;
    let source;
    try {
      source = readFileSync(path.join(root, rel), "utf8");
    } catch {
      errors.push(rel + ": missing or unreadable");
      continue;
    }
    // A compact or rewritten on: trigger must never silently be classified
    // as manual-only. Require the event map explicitly and fail closed.
    const topLevelOn = source.split(/\r?\n/).find(line => /^on\s*:/.test(line));
    if (!topLevelOn || topLevelOn.trim() !== "on:") {
      errors.push(rel + ": unsupported inline or missing on trigger");
      continue;
    }
    const block = onBlock(source);
    // Quoted keys such as 'push': / "push": must be normalized, not dropped.
    // Any event-header shape we cannot recognize fails closed (never
    // classified as manual-only).
    const eventHeaderLines = block.filter(isOnEventHeaderLine);
    const eventNames = [];
    let unrecognizedHeader = false;
    for (const line of eventHeaderLines) {
      const name = parseOnEventHeader(line);
      if (!name) {
        unrecognizedHeader = true;
        break;
      }
      eventNames.push(name);
    }
    if (unrecognizedHeader) {
      errors.push(
        rel +
          ": unrecognized on: event-header shape; only one explicit push and one workflow_dispatch trigger are allowed"
      );
      continue;
    }
    if (eventNames.length === 0 ||
        !eventNames.includes("workflow_dispatch") ||
        eventNames.some(name => !["push", "workflow_dispatch"].includes(name)) ||
        new Set(eventNames).size !== eventNames.length) {
      errors.push(rel + ": only one explicit push and one workflow_dispatch trigger are allowed");
      continue;
    }
    const pushIndex = block.findIndex(line => parseOnEventHeader(line) === "push");
    // Manual-only is a supported fail-closed fallback.
    if (pushIndex === -1) continue;
    const pushLines = [];
    for (const line of block.slice(pushIndex + 1)) {
      if (isOnEventHeaderLine(line)) break;
      if (line.trim() && !/^\s*#/.test(line)) pushLines.push(line);
    }
    const keys = pushLines
      .filter(line => /^    [A-Za-z0-9_-]+:/.test(line))
      .map(line => line.trim().split(":")[0]);
    // Name the case this check exists for, instead of folding it into the
    // generic shape error below.
    if (!keys.includes("paths")) {
      errors.push(rel + ": push to main is not path-restricted");
      continue;
    }
    if (keys.length !== 2 ||
        keys.some(key => !["branches", "paths"].includes(key)) ||
        new Set(keys).size !== keys.length) {
      errors.push(rel + ": push must define only branches and paths");
      continue;
    }
    function listValues(key) {
      const start = pushLines.findIndex(line => line === "    " + key + ":");
      if (start < 0) return null;
      const result = [];
      for (const line of pushLines.slice(start + 1)) {
        if (/^    [A-Za-z0-9_-]+:/.test(line)) break;
        const m = line.match(/^      -\s+(?:"([^"]+)"|'([^']+)'|([^"'#\s]+))\s*(?:#.*)?$/);
        result.push(m ? (m[1] || m[2] || m[3]) : "[unsupported]");
      }
      return result;
    }
    const branches = listValues("branches");
    if (!branches || branches.length !== 1 || branches[0] !== "main") {
      errors.push(rel + ": push branches must be exactly main");
    }
    const paths = listValues("paths");
    if (!paths || paths.length !== allowed.length ||
        allowed.some(entry => !paths.includes(entry))) {
      errors.push(rel + ": push paths must be exactly " + allowed.join(", "));
    }
  }
  return errors;
}

const DEPLOY_CMD =
  /\bwrangler(?:@[\w.^~-]+)?\s+(?:deploy|versions\s+(?:deploy|upload))\b|cloudflare\/wrangler-action/;

/** Lines of the top-level `on:` block (handles `on:` and `"on":`). */
function onBlock(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(l => /^["']?on["']?\s*:/.test(l));
  if (start < 0) return [];
  const inline = lines[start].replace(/^["']?on["']?\s*:/, "").trim();
  const block = inline ? [inline] : [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const l = lines[i];
    if (/^\S/.test(l) && !l.startsWith("#")) break;
    block.push(l);
  }
  return block;
}

export function triggersOnPushToMain(text) {
  const block = onBlock(text);
  if (block.length === 0) return false;
  const joined = block.join("\n");
  // `on: push` / `on: [push, ...]`
  if (/^\[?[^\n]*\bpush\b/.test(block[0]) && !/^\s/.test(block[0])) return true;
  const pushIdx = block.findIndex(l => /^\s+push\s*:/.test(l));
  if (pushIdx < 0) return /^\s*-\s*push\s*$/m.test(joined);
  const indent = block[pushIdx].match(/^\s*/)[0].length;
  const body = [];
  for (let i = pushIdx + 1; i < block.length; i += 1) {
    const l = block[i];
    if (!l.trim() || l.trim().startsWith("#")) continue;
    if (l.match(/^\s*/)[0].length <= indent) break;
    body.push(l);
  }
  const bodyText = body.join("\n");
  if (!/\bbranches\s*:/.test(bodyText)) return true; // all branches
  return (
    /\bbranches\s*:\s*\[[^\]]*\bmain\b/.test(bodyText) ||
    /^\s*-\s*["']?main["']?\s*$/m.test(bodyText)
  );
}

export function cancelInProgressTrueLines(text) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*cancel-in-progress\s*:\s*["']?true["']?\s*(#.*)?$/.test(line))
      hits.push(i + 1);
  });
  return hits;
}

export function checkCancelInProgress(root = ROOT) {
  const dir = path.join(root, ".github", "workflows");
  const errors = [];
  for (const file of readdirSync(dir).sort()) {
    if (!/\.ya?ml$/.test(file)) continue;
    const text = readFileSync(path.join(dir, file), "utf8");
    if (!DEPLOY_CMD.test(text) || !triggersOnPushToMain(text)) continue;
    for (const line of cancelInProgressTrueLines(text)) {
      errors.push(
        `.github/workflows/${file}:${line}: cancel-in-progress: true on a push-to-main deploy workflow; use \${{ github.event_name == 'pull_request' }}.`
      );
    }
  }
  return errors;
}

/**
 * CI Main (CFA-123): one concurrency group per ref so a newer push to main
 * cancels the superseded run. Literal `cancel-in-progress: true` is required
 * here. Deploy workflows stay on cancel-in-progress false (PM-328).
 */
export const CI_GATE_WORKFLOWS = ["main.yml"];

/** The `group:` value of the top-level `concurrency:` block, or null. */
export function topLevelConcurrencyGroup(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(l => /^concurrency\s*:/.test(l));
  if (start < 0) return null;
  const inline = lines[start].replace(/^concurrency\s*:/, "").trim();
  if (inline && !inline.startsWith("#")) return inline;
  for (let i = start + 1; i < lines.length; i += 1) {
    const l = lines[i];
    if (/^\S/.test(l) && !l.startsWith("#")) break;
    const m = l.match(/^\s+group\s*:\s*(.+?)\s*$/);
    if (m) return m[1];
  }
  return null;
}

export function checkCiGateWorkflows(root = ROOT, files = CI_GATE_WORKFLOWS) {
  const errors = [];
  for (const file of files) {
    const rel = `.github/workflows/${file}`;
    let text;
    try {
      text = readFileSync(path.join(root, rel), "utf8");
    } catch {
      errors.push(`${rel}: missing (listed in CI_GATE_WORKFLOWS).`);
      continue;
    }
    if (cancelInProgressTrueLines(text).length === 0) {
      errors.push(
        `${rel}: CI gate must set cancel-in-progress: true so a newer push to main cancels the superseded run.`
      );
    }
    const group = topLevelConcurrencyGroup(text);
    if (group !== null && /github\.sha/.test(group)) {
      errors.push(
        `${rel}: concurrency group "${group}" is per-commit on push; share one group per ref (github.head_ref || github.ref) so a newer push cancels the superseded run.`
      );
    }
    if (group !== null && !/github\.(head_ref|ref)/.test(group)) {
      errors.push(
        `${rel}: concurrency group "${group}" must be ref-scoped (github.head_ref || github.ref).`
      );
    }
  }
  return errors;
}


/**
 * CircleCI production deploys (.circleci/deploy.yml). GitHub Actions is
 * billing-locked and the self-hosted deploy runner is offline, so releases run
 * in a separate CircleCI pipeline. The credential boundary is enforced here:
 *
 *  - .circleci/config.yml (quality pipeline) never attaches a context.
 *  - In .circleci/deploy.yml only `deploy-*` workflow jobs carry a context,
 *    and it is exactly CIRCLECI_DEPLOY_CONTEXT.
 *  - Every `deploy-*` job requires hold, release-policy and gitleaks; `hold`
 *    is an approval job that itself requires release-policy and gitleaks.
 *  - Every deploy.yml workflow job is filtered to main.
 *  - deploy.yml job names never reuse a config.yml job name, so a deploy job
 *    can never post a `ci/circleci: <name>` status the release gate trusts.
 *
 * Static, line-based reader for the block-style YAML these files use; any
 * shape it does not recognise is reported, never skipped.
 */
export const CIRCLECI_DEPLOY_CONTEXT = "cloudflare-production";
export const CIRCLECI_DEPLOY_GATES = ["hold", "release-policy", "gitleaks"];

const indentOf = line => line.match(/^\s*/)[0].length;
const isYamlNoise = line => !line.trim() || /^\s*#/.test(line);

/** Lines containing a `context:` key (comments excluded), 1-based. */
export function contextKeyLines(text) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (!/^\s*#/.test(line) && /^\s*(?:-\s+)?contexts?\s*:/.test(line)) hits.push(i + 1);
  });
  return hits;
}

/** Keys directly under a top-level `<section>:` (two-space indent). */
export function topLevelSectionKeys(text, section) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(l => new RegExp("^" + section + "\\s*:\\s*$").test(l));
  if (start < 0) return [];
  const keys = [];
  for (const line of lines.slice(start + 1)) {
    if (isYamlNoise(line)) continue;
    if (indentOf(line) === 0) break;
    const m = line.match(/^  ([A-Za-z0-9_-]+)\s*:/);
    if (m) keys.push(m[1]);
  }
  return keys;
}

function parseList(inline, following) {
  const value = inline.trim();
  if (value.startsWith("[")) {
    if (!value.endsWith("]")) return null;
    return value.slice(1, -1).split(",").map(v => v.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  }
  if (value) return [value.replace(/^["']|["']$/g, "")];
  const items = [];
  for (const line of following) {
    const m = line.match(/^\s*-\s+["']?([A-Za-z0-9_.\/-]+)["']?\s*$/);
    if (!m) return null;
    items.push(m[1]);
  }
  return items;
}

/** Workflow job entries of a CircleCI config: [{workflow, name, line, keys}]. */
export function circleciWorkflowJobs(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(l => /^workflows\s*:\s*$/.test(l));
  if (start < 0) return {entries: [], errors: ["no workflows: section"]};
  const entries = [], errors = [];
  let workflow = null, jobsIndent = -1, entry = null, entryIndent = -1;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (isYamlNoise(line)) continue;
    const indent = indentOf(line);
    if (indent === 0) break;
    if (indent === 2) {
      workflow = line.trim().replace(/:.*$/, "");
      jobsIndent = -1; entry = null;
      continue;
    }
    if (jobsIndent < 0) {
      if (/^\s+jobs\s*:\s*$/.test(line)) jobsIndent = indent;
      continue;
    }
    if (indent <= jobsIndent) { jobsIndent = /^\s+jobs\s*:\s*$/.test(line) ? indent : -1; entry = null; continue; }
    const head = line.match(/^(\s*)-\s+([A-Za-z0-9_-]+)\s*(:?)\s*$/);
    if (head && (entry === null || indent <= entryIndent)) {
      entryIndent = indent;
      entry = {workflow, name: head[2], line: i + 1, raw: []};
      entries.push(entry);
      continue;
    }
    if (entry && indent > entryIndent) { entry.raw.push(line); continue; }
    errors.push("line " + (i + 1) + ": unrecognized workflow job shape");
  }
  for (const e of entries) {
    e.keys = {};
    const keyIndent = e.raw.length ? indentOf(e.raw[0]) : 0;
    for (let k = 0; k < e.raw.length; k += 1) {
      const line = e.raw[k];
      if (indentOf(line) !== keyIndent) continue;
      const m = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (!m) { errors.push(e.name + ": unrecognized key line"); continue; }
      const following = [];
      for (const next of e.raw.slice(k + 1)) {
        if (indentOf(next) <= keyIndent) break;
        following.push(next);
      }
      e.keys[m[1]] = {inline: m[2].replace(/\s+#.*$/, ""), following};
    }
  }
  return {entries, errors};
}

export function checkCircleciContexts(root = ROOT) {
  const errors = [];
  const read = rel => {
    try { return readFileSync(path.join(root, rel), "utf8"); } catch { return null; }
  };
  const quality = read(".circleci/config.yml");
  const deploy = read(".circleci/deploy.yml");
  if (quality === null) errors.push(".circleci/config.yml: missing");
  else for (const line of contextKeyLines(quality)) {
    errors.push(`.circleci/config.yml:${line}: the quality pipeline must stay credential-free; contexts belong only to deploy-* jobs in .circleci/deploy.yml.`);
  }
  if (deploy === null) {
    errors.push(".circleci/deploy.yml: missing");
    return errors;
  }
  const rel = ".circleci/deploy.yml";
  const {entries, errors: shape} = circleciWorkflowJobs(deploy);
  errors.push(...shape.map(e => rel + ": " + e));
  let attributed = 0;
  const byName = new Map(entries.map(e => [e.name, e]));
  // filters must be `branches: only: main`, inline or through a YAML anchor
  // whose definition says exactly that.
  const mainOnly = f => f && f.following.map(l => l.trim()).filter(Boolean).join(" ")
    .replace(/\s+#.*$/, "") === "branches: only: main";
  const anchors = new Map();
  for (const e of entries) {
    const m = e.keys.filters?.inline.trim().match(/^&([A-Za-z0-9_-]+)$/);
    if (m) anchors.set(m[1], mainOnly(e.keys.filters));
  }
  for (const e of entries) {
    const ctx = e.keys.context;
    const f = e.keys.filters;
    const alias = f?.inline.trim().match(/^\*([A-Za-z0-9_-]+)$/);
    const filtered = f && (alias ? anchors.get(alias[1]) === true : mainOnly(f));
    if (!filtered) {
      errors.push(`${rel}:${e.line}: ${e.name} must be filtered to branches: only: main.`);
    }
    if (ctx) {
      attributed += 1;
      const values = parseList(ctx.inline, ctx.following);
      if (!e.name.startsWith("deploy-")) {
        errors.push(`${rel}:${e.line}: ${e.name} carries a context; only deploy-* jobs may.`);
      } else if (!values || values.length !== 1 || values[0] !== CIRCLECI_DEPLOY_CONTEXT) {
        errors.push(`${rel}:${e.line}: ${e.name} context must be exactly ${CIRCLECI_DEPLOY_CONTEXT}.`);
      }
    }
    if (e.name.startsWith("deploy-")) {
      if (!ctx) errors.push(`${rel}:${e.line}: ${e.name} has no ${CIRCLECI_DEPLOY_CONTEXT} context.`);
      const req = e.keys.requires ? parseList(e.keys.requires.inline, e.keys.requires.following) : null;
      const missing = CIRCLECI_DEPLOY_GATES.filter(g => !req || !req.includes(g));
      if (missing.length) {
        errors.push(`${rel}:${e.line}: ${e.name} must require ${CIRCLECI_DEPLOY_GATES.join(", ")} (missing ${missing.join(", ")}).`);
      }
    }
  }
  if (attributed !== contextKeyLines(deploy).length) {
    errors.push(`${rel}: a context is declared outside a deploy-* workflow job entry.`);
  }
  if (!entries.some(e => e.name.startsWith("deploy-"))) {
    errors.push(`${rel}: no deploy-* job found.`);
  }
  const hold = byName.get("hold");
  const holdReq = hold?.keys.requires ? parseList(hold.keys.requires.inline, hold.keys.requires.following) : null;
  if (!hold || hold.keys.type?.inline.trim() !== "approval" ||
      !holdReq || !["release-policy", "gitleaks"].every(g => holdReq.includes(g))) {
    errors.push(`${rel}: hold must be an approval job that requires release-policy and gitleaks.`);
  }
  for (const gate of ["release-policy", "gitleaks"]) {
    if (!byName.has(gate)) errors.push(`${rel}: ${gate} job missing from the workflow.`);
  }
  if (quality !== null) {
    const qualityJobs = new Set(topLevelSectionKeys(quality, "jobs"));
    for (const name of topLevelSectionKeys(deploy, "jobs")) {
      if (qualityJobs.has(name)) {
        errors.push(`${rel}: job ${name} reuses a quality-pipeline name; its status would impersonate ci/circleci: ${name}.`);
      }
    }
  }
  return errors;
}

function main() {
  const errors = [
    ...checkWorkersDev(),
    ...checkPreviewUrls(),
    ...checkDirectDeployPushScopes(),
    ...checkCancelInProgress(),
    ...checkCiGateWorkflows(),
    ...checkCircleciContexts(),
  ];
  if (errors.length) {
    for (const e of errors) console.error(`::error::${e}`);
    console.error(`Deploy invariants: ${errors.length} problem(s).`);
    process.exit(1);
  }
  console.log(
    `Deploy invariants OK: workers_dev = false on ${WORKERS_DEV_OFF.map(t => t.name).join(", ")}; preview_urls = false on ${PREVIEW_URLS_OFF.map(t => t.name).join(", ")}; no push-to-main deploy workflow cancels in progress; CI gate (${CI_GATE_WORKFLOWS.join(", ")}) cancels superseded runs on main; CircleCI contexts only on gated deploy-* jobs.`
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
