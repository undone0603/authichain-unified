import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const legacyScripts = [
  "scripts/push-secrets-to-cloudflare.sh",
  "ops/scripts/push-secrets-to-cloudflare.sh",
];

for (const relativePath of legacyScripts) {
  test(`${relativePath} is retired before any credential or Wrangler access`, () => {
    const fakeBin = mkdtempSync(path.join(os.tmpdir(), "authichain-secret-push-test-"));
    const marker = path.join(fakeBin, "wrangler-was-called");
    writeFileSync(
      path.join(fakeBin, "npx"),
      `#!/bin/sh\nprintf called > "${marker}"\nexit 0\n`,
      { mode: 0o755 }
    );
    try {
      const result = spawnSync("/bin/bash", [path.join(repoRoot, relativePath)], {
        cwd: repoRoot,
        encoding: "utf8",
        env: {
          PATH: `${fakeBin}:/usr/bin:/bin`,
          CLOUDFLARE_API_TOKEN: "must-not-be-used",
          DATABASE_URL: "must-not-be-read",
          WALLET_PRIVATE_KEY: "must-not-be-read",
        },
      });
      assert.equal(result.status, 78, result.stderr || result.stdout);
      assert.match(result.stderr, /retired and intentionally disabled/i);
      assert.equal(existsSync(marker), false, "legacy script invoked npx/Wrangler");
      assert.doesNotMatch(result.stdout + result.stderr, /must-not-be-used|must-not-be-read/);
    } finally {
      rmSync(fakeBin, { recursive: true, force: true });
    }
  });
}
