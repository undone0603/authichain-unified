#!/usr/bin/env node
/**
 * Read-only post-deploy live contract smoke test for AuthiChain public endpoints.
 * Strictly read-only (GET only, no auth tokens, no payments, exit non-zero on regression).
 */
const baseArgIdx = process.argv.indexOf("--base");
const defaultBase = "https:" + "//authichain.com";
const BASE = (baseArgIdx !== -1 && process.argv[baseArgIdx + 1]
  ? process.argv[baseArgIdx + 1]
  : process.env.SMOKE_BASE_URL || defaultBase
).replace(/\/+$/, "");

const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 15000);

async function fetchJson(path) {
  const url = `${BASE}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* leave null */ }
    return { url, status: res.status, headers: res.headers, json, text };
  } finally {
    clearTimeout(timer);
  }
}

const checks = [
  {
    name: "GET /api/x402?dry_run=true returns HTTP 200",
    path: "/api/x402?dry_run=true",
    assert(res) {
      if (res.status !== 200) return `expected HTTP 200, got ${res.status}`;
      if (!res.json || typeof res.json !== "object") return "expected JSON object body";
      return null;
    },
  },
  {
    name: "GET /.well-known/agent-card.json returns HTTP 200 with protocolVersion 1.0",
    path: "/.well-known/agent-card.json",
    assert(res) {
      if (res.status !== 200) return `expected HTTP 200, got ${res.status}`;
      if (!res.json || res.json.protocolVersion !== "1.0") {
        return `expected protocolVersion "1.0", got ${JSON.stringify(res.json?.protocolVersion)}`;
      }
      return null;
    },
  },
  {
    name: "GET /openapi.json returns HTTP 200 valid OpenAPI JSON",
    path: "/openapi.json",
    assert(res) {
      if (res.status !== 200) return `expected HTTP 200, got ${res.status}`;
      if (!res.json || (!res.json.openapi && !res.json.swagger)) {
        return "expected JSON with openapi or swagger version field";
      }
      return null;
    },
  },
];

let failed = 0;
for (const check of checks) {
  try {
    const res = await fetchJson(check.path);
    const err = check.assert(res);
    if (err) {
      failed += 1;
      console.error(`FAIL: ${check.name} (${res.url}) -> ${err}`);
    } else {
      console.log(`PASS: ${check.name} (${res.status})`);
    }
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${check.name} -> ${err?.message || err}`);
  }
}

if (failed > 0) {
  console.error(`\nLive contract smoke check failed (${failed}/${checks.length}).`);
  process.exit(1);
}
console.log(`\nAll ${checks.length} live contract smoke checks passed.`);
