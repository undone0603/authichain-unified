import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const result = spawnSync("pnpm", ["exec", "vitest", "list", "--filesOnly"], {
  encoding: "utf8",
});

if (result.error) throw result.error;
if (result.status !== 0) {
  process.stderr.write(result.stderr);
  process.exit(result.status ?? 1);
}

const nodeTestImport = /(?:from\s+|require\(\s*)[`"']node:test[`"']/;
const separatelyRun = new Set([
  "src/lib/catalog-session-grant.concurrency.pg.test.ts",
]);
for (const file of result.stdout.split(/\r?\n/).filter(Boolean)) {
  if (
    !separatelyRun.has(file) &&
    !nodeTestImport.test(readFileSync(file, "utf8"))
  ) {
    process.stdout.write(`${file}\n`);
  }
}
