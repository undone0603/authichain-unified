#!/usr/bin/env node
// EXPERIMENTAL: generate a post-quantum receipt co-signing key with Temper
// (temper-rs 0.7.0, Apache-2.0, Sing-Security) via src/pq/temper_pq.wasm.
//
// Writes NOTHING into the repository. The 97-byte secret is printed to
// stdout as hex (or written with --secret-out to a path OUTSIDE this git
// checkout, mode 0600) so it can be piped straight into a Worker secret:
//
//   node scripts/pq-receipts-keygen.mjs | npx wrangler secret put RECEIPT_PQ_SIGNING_KEY
//
// Public keys and key ids go to stderr as JSON, for review only; the Worker
// serves the same public document at /.well-known/pq-keys.json. Do not run
// this, or bind the secret, until AuthiChain decides to enable the
// experiment. Nothing in CI calls this script.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.join(here, "..", "src", "pq", "temper_pq.wasm");
const SECRET_LEN = 97;
const MLDSA_PK_LEN = 1952;

function repoRoot() {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: here,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/** Pure. True when `target` resolves inside `root`. */
export function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function hex(bytes) {
  return Buffer.from(bytes).toString("hex");
}

function blake3(x, bytes) {
  const p = x.pq_alloc(Math.max(bytes.length, 1));
  new Uint8Array(x.memory.buffer, p, bytes.length).set(bytes);
  const rc = x.pq_blake3(p, bytes.length);
  const out = new Uint8Array(x.memory.buffer, x.pq_result_ptr(), rc).slice();
  x.pq_result_clear();
  x.pq_free(p, Math.max(bytes.length, 1));
  return out;
}

async function main(argv) {
  let secretOut = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--secret-out") secretOut = argv[++i];
    else if (argv[i] === "--help" || argv[i] === "-h") {
      process.stderr.write(
        "usage: pq-receipts-keygen.mjs [--secret-out <path outside the repo>]\n"
      );
      return 0;
    } else {
      process.stderr.write(`unknown argument: ${argv[i]}\n`);
      return 2;
    }
  }
  const root = repoRoot();
  if (secretOut && root && isInside(root, secretOut)) {
    process.stderr.write(
      "refusing: --secret-out is inside the git checkout; secrets never go in the repo\n"
    );
    return 2;
  }

  const mod = new WebAssembly.Module(readFileSync(wasmPath));
  const { exports: x } = await WebAssembly.instantiate(mod, {});
  const ent = new Uint8Array(64);
  crypto.getRandomValues(ent);
  const ep = x.pq_alloc(64);
  new Uint8Array(x.memory.buffer, ep, 64).set(ent);
  ent.fill(0);
  const rc = x.pq_keygen(ep, 64);
  x.pq_free(ep, 64);
  if (rc < 0) {
    process.stderr.write(`keygen failed: ${rc}\n`);
    return 1;
  }
  const all = new Uint8Array(x.memory.buffer, x.pq_result_ptr(), rc).slice();
  x.pq_result_clear();
  const secret = all.slice(0, SECRET_LEN);
  const mldsaPk = all.slice(SECRET_LEN, SECRET_LEN + MLDSA_PK_LEN);
  const slhdsaPk = all.slice(SECRET_LEN + MLDSA_PK_LEN);
  all.fill(0);

  const both = new Uint8Array(mldsaPk.length + slhdsaPk.length);
  both.set(mldsaPk);
  both.set(slhdsaPk, mldsaPk.length);
  const summary = {
    status: "experimental",
    key_set_id: hex(blake3(x, both)),
    keys: [
      {
        alg: "ML-DSA-65",
        kid: hex(blake3(x, mldsaPk)),
        pk_bytes: mldsaPk.length,
      },
      {
        alg: "SLH-DSA-SHA2-128f",
        kid: hex(blake3(x, slhdsaPk)),
        pk_bytes: slhdsaPk.length,
      },
    ],
    secret_env: "RECEIPT_PQ_SIGNING_KEY",
    secret_written_to: secretOut ? path.resolve(secretOut) : "stdout",
  };

  const secretHex = hex(secret);
  secret.fill(0);
  if (secretOut) {
    writeFileSync(secretOut, secretHex + "\n", { mode: 0o600, flag: "wx" });
  } else {
    process.stdout.write(secretHex);
  }
  process.stderr.write(JSON.stringify(summary, null, 2) + "\n");
  return 0;
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  main(process.argv.slice(2)).then(code => process.exit(code));
}
