import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

const verifier = path.resolve("scripts/verify-evidence-bundle.mjs");
const commit = "a".repeat(40);
const hash = (s) => createHash("sha256").update(s).digest("hex");
async function fixture({ content = "receipt", listedPath = "receipt.json", pathOverride, commitOverride = commit } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "authichain-evidence-"));
  await writeFile(path.join(dir, "receipt.json"), content);
  const entry = { path: pathOverride ?? listedPath, size: Buffer.byteLength(content), sha256: hash(content) };
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ schema: "authichain.evidence-manifest.v1", run_id: "12345", commit: commitOverride, files: [entry] }));
  return dir;
}
function run(dir) { return spawnSync(process.execPath, [verifier, dir], { encoding: "utf8" }); }

test("accepts a matching evidence manifest", async () => {
  const dir = await fixture(); try { assert.equal(run(dir).status, 0); } finally { await rm(dir, { recursive: true, force: true }); }
});
test("rejects altered evidence bytes", async () => {
  const dir = await fixture(); try { await writeFile(path.join(dir, "receipt.json"), "tampered"); assert.notEqual(run(dir).status, 0); } finally { await rm(dir, { recursive: true, force: true }); }
});
test("rejects an invalid commit identifier", async () => {
  const dir = await fixture({ commitOverride: "not-a-sha" }); try { assert.notEqual(run(dir).status, 0); } finally { await rm(dir, { recursive: true, force: true }); }
});
test("rejects path traversal", async () => {
  const dir = await fixture({ pathOverride: "../outside" }); try { assert.notEqual(run(dir).status, 0); } finally { await rm(dir, { recursive: true, force: true }); }
});
test("rejects unlisted files", async () => {
  const dir = await fixture(); try { await writeFile(path.join(dir, "extra.txt"), "extra"); assert.notEqual(run(dir).status, 0); } finally { await rm(dir, { recursive: true, force: true }); }
});
test("rejects missing files", async () => {
  const dir = await fixture(); try { await rm(path.join(dir, "receipt.json")); assert.notEqual(run(dir).status, 0); } finally { await rm(dir, { recursive: true, force: true }); }
});
