import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditEstate } from "./audit-estate.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "authichain-estate-"));
  mkdirSync(join(root, "config"), { recursive: true });
  mkdirSync(join(root, "workers", "ledgered"), { recursive: true });
  mkdirSync(join(root, "workers", "transitional-a"), { recursive: true });
  mkdirSync(join(root, "legacy", "transitional-b"), { recursive: true });
  mkdirSync(join(root, "workers", "unknown"), { recursive: true });

  writeFileSync(
    join(root, "config", "cloudflare-estate.json"),
    JSON.stringify({
      workers: {
        ledgered: {
          status: "active",
          canonical_path: "workers/ledgered",
        },
        transitional: {
          status: "duplicate-transitional",
          canonical_path: "workers/transitional-a",
        },
      },
    })
  );
  writeFileSync(join(root, "workers", "ledgered", "wrangler.toml"), 'name = "ledgered"\n');
  writeFileSync(join(root, "workers", "transitional-a", "wrangler.toml"), 'name = "transitional"\n');
  writeFileSync(join(root, "legacy", "transitional-b", "wrangler.toml"), 'name = "transitional"\n');
  writeFileSync(join(root, "workers", "unknown", "wrangler.toml"), 'name = "unknown"\n');
  return root;
}

test("reports every unledgered identity and transitional duplicate", () => {
  const root = fixture();
  const errors = [];
  const logs = [];
  try {
    const result = auditEstate(root, {
      error: message => errors.push(message),
      log: message => logs.push(message),
    });

    assert.equal(result.failed, true);
    assert.deepEqual(result.unledgered.map(item => item.name), ["unknown"]);
    assert.deepEqual(result.transitionalDuplicates.map(item => item.name), ["transitional"]);
    assert.deepEqual(result.transitionalDuplicates[0].paths, [
      join("legacy", "transitional-b", "wrangler.toml"),
      join("workers", "transitional-a", "wrangler.toml"),
    ]);
    assert.ok(errors.some(message => message.includes("Unledgered Worker identity \"unknown\"")));
    assert.ok(errors.some(message => message.includes("Transitional duplicate Worker identity \"transitional\"")));
    assert.ok(logs.some(message => message === "Unledgered identities: 1."));
    assert.ok(logs.some(message => message === "Transitional duplicate identities: 1."));
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});
