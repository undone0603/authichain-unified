import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  commandPatterns,
  expandScriptRefs,
  globToRegExp,
  isNodeTestSource,
  stripYamlComments,
  uncoveredFiles,
  ciPatterns,
} from "./check-node-test-runners.mjs";

test("isNodeTestSource matches node:test imports and requires only", () => {
  assert.equal(isNodeTestSource('import { test } from "node:test";'), true);
  assert.equal(
    isNodeTestSource("const { test } = require('node:test');"),
    true
  );
  assert.equal(isNodeTestSource('import { test } from "vitest";'), false);
});

test("globToRegExp keeps * inside one directory and lets ** cross them", () => {
  const one = globToRegExp("scripts/ci/*.test.mjs");
  assert.equal(one.test("scripts/ci/a.test.mjs"), true);
  assert.equal(one.test("scripts/ci/sub/a.test.mjs"), false);

  const deep = globToRegExp("test/**");
  assert.equal(deep.test("test/a.test.ts"), true);
  assert.equal(deep.test("test/x/y.test.ts"), true);
  assert.equal(deep.test("tests/a.test.ts"), false);

  const anyDir = globToRegExp("**/a.test.ts");
  assert.equal(anyDir.test("a.test.ts"), true);
  assert.equal(anyDir.test("x/y/a.test.ts"), true);
});

test("globToRegExp treats dots literally", () => {
  assert.equal(globToRegExp("a.test.ts").test("aXtestXts"), false);
});

test("commandPatterns resolves chained package-relative paths, ../ included", () => {
  const patterns = commandPatterns(
    "node --experimental-strip-types src/gs1.test.ts && npx tsx --test src/a.test.ts ../_shared/b.test.ts",
    "workers/x"
  );
  assert.deepEqual(patterns, [
    "workers/x/src/gs1.test.ts",
    "workers/x/src/a.test.ts",
    "workers/_shared/b.test.ts",
  ]);
});

test("commandPatterns ignores globs that do not name test files", () => {
  // A deploy workflow's `paths:` filter must not count as a runner.
  assert.deepEqual(
    commandPatterns("paths:\n  - workers/**\n  - api/**", ""),
    []
  );
});

test("commandPatterns does not read a folded run: >- as a bare --test", () => {
  // lint.yml's node:test step puts `node --test` and its files on separate
  // lines. Read as a bare --test, it would cover the whole repository.
  const patterns = commandPatterns(
    "node --experimental-strip-types --test\nscripts/ci/*.test.mjs",
    ""
  );
  assert.deepEqual(patterns, ["scripts/ci/*.test.mjs"]);
});

test("commandPatterns: cd moves the base for the rest of its line only", () => {
  assert.deepEqual(
    commandPatterns("cd workers/x/sub && node --test test/*.test.mjs", ""),
    ["workers/x/sub/test/*.test.mjs"]
  );
  // A cd alone on a line does not carry to the next one.
  assert.deepEqual(
    commandPatterns("cd workers/x\nnode --test test/a.test.mjs", ""),
    ["test/a.test.mjs"]
  );
  // Absolute and variable targets are ignored.
  assert.deepEqual(
    commandPatterns('cd "$ws" && node --test test/a.test.mjs', ""),
    ["test/a.test.mjs"]
  );
});

test("commandPatterns: a bare --test in a package script covers the package", () => {
  assert.deepEqual(
    commandPatterns("node --test", "workers/x", { bareTest: true }),
    ["workers/x/**"]
  );
  assert.deepEqual(commandPatterns("node --test", "workers/x"), []);
});

test("commandPatterns: hardhat test covers its tests dir unless given files", () => {
  const options = { hardhatTestsDir: "./test" };
  assert.deepEqual(commandPatterns("hardhat test", "", options), ["test/**"]);
  assert.deepEqual(
    commandPatterns("hardhat test test/a.test.ts", "", options),
    ["test/a.test.ts"]
  );
});

test("expandScriptRefs inlines delegated scripts and stops on cycles", () => {
  const scripts = {
    test: "pnpm run test:unit",
    "test:unit": "node --test src/a.test.mjs && npm run test",
  };
  const expanded = expandScriptRefs(scripts.test, scripts);
  assert.match(expanded, /src\/a\.test\.mjs/);
});

test("stripYamlComments drops comment lines that mention commands", () => {
  const text =
    "      # suites, which node --test cannot run.\n      run: echo ok";
  assert.equal(stripYamlComments(text), "      run: echo ok");
});

test("uncoveredFiles returns the files no pattern matches, in order", () => {
  const files = ["a/x.test.ts", "b/y.test.ts", "c/z.test.mjs"];
  assert.deepEqual(uncoveredFiles(files, ["a/*.test.ts", "c/**"]), [
    "b/y.test.ts",
  ]);
});


test("CircleCI registration counts real node:test runners but not detached scripts", () => {
  const root = mkdtempSync(join(tmpdir(), "agentz-node-runner-"));
  try {
    const circle = join(root, ".circleci");
    mkdirSync(circle);
    writeFileSync(join(root, "package.json"), JSON.stringify({scripts:{}}));
    writeFileSync(join(circle, "quality-check.sh"),
      "node --test agentz/cloudflare-mcp/memory-recovery.test.mjs\n");
    const config = join(circle, "config.yml");
    writeFileSync(config,
      "commands:\n  bounded-check:\n    steps:\n      - run: .circleci/quality-check.sh << parameters.task >>\n" +
      "jobs:\n  test-workers:\n    steps:\n      - bounded-check:\n          task: test-workers\n");
    const name = "agentz/cloudflare-mcp/memory-recovery.test.mjs";
    assert.deepEqual(uncoveredFiles([name],ciPatterns(root)),[]);
    writeFileSync(config,
      "commands:\n  bounded-check:\n    steps:\n      - run: .circleci/quality-check.sh << parameters.task >>\n" +
      "jobs:\n  test-workers:\n    steps:\n      - bounded-check:\n          task: extras\n");
    assert.deepEqual(uncoveredFiles([name],ciPatterns(root)),[name]);
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
});
