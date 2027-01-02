#!/usr/bin/env bash
# Rebuild src/pq/temper_pq.wasm from this crate and refresh its pin file.
# Needs rustup with the wasm32-unknown-unknown target. Cargo.lock is
# committed and --locked is enforced, so Temper stays at exactly 0.7.0.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../src/pq"
cd "$here"
cargo test --release --locked
cargo build --release --locked --target wasm32-unknown-unknown
target_dir="${CARGO_TARGET_DIR:-$here/target}"
cp "$target_dir/wasm32-unknown-unknown/release/authichain_pq_temper.wasm" "$out/temper_pq.wasm"
node - "$out/temper_pq.wasm" "$(rustc --version)" > "$out/temper_pq.wasm.json" <<'JS'
const fs = require("node:fs");
const crypto = require("node:crypto");
const [file, rustc] = process.argv.slice(2);
const bytes = fs.readFileSync(file);
const doc = {
  file: "temper_pq.wasm",
  sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
  bytes: bytes.length,
  crate: "workers/authichain-com/pq-temper (authichain-pq-temper 0.1.0)",
  temper: "temper-rs =0.7.0 (Apache-2.0, Sing-Security), features alloc+signatures",
  target: "wasm32-unknown-unknown",
  profile: "release (opt-level z, lto, panic=abort, strip)",
  rustc,
  status: "experimental",
};
process.stdout.write(JSON.stringify(doc, null, 2) + "\n");
JS
cat "$out/temper_pq.wasm.json"
