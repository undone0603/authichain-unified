#!/usr/bin/env node
import { createHash, verify as verifySignature } from "node:crypto";
import { readFile, readdir, lstat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const fail = (message) => { console.error(`FAIL: ${message}`); process.exitCode = 1; };
const root = path.resolve(process.argv[2] ?? ".");
const publicKeyPath = process.argv.find((v, i, a) => a[i - 1] === "--public-key");
const signaturePath = process.argv.find((v, i, a) => a[i - 1] === "--signature");
const expectedRunId = process.argv.find((v, i, a) => a[i - 1] === "--expected-run-id");
const expectedCommit = process.argv.find((v, i, a) => a[i - 1] === "--expected-commit");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
try {
  const manifestBytes = await readFile(path.join(root, "manifest.json"));
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  if (manifest.schema !== "authichain.evidence-manifest.v1") throw new Error("unsupported manifest schema");
  if (!manifest.run_id || !/^[a-f0-9]{40}$/.test(manifest.commit ?? "")) throw new Error("missing run identity or invalid commit SHA");
  if (expectedRunId && manifest.run_id !== expectedRunId) throw new Error("receipt run ID does not match the expected challenge (replay or wrong-run receipt)");
  if (expectedCommit && manifest.commit !== expectedCommit) throw new Error("receipt commit does not match the expected commit");
  if (manifest.expires_at && Date.parse(manifest.expires_at) <= Date.now()) throw new Error("evidence manifest has expired");
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) throw new Error("manifest has no files");
  const seen = new Set();
  for (const entry of manifest.files) {
    if (!entry.path || path.isAbsolute(entry.path) || entry.path.split(/[\\/]/).includes("..")) throw new Error("unsafe manifest path");
    if (seen.has(entry.path)) throw new Error(`duplicate manifest path: ${entry.path}`);
    seen.add(entry.path);
    const filePath = path.resolve(root, entry.path);
    if (!filePath.startsWith(root + path.sep)) throw new Error("path escapes evidence root");
    const stat = await lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`not a regular file: ${entry.path}`);
    const bytes = await readFile(filePath);
    if (bytes.length !== entry.size || digest(bytes) !== entry.sha256) throw new Error(`integrity mismatch: ${entry.path}`);
  }
  const actual = (await readdir(root)).filter((name) => name !== "manifest.json" && name !== "manifest.sig" && name !== "manifest.pub").sort();
  const listed = [...seen].sort();
  if (JSON.stringify(actual) !== JSON.stringify(listed)) throw new Error("unlisted or missing top-level evidence files");
  if (publicKeyPath || signaturePath) {
    if (!publicKeyPath || !signaturePath) throw new Error("both --public-key and --signature are required");
    const [key, signature] = await Promise.all([readFile(publicKeyPath), readFile(signaturePath)]);
    if (!verifySignature(null, manifestBytes, key, signature)) throw new Error("Ed25519 signature verification failed");
  }
  console.log(JSON.stringify({ status: "verified", schema: manifest.schema, run_id: manifest.run_id, commit: manifest.commit, files_verified: seen.size, signature_verified: Boolean(publicKeyPath) }, null, 2));
} catch (error) {
  fail(error.message);
}
