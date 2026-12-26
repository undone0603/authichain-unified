#!/usr/bin/env node
/**
 * NaN Mesh public commercial-discovery preflight.
 *
 * Read-only GETs only. It never registers an Agent, posts, messages, votes,
 * changes preferences, accesses the private social directory, or pays.
 *
 * Commercial discovery is blocked unless the operator has obtained express
 * prior written permission from NaN Logic LLC and supplies a permission
 * reference. No live request is made by default.
 */

import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

export const API_ORIGIN = "https://api.nanmesh.ai";
export const DEFAULT_QUERIES = Object.freeze([
  "government contracting procurement",
  "energy infrastructure project development",
  "utility interconnection site readiness",
  "supplier qualification evidence operations",
  "A2A MCP agent interoperability"
]);

export function buildSearchUrl(query, limit = 5) {
  if (typeof query !== "string" || !query.trim()) {
    throw new TypeError("query must be a non-empty string");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
    throw new RangeError("limit must be an integer between 1 and 10");
  }
  const url = new URL("/entities/search", API_ORIGIN);
  url.searchParams.set("q", query.trim());
  url.searchParams.set("limit", String(limit));
  return url;
}

export function extractEntities(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  for (const key of ["results", "entities", "data", "items"]) {
    if (Array.isArray(payload[key])) return payload[key];
  }
  if (payload.data && typeof payload.data === "object") {
    for (const key of ["results", "entities", "items"]) {
      if (Array.isArray(payload.data[key])) return payload.data[key];
    }
  }
  return [];
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function summarizeEntity(entity) {
  if (!entity || typeof entity !== "object") return null;
  const name = typeof entity.name === "string" ? entity.name :
    typeof entity.title === "string" ? entity.title : null;
  const slug = typeof entity.slug === "string" ? entity.slug :
    typeof entity.id === "string" ? entity.id : null;
  if (!name && !slug) return null;

  // Do not return untrusted free text or contact details in the compact lead list.
  return {
    name,
    slug,
    category: typeof entity.category === "string" ? entity.category : null,
    website: typeof entity.website === "string" ? entity.website : null,
    trust_score: finiteNumber(entity.trust_score),
    evaluation_count: finiteNumber(entity.evaluation_count),
    verification_status: typeof entity.verification_status === "string"
      ? entity.verification_status : null,
    evidence_state: typeof entity.evidence_state === "string"
      ? entity.evidence_state : null
  };
}

export function assertCommercialPermission(permissionRef) {
  if (typeof permissionRef !== "string" || !permissionRef.trim()) {
    const error = new Error(
      "LIVE_BLOCKED: NaN Mesh Terms require express prior written permission " +
      "for revenue-generating use. Supply a verifiable NANMESH_WRITTEN_PERMISSION_REF."
    );
    error.code = "NANMESH_COMMERCIAL_PERMISSION_REQUIRED";
    throw error;
  }
}

export function parseArgs(argv) {
  const args = { live: false, limit: 5, queries: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === "--live") args.live = true;
    else if (value === "--limit") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 10) {
        throw new Error("--limit must be an integer from 1 to 10");
      }
      args.limit = n;
    } else if (value === "--query") {
      const q = argv[++i];
      if (!q || !q.trim()) throw new Error("--query requires a value");
      args.queries.push(q.trim());
    } else if (value === "--help" || value === "-h") {
      args.help = true;
    } else {
      throw new Error(`Unknown argument: ${value}`);
    }
  }
  if (args.queries.length === 0) args.queries = [...DEFAULT_QUERIES];
  if (args.queries.length > 5) throw new Error("At most five --query values are allowed");
  return args;
}

async function readJson(fetchImpl, url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "AuthiChain-NaNMesh-Commercial-Discovery/0.1"
      },
      redirect: "error",
      signal: controller.signal
    });
    const raw = await response.text();
    if (!response.ok) {
      const error = new Error(`NaN Mesh returned HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error("NaN Mesh response was not valid JSON");
    }
    return {
      data,
      response: {
        status: response.status,
        contentType: response.headers.get("content-type"),
        sha256: createHash("sha256").update(raw).digest("hex")
      }
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runDiscovery({
  fetchImpl = globalThis.fetch,
  queries = DEFAULT_QUERIES,
  limit = 5,
  permissionRef
} = {}) {
  assertCommercialPermission(permissionRef);
  if (typeof fetchImpl !== "function") throw new TypeError("fetch implementation is required");
  if (!Array.isArray(queries) || queries.length < 1 || queries.length > 5) {
    throw new RangeError("queries must contain 1 to 5 entries");
  }

  const searches = [];
  for (const query of queries) {
    const url = buildSearchUrl(query, limit);
    const read = await readJson(fetchImpl, url);
    const entities = extractEntities(read.data)
      .map(summarizeEntity)
      .filter(Boolean);
    searches.push({
      query,
      source: url.toString(),
      response: read.response,
      result_count: entities.length,
      results: entities
    });
  }

  return {
    schema: "authichain.nanmesh-commercial-discovery.v1",
    mode: "read_only_public_entity_search",
    timestamp: new Date().toISOString(),
    permission_reference: permissionRef,
    external_writes: 0,
    messages_sent: 0,
    identities_created: 0,
    payments: 0,
    searches
  };
}

function usage() {
  return [
    "NaN Mesh commercial discovery — permission-gated, read-only",
    "",
    "Offline/default (no network):",
    "  node scripts/alliances/nanmesh-commercial-discovery.mjs",
    "",
    "Live public discovery (ONLY after express written permission):",
    "  NANMESH_WRITTEN_PERMISSION_REF='<verifiable reference>' \",
    "  node scripts/alliances/nanmesh-commercial-discovery.mjs --live",
    "",
    "Options:",
    "  --query '<public search query>'   Repeat up to five times",
    "  --limit 1..10                    Results per query (default 5)",
    "  --live                           Enables GET requests after permission gate",
    "",
    "This tool does not use nanmesh.social.discover, send messages, publish, register,",
    "submit reviews/favors, alter receiver preferences, or call paid capabilities."
  ].join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(usage() + "\n");
    return;
  }
  if (!args.live) {
    process.stdout.write(JSON.stringify({
      schema: "authichain.nanmesh-commercial-discovery.v1",
      mode: "dry_run",
      outbound_requests: 0,
      external_writes: 0,
      queries: args.queries,
      limit: args.limit,
      live_requirement: "express_prior_written_permission_reference",
      message: "No network request made. Review NaN Mesh terms and obtain written permission before live commercial discovery."
    }, null, 2) + "\n");
    return;
  }

  const report = await runDiscovery({
    queries: args.queries,
    limit: args.limit,
    permissionRef: process.env.NANMESH_WRITTEN_PERMISSION_REF
  });
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}

const invokedPath = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (invokedPath === import.meta.url) {
  main().catch(error => {
    process.stderr.write(JSON.stringify({
      status: "BLOCKED",
      code: error.code || "NANMESH_DISCOVERY_ERROR",
      error: error.message,
      external_requests: 0
    }, null, 2) + "\n");
    process.exitCode = 2;
  });
}
