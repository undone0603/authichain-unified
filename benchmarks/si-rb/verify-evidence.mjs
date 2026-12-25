#!/usr/bin/env node
/** Verify the byte integrity of a captured SI-RB evidence directory. */
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { resolve, relative, isAbsolute, sep } from "node:path";
import { pathToFileURL } from "node:url";

const sha256 = data => createHash("sha256").update(data).digest("hex");
function reject(message) { throw new Error(message); }

export async function verifyEvidence(directory) {
  const root = await realpath(resolve(directory));
  const manifestPath = resolve(root, "manifest.json");
  const manifestBytes = await readFile(manifestPath);
  const expectedManifestHash = (await readFile(resolve(root, "manifest.sha256"), "utf8")).trim().split(/\s+/)[0];
  if (!/^[a-f0-9]{64}$/.test(expectedManifestHash) || sha256(manifestBytes) !== expectedManifestHash) {
    reject("MANIFEST_HASH_MISMATCH");
  }
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  if (manifest.schema !== "authichain-si-rb-evidence-manifest/v1" || !Array.isArray(manifest.artifacts)) {
    reject("MANIFEST_SCHEMA_INVALID");
  }
  const checked = [];
  for (const item of manifest.artifacts) {
    if (typeof item.path !== "string" || isAbsolute(item.path) || item.path.split(/[\\/]/).includes("..")) reject("UNSAFE_ARTIFACT_PATH");
    const path = resolve(root, item.path);
    const rel = relative(root, path);
    if (!rel || rel.startsWith(".." + sep) || rel === "..") reject("ARTIFACT_PATH_ESCAPE");
    const data = await readFile(path);
    const actual = sha256(data);
    if (data.length !== item.bytes || actual !== item.sha256) reject("ARTIFACT_HASH_MISMATCH: " + item.path);
    checked.push({ path: item.path, bytes: data.length, sha256: actual, outcome: "PASS" });
  }
  return {
    outcome: "INTEGRITY_VALID_REVIEW_REQUIRED",
    checkedArtifacts: checked.length,
    manifestSha256: sha256(manifestBytes),
    independentOriginVerified: false,
    independentOperatorVerified: false,
    protocolCorrectnessCertified: false,
    note: "Hashes establish byte integrity only. They do not authenticate the submitter, endpoint, operator independence, or truth of captured content.",
  };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const dir = process.argv[2];
  if (!dir) { console.error("Usage: node verify-evidence.mjs <evidence-directory>"); process.exitCode = 2; }
  else verifyEvidence(dir).then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => { console.error("SI_RB_EVIDENCE_REJECTED:", error.message); process.exitCode = 1; });
}
