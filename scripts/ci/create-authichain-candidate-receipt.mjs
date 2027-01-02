#!/usr/bin/env node
import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, readFile, lstat, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import path from "node:path";

const sha256 = value => createHash("sha256").update(value).digest("hex");
const within = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
};
async function hashFile(file) {
  return sha256(await readFile(file));
}
function git(sourceRoot, ref) {
  return execFileSync("git", ["rev-parse", ref], {cwd: sourceRoot, encoding: "utf8"}).trim();
}
async function normalizeAndList(root, relative = "") {
  const result = [];
  const entries = await readdir(path.join(root, relative), {withFileTypes: true});
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const entry of entries) {
    const rel = relative ? path.posix.join(relative, entry.name) : entry.name;
    const absolute = path.join(root, rel);
    const info = await lstat(absolute);
    if (info.isSymbolicLink()) throw new Error("candidate bundle contains a symlink: " + rel);
    if (info.isDirectory()) {
      await chmod(absolute, 0o755);
      result.push(...await normalizeAndList(root, rel));
    } else if (info.isFile()) {
      await chmod(absolute, 0o644);
      const data = await readFile(absolute);
      result.push({path: rel, size: data.length, mode: "0644", sha256: sha256(data)});
    } else {
      throw new Error("candidate bundle contains a non-regular entry: " + rel);
    }
  }
  return result;
}
async function createCandidateEvidence({bundleDir, evidenceDir, sourceRoot = process.cwd(), metadata}) {
  const bundle = path.resolve(bundleDir);
  const evidence = path.resolve(evidenceDir);
  const root = path.resolve(sourceRoot);
  if (within(bundle, evidence) || within(evidence, bundle)) {
    throw new Error("bundle and evidence directories must be separate");
  }
  if (!metadata || typeof metadata !== "object") throw new Error("candidate metadata is required");
  const required = ["sourceSha", "runnerName", "runnerOs", "runnerArch", "runnerMode",
    "runId", "runAttempt", "nodeVersion", "pnpmVersion", "wranglerVersion"];
  for (const key of required) {
    if (typeof metadata[key] !== "string" || metadata[key].length === 0) {
      throw new Error("missing candidate metadata: " + key);
    }
  }
  const actualSourceSha = git(root, "HEAD");
  if (metadata.sourceSha !== actualSourceSha) throw new Error("source SHA does not match checked-out HEAD");
  await chmod(bundle, 0o755);
  await mkdir(evidence, {recursive: true});
  if ((await readdir(evidence)).length !== 0) throw new Error("evidence directory must be empty");
  const files = await normalizeAndList(bundle);
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (files.length === 0) throw new Error("candidate bundle is empty");
  const manifest = {schema: "authichain.worker-bundle-files.v1", files};
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
  const manifestPath = path.join(evidence, "bundle-files.json");
  await writeFile(manifestPath, manifestBytes, {flag: "wx", mode: 0o600});
  const tarPath = path.join(evidence, "worker-bundle.tar");
  execFileSync("tar", [
    "--sort=name", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner",
    "--format=gnu", "-C", bundle, "-cf", tarPath, ".",
  ], {stdio: "pipe", env: {...process.env, LC_ALL: "C", TZ: "UTC"}});
  const manifestSha = sha256(manifestBytes);
  const tarSha = await hashFile(tarPath);
  const sourceFiles = [
    ["root_package_json", "package.json"],
    ["npmrc", ".npmrc"],
    ["pnpm_lock", "pnpm-lock.yaml"],
    ["worker_package_json", "workers/authichain-com/package.json"],
    ["wrangler_config", "workers/authichain-com/wrangler.toml"],
    ["generated_microsite_packs", "workers/authichain-com/src/microsite-packs.ts"],
  ];
  const inputHashes = {};
  for (const [key, rel] of sourceFiles) inputHashes[key + "_sha256"] = await hashFile(path.join(root, rel));
  const receipt = {
    schema: "authichain.worker-candidate.v1",
    source: {
      commit_sha: actualSourceSha,
      workflow_blob_sha: git(root, "HEAD:.github/workflows/authichain-com-release-candidate.yml"),
      release_gate_blob_sha: git(root, "HEAD:scripts/ci/autonomous-release-gate.mjs"),
      receipt_builder_blob_sha: git(root, "HEAD:scripts/ci/create-authichain-candidate-receipt.mjs"),
    },
    source_inputs: inputHashes,
    toolchain: {
      node: metadata.nodeVersion,
      pnpm: metadata.pnpmVersion,
      wrangler: metadata.wranglerVersion,
    },
    runner: {
      name: metadata.runnerName,
      os: metadata.runnerOs,
      arch: metadata.runnerArch,
      mode: metadata.runnerMode,
    },
    workflow_run: {id: metadata.runId, attempt: metadata.runAttempt},
    target: {environment: "production-cloudflare", worker: "authichain-com"},
    safety: {
      dry_run: true,
      cloudflare_credentials_present: false,
      production_deployment_performed: false,
      promotion_authorized: false,
    },
    bundle: {
      file_count: files.length,
      manifest_sha256: manifestSha,
      tar_sha256: tarSha,
    },
  };
  const receiptBytes = Buffer.from(JSON.stringify(receipt, null, 2) + "\n");
  const receiptPath = path.join(evidence, "candidate.json");
  await writeFile(receiptPath, receiptBytes, {flag: "wx", mode: 0o600});
  const sums = [
    [manifestSha, "bundle-files.json"],
    [tarSha, "worker-bundle.tar"],
    [sha256(receiptBytes), "candidate.json"],
  ].map(([digest, name]) => digest + "  " + name).join("\n") + "\n";
  await writeFile(path.join(evidence, "SHA256SUMS"), sums, {flag: "wx", mode: 0o600});
  return {manifestSha, tarSha, fileCount: files.length, receipt};
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [bundleDir, evidenceDir, sourceRoot] = process.argv.slice(2);
  if (!bundleDir || !evidenceDir || !sourceRoot) {
    console.error("usage: create-authichain-candidate-receipt.mjs <bundle-dir> <evidence-dir> <source-root>");
    process.exitCode = 2;
  } else {
    const metadata = {
      sourceSha: process.env.SOURCE_SHA,
      runnerName: process.env.RUNNER_NAME,
      runnerOs: process.env.RUNNER_OS,
      runnerArch: process.env.RUNNER_ARCH,
      runnerMode: process.env.RUNNER_MODE,
      runId: process.env.RUN_ID,
      runAttempt: process.env.RUN_ATTEMPT,
      nodeVersion: process.env.NODE_VERSION,
      pnpmVersion: process.env.PNPM_VERSION,
      wranglerVersion: process.env.WRANGLER_VERSION,
    };
    createCandidateEvidence({bundleDir, evidenceDir, sourceRoot, metadata})
      .then(result => console.log(JSON.stringify({
        file_count: result.fileCount,
        manifest_sha256: result.manifestSha,
        tar_sha256: result.tarSha,
      })))
      .catch(error => {console.error(error.stack || error);process.exitCode=1;});
  }
}

export {createCandidateEvidence};
