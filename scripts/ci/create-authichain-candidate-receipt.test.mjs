import assert from "node:assert/strict";
import {mkdtemp, mkdir, writeFile, chmod, symlink, rm, utimes, readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {test} from "node:test";
import {createCandidateEvidence} from "./create-authichain-candidate-receipt.mjs";

const metadata = {
  runnerName: "authichain-candidate-ephemeral-test",
  runnerOs: "Linux",
  runnerArch: "ARM64",
  runnerMode: "ephemeral-unprivileged-systemd",
  runId: "12345",
  runAttempt: "1",
  nodeVersion: "v22.23.3",
  pnpmVersion: "10.28.2",
  wranglerVersion: "4.149.0",
};

async function sourceSha() {
  const {execFileSync} = await import("node:child_process");
  return execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim();
}

test("candidate receipt builder normalizes bundle metadata and reproduces identical bytes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "authichain-candidate-receipt-"));
  try {
    const a = path.join(root, "a"), b = path.join(root, "b");
    const ae = path.join(root, "ae"), be = path.join(root, "be");
    await mkdir(path.join(a, "nested"), {recursive: true});
    await mkdir(path.join(b, "nested"), {recursive: true});
    for (const dir of [a, b]) {
      await writeFile(path.join(dir, "index.js"), "export default 1;\n");
      await writeFile(path.join(dir, "nested", "worker.js"), "export const worker = true;\n");
    }
    await chmod(path.join(a, "index.js"), 0o755);
    await utimes(path.join(b, "index.js"), new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
    const meta = {...metadata, sourceSha: await sourceSha()};
    const first = await createCandidateEvidence({bundleDir: a, evidenceDir: ae, sourceRoot: process.cwd(), metadata: meta});
    const second = await createCandidateEvidence({bundleDir: b, evidenceDir: be, sourceRoot: process.cwd(), metadata: meta});
    assert.equal(first.manifestSha, second.manifestSha);
    assert.equal(first.tarSha, second.tarSha);
    const receipt = JSON.parse(await readFile(path.join(ae, "candidate.json"), "utf8"));
    assert.equal(receipt.safety.production_deployment_performed, false);
    assert.equal(receipt.safety.promotion_authorized, false);
    assert.equal(receipt.bundle.tar_sha256, first.tarSha);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test("candidate receipt builder rejects symlinks and non-regular bundle entries", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "authichain-candidate-symlink-"));
  try {
    const bundle = path.join(root, "bundle"), evidence = path.join(root, "evidence");
    await mkdir(bundle);
    await writeFile(path.join(root, "outside.txt"), "outside");
    await symlink(path.join(root, "outside.txt"), path.join(bundle, "linked.txt"));
    const meta = {...metadata, sourceSha: await sourceSha()};
    await assert.rejects(
      createCandidateEvidence({bundleDir: bundle, evidenceDir: evidence, sourceRoot: process.cwd(), metadata: meta}),
      /symlink/,
    );
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test("candidate receipt builder refuses a source SHA that differs from checked-out HEAD", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "authichain-candidate-sha-"));
  try {
    const bundle = path.join(root, "bundle"), evidence = path.join(root, "evidence");
    await mkdir(bundle);
    await writeFile(path.join(bundle, "index.js"), "export default 1;\n");
    await assert.rejects(
      createCandidateEvidence({
        bundleDir: bundle, evidenceDir: evidence, sourceRoot: process.cwd(),
        metadata: {...metadata, sourceSha: "0".repeat(40)},
      }),
      /source SHA does not match/,
    );
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
