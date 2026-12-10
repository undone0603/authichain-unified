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
function run(dir, args = []) { return spawnSync(process.execPath, [verifier, dir, ...args], { encoding: "utf8" }); }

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

test("rejects a replayed receipt for a different expected run", async () => {
  const dir = await fixture(); try { assert.notEqual(run(dir, ["--expected-run-id", "99999"]).status, 0); } finally { await rm(dir, { recursive: true, force: true }); }
});
test("rejects a receipt bound to a different expected commit", async () => {
  const dir = await fixture(); try { assert.notEqual(run(dir, ["--expected-commit", "b".repeat(40)]).status, 0); } finally { await rm(dir, { recursive: true, force: true }); }
});
test("rejects expired evidence", async () => {
  const dir = await fixture(); try {
    const manifestPath = path.join(dir, "manifest.json");
    const manifest = JSON.parse(await (await import("node:fs/promises")).readFile(manifestPath, "utf8"));
    manifest.expires_at = "2000-01-01T00:00:00.000Z";
    await writeFile(manifestPath, JSON.stringify(manifest));
    assert.notEqual(run(dir).status, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
