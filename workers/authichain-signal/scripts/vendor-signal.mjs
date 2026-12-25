#!/usr/bin/env node
// Copy the Signal server from a local checkout of undone0603/agentz-dex-terminal
// into signal/ and apply the small, asserted set of Worker patches.
//
//   node scripts/vendor-signal.mjs --from ../../../agentz-dex-terminal
//
// Every patch below must match exactly once, or the script stops. That way a
// change upstream can never be silently half-ported. The vendored copy keeps
// its logic byte-for-byte except for these lines (see PORTING.md):
//
//   1. `import fs from 'node:fs'`   -> src/runtime/fs.mjs (SQLite-backed in the
//      Durable Object, real node:fs when the file runs under plain Node).
//   2. `import http from 'node:http'` (server.mjs) -> src/runtime/http.mjs
//      (Request/Response adapter in the Durable Object, real node:http otherwise).
//   3. server.mjs `HERE` comes from runtimeSourceDir(), so terminal.html is read
//      from the bundled copy in the Worker.
//   4. pass-proof.mjs keccak256 uses a pure-JS Keccak-256. node:crypto has no
//      `keccak-256` digest on Workers (BoringSSL) nor on many Node builds.
//   5. x402.mjs imports node:crypto through src/runtime/crypto.mjs: identical
//      except sign() falls back to pure-JS ECDSA P-256 when the platform
//      cannot sign with an EC key (Workers), for ES256 CDP facilitator JWTs.
//
// signal/test, README.md and server.json are copied unchanged (minus the three
// scripts/-only tests), so `cd signal && node --test` runs the upstream suite
// against the patched src.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const fromIdx = args.indexOf('--from');
if (fromIdx < 0 || !args[fromIdx + 1]) {
  console.error('usage: node scripts/vendor-signal.mjs --from <agentz-dex-terminal checkout>');
  process.exit(2);
}
const FROM = path.resolve(args[fromIdx + 1]);
const OUT = path.join(WORKER, 'signal');

// src/ (patched as below), test/, README.md and server.json are copied, so
// the upstream test suite runs as-is from signal/ (cwd) against the patched
// src. scripts/ is PC tooling (tunnel, listing-keep, rail-pin, buyer scripts,
// PowerShell watchdog) and is NOT copied: this repo is public and the Worker
// does not use them. The three test files that only exercise scripts/ are
// skipped with it. src/daily-briefing.mjs (SMTP from the PC) is copied
// because a vendored test reads it; the Worker never imports it.
// scripts/book-v1-export.mjs (rollback helper, read by a paid-ledger test) is the one exception.
const COPY = ['src', 'test', 'scripts/book-v1-export.mjs', 'README.md', 'server.json', 'package.json', '.gitignore'];
const SKIP = new Set([
  'test/probe-heartbeat.test.mjs',
  'test/signal-boot-listing-keep.test.mjs',
  'test/railpin-alpha-mode.test.mjs',
]);
const UNPATCHED = new Set(['src/daily-briefing.mjs']);

function once(text, from, to, where) {
  const n = text.split(from).length - 1;
  if (n !== 1) throw new Error(`${where}: expected exactly one match for ${JSON.stringify(from).slice(0, 80)}, found ${n}`);
  return text.replace(from, to);
}

function patchSource(name, text) {
  let out = text;
  if (/^import fs from 'node:fs';$/m.test(out)) {
    out = once(out, "import fs from 'node:fs';", "import fs from '../../src/runtime/fs.mjs';", name);
  }
  if (name === 'server.mjs') {
    out = once(out, "import http from 'node:http';", "import http from '../../src/runtime/http.mjs';\nimport { runtimeSourceDir } from '../../src/runtime/source-dir.mjs';", name);
    out = once(out, 'const HERE = path.dirname(fileURLToPath(import.meta.url));', 'const HERE = runtimeSourceDir(import.meta.url);', name);
  }
  if (name === 'x402.mjs') {
    out = once(out, "import nodeCrypto from 'node:crypto';", "import nodeCrypto from '../../src/runtime/crypto.mjs';", name);
  }
  if (name === 'pass-proof.mjs') {
    out = once(out, "import { createHash, randomBytes } from 'node:crypto';", "import { randomBytes } from 'node:crypto';\nimport { keccak256 as keccak256Js } from '../../src/runtime/keccak.mjs';", name);
    out = once(out, "  return createHash('keccak-256').update(data).digest();", '  return keccak256Js(data);', name);
    if (/createHash\(/.test(out)) throw new Error('pass-proof.mjs: createHash still used after patch');
  }
  if (/from 'node:(fs|http)'/.test(out)) throw new Error(`${name}: unpatched node:fs/node:http import`);
  return out;
}

const sha = execFileSync('git', ['-C', FROM, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const branch = execFileSync('git', ['-C', FROM, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim();
fs.rmSync(OUT, { recursive: true, force: true });
function copy(rel) {
  if (SKIP.has(rel)) return;
  const from = path.join(FROM, rel);
  const to = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (fs.statSync(from).isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from).sort()) copy(path.join(rel, name).split(path.sep).join('/'));
    return;
  }
  const buf = fs.readFileSync(from);
  if (rel.startsWith('src/') && rel.endsWith('.mjs') && !UNPATCHED.has(rel)) fs.writeFileSync(to, patchSource(path.basename(rel), buf.toString('utf8')));
  else fs.writeFileSync(to, buf);
}
fs.mkdirSync(OUT, { recursive: true });
for (const rel of COPY) copy(rel);
fs.writeFileSync(path.join(OUT, 'VENDORED_FROM.json'), `${JSON.stringify({
  repository: 'undone0603/agentz-dex-terminal',
  branch,
  commit: sha,
  version: JSON.parse(fs.readFileSync(path.join(FROM, 'package.json'), 'utf8')).version,
  patched: ['src/*.mjs: node:fs import', 'src/server.mjs: node:http import + HERE', 'src/pass-proof.mjs: keccak256', 'src/x402.mjs: node:crypto import'],
  skipped: [...SKIP],
  copiedUnpatchedNotBundled: [...UNPATCHED],
}, null, 2)}\n`);
console.log(`vendored ${sha} (${branch}) into ${path.relative(WORKER, OUT)}`);
