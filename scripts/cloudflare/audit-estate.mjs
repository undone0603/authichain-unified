#!/usr/bin/env node
/**
 * Cloudflare estate integrity audit.
 * Read-only: inventories repo Wrangler declarations and checks the ledger.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function auditEstate(root, report = console) {
  const ledger = JSON.parse(readFileSync(resolve(root, "config/cloudflare-estate.json"), "utf8"));
  const ledgerStatuses = new Set([
    "active",
    "duplicate-transitional",
    "explicitly-external",
  ]);
  const excluded = new Set(["node_modules", ".git", ".next", "dist", "build"]);
  const candidates = [];

  function walk(dir) {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!excluded.has(entry.name)) walk(full);
      }
      else if (entry.name === "wrangler.toml") candidates.push(full);
    }
  }
  walk(root);

  const names = new Map();
  for (const file of candidates) {
    const text = readFileSync(file, "utf8");
    const match = text.match(/^name\s*=\s*"([^"]+)"/m);
    if (!match) continue;
    const name = match[1];
    const list = names.get(name) ?? [];
    list.push(relative(root, file));
    names.set(name, list);
  }

  let failed = false;
  const unledgered = [];
  const transitionalDuplicates = [];
  const duplicateActive = [];

  for (const [name, paths] of [...names.entries()].sort()) {
    const entry = ledger.workers[name];
    if (!entry) {
      unledgered.push({ name, paths });
      report.error("::error::Unledgered Worker identity \"" + name + "\": " + paths.join(", "));
      failed = true;
    }
    else if (!ledgerStatuses.has(entry.status)) {
      duplicateActive.push({ name, paths });
      report.error("::error::Invalid ledger status \"" + entry.status + "\" for Worker identity \"" + name + "\"");
      failed = true;
    }
    else if (paths.length > 1) {
      if (entry.status === "duplicate-transitional") {
        transitionalDuplicates.push({ name, paths });
        report.error("::warning::Transitional duplicate Worker identity \"" + name + "\": " + paths.join(", "));
      }
      else {
        duplicateActive.push({ name, paths });
        report.error("::error::Duplicate Worker identity \"" + name + "\": " + paths.join(", "));
        failed = true;
      }
    }
  }

  for (const [name, entry] of Object.entries(ledger.workers)) {
    if (!ledgerStatuses.has(entry.status)) {
      report.error("::error::Invalid ledger status \"" + entry.status + "\" for ledger entry \"" + name + "\"");
      failed = true;
    }
    // reconcile/transitional targets must gain their config; active ones keep it.
    const guarded = ["reconcile", "duplicate-transitional", "active"];
    if (guarded.includes(entry.status) && entry.canonical_path) {
      const path = resolve(root, entry.canonical_path, "wrangler.toml");
      if (!existsSync(path)) {
        report.error("::error::Reconciliation target missing Wrangler config: " + name + " -> " + entry.canonical_path);
        failed = true;
      }
    }
  }

  report.log("Cloudflare estate audit: " + names.size + " unique repo Worker identities across " + candidates.length + " Wrangler declarations.");
  report.log("Unledgered identities: " + unledgered.length + ".");
  for (const item of unledgered) {
    report.log("  - " + item.name + ": " + item.paths.join(", "));
  }
  report.log("Transitional duplicate identities: " + transitionalDuplicates.length + ".");
  for (const item of transitionalDuplicates) {
    report.log("  - " + item.name + ": " + item.paths.join(", "));
  }
  report.log("Other duplicate identities: " + duplicateActive.length + ".");
  for (const item of duplicateActive) {
    report.log("  - " + item.name + ": " + item.paths.join(", "));
  }
  report.log("Ledger entries: " + Object.keys(ledger.workers).length + "; external/transitional identities remain explicitly tracked.");

  return {
    failed,
    identities: names.size,
    declarations: candidates.length,
    unledgered,
    transitionalDuplicates,
    duplicateActive,
  };
}

const isDirectRun =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const result = auditEstate(process.cwd());
  process.exit(result.failed ? 1 : 0);
}
