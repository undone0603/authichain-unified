import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("held flag is exported only after the lock is acquired", () => {
  const sh = readFileSync("scripts/with-build-lock.sh", "utf8");
  const acquired = sh.indexOf('echo "[build-lock] acquired"');
  const exported = sh.indexOf("export AUTHICHAIN_BUILD_LOCK_HELD=1");
  const exec = sh.indexOf('exec "$@"');
  assert.ok(acquired !== -1 && exported > acquired && exec > exported);
});

test("a command inside the lock can run build-with-retry without waiting again", () => {
  const bash = spawnSync("bash", ["-c", ":"], { encoding: "utf8" });
  if (bash.error) return;
  const dir = mkdtempSync(join(tmpdir(), "build-lock-"));
  const stub = join(dir, "pnpm");
  writeFileSync(stub, "#!/bin/bash\nif [[ \"$1\" == exec && \"$2\" == next && \"$3\" == build ]]; then echo NEXT_BUILD; exit 0; fi\necho \"unexpected pnpm $*\" >&2\nexit 1\n");
  chmodSync(stub, 0o755);
  const nested = [
    "set -euo pipefail",
    `export PATH=${JSON.stringify(dir)}:$PATH`,
    "lock=$(mktemp)",
    "export AUTHICHAIN_BUILD_LOCK=\"$lock\"",
    "export AUTHICHAIN_BUILD_LOCK_WAIT=3",
    "out=$(bash scripts/with-build-lock.sh bash scripts/build-with-retry.sh)",
    "printf '%s\\n' \"$out\"",
    "printf '%s\\n' \"$out\" | grep -qx NEXT_BUILD",
    "waits=$(printf '%s\\n' \"$out\" | grep -c '\\[build-lock\\] waiting' || true)",
    "test \"$waits\" -eq 1",
  ].join("\n");
  const result = spawnSync("bash", ["-c", nested], { encoding: "utf8", timeout: 15000 });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /NEXT_BUILD/);
});
