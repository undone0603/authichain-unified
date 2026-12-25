#!/usr/bin/env node
// Move Signal's state between the PC (agentz-dex-terminal working dir) and the
// Worker's Durable Object. Runs with plain Node 20+ on Windows or Linux.
//
//   set SIGNAL_ADMIN_TOKEN=...            (PowerShell: $env:SIGNAL_ADMIN_TOKEN = '...')
//   node scripts/signal-state.mjs status
//   node scripts/signal-state.mjs push --dir C:\path\to\agentz-dex-terminal [--claims-dir C:\Users\rac\.grok\long-running-background-tasks]
//   node scripts/signal-state.mjs pull --dir C:\path\to\agentz-dex-terminal   (rollback)
//
// push uploads night-book.json, night-book.paid.jsonl, night-chain.jsonl and
// night.log in 512 KB parts (each part is one small request, well inside the
// Workers Free CPU budget), then commits, which boots the server on that
// state. Stop the PC server first so nothing is booked after the copy.
//
// pull downloads the same files into --dir. An existing file is kept beside it
// as <name>.pre-pull-<timestamp>.bak; nothing is deleted.
import fs from 'node:fs';
import path from 'node:path';

const FILES = ['night-book.json', 'night-book.paid.jsonl', 'night-chain.jsonl', 'night.log'];
// Read by server.mjs from this fixed PC folder; they shape live answers
// (402index and agent-discovery-board verification files, agentToolsVerify on
// the discovery 402, treasury figures on /api/x402/ops).
const CLAIM_FILES = ['agent-tools-claim.json', 'sarnai-claim.json', '402index-claim.json', 'agentz-flywheel.json'];
const DEFAULT_CLAIMS_DIR = 'C:\\Users\\rac\\.grok\\long-running-background-tasks';
const REQUIRED = ['night-book.json', 'night-chain.jsonl'];
const PART_BYTES = 512 * 1024;

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const cmd = process.argv[2];
const base = String(arg('url', 'https://signal.authichain.com')).replace(/\/$/, '');
const token = process.env.SIGNAL_ADMIN_TOKEN || '';
if (!['status', 'push', 'pull'].includes(cmd)) {
  console.error('usage: node scripts/signal-state.mjs <status|push|pull> [--dir <agentz-dex-terminal dir>] [--url https://signal.authichain.com] [--no-commit]');
  process.exit(2);
}
if (!token) {
  console.error('SIGNAL_ADMIN_TOKEN is not set in this shell.');
  process.exit(2);
}
const auth = { authorization: `Bearer ${token}` };

async function admin(method, p, body) {
  const res = await fetch(`${base}/__signal-admin${p}`, { method, headers: auth, body });
  const text = method === 'GET' && p.startsWith('/file/') ? null : await res.text();
  if (!res.ok && text !== null) throw new Error(`${method} ${p}: HTTP ${res.status} ${text.slice(0, 300)}`);
  return { res, text };
}

async function status() {
  const { text } = await admin('GET', '/status');
  return JSON.parse(text);
}

function countLines(buf) {
  let n = 0;
  for (const b of buf) if (b === 10) n += 1;
  return n;
}

async function push(dir) {
  const st = await status();
  if (st.ready) throw new Error('the Worker already has committed state; POST /__signal-admin/reopen and redeploy first if you really mean to replace it');
  for (const name of REQUIRED) {
    if (!fs.existsSync(path.join(dir, name))) throw new Error(`${name} not found in ${dir}`);
  }
  const claimsDir = arg('claims-dir', DEFAULT_CLAIMS_DIR);
  const sources = [
    ...FILES.map((name) => [name, path.join(dir, name)]),
    ...CLAIM_FILES.map((name) => [name, path.join(claimsDir, name)]),
  ];
  for (const [name, file] of sources) {
    if (!fs.existsSync(file)) { console.log(`skip ${name} (not found at ${file})`); continue; }
    const buf = fs.readFileSync(file);
    let part = 0;
    for (let off = 0; off === 0 || off < buf.length; off += PART_BYTES) {
      const chunk = buf.subarray(off, off + PART_BYTES);
      const { text } = await admin('PUT', `/file/${encodeURIComponent(name)}?part=${part}`, chunk);
      const out = JSON.parse(text);
      part += 1;
      if (off + PART_BYTES >= buf.length) {
        if (out.size !== buf.length) throw new Error(`${name}: stored ${out.size} bytes, expected ${buf.length}`);
        console.log(`uploaded ${name}: ${buf.length} bytes in ${part} part(s)`);
      }
      if (buf.length === 0) break;
    }
  }
  if (process.argv.includes('--no-commit')) {
    console.log('uploaded; not committed (--no-commit)');
    return;
  }
  const { text } = await admin('POST', '/commit');
  console.log('commit:', text);
  const chainLines = countLines(fs.readFileSync(path.join(dir, 'night-chain.jsonl')));
  const verify = await (await fetch(`${base}/api/verify`)).json();
  console.log(`PC chain: ${chainLines} receipts. Worker /api/verify: valid=${verify.valid} count=${verify.count} (count is PC + 1 for the Worker's BOOT receipt).`);
  if (!verify.valid || verify.count < chainLines) process.exitCode = 1;
}

async function pull(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  // State files only. The claim files are snapshots of the PC's own copies,
  // which stay on the PC untouched.
  for (const name of FILES) {
    const res = await fetch(`${base}/__signal-admin/file/${encodeURIComponent(name)}`, { headers: auth });
    if (res.status === 404) { console.log(`skip ${name} (not stored on the Worker)`); continue; }
    if (!res.ok) throw new Error(`GET ${name}: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const file = path.join(dir, name);
    if (fs.existsSync(file)) fs.renameSync(file, `${file}.pre-pull-${stamp}.bak`);
    fs.writeFileSync(file, buf);
    console.log(`wrote ${file} (${buf.length} bytes)`);
  }
}

const dir = arg('dir');
try {
  if (cmd === 'status') console.log(JSON.stringify(await status(), null, 2));
  else if (!dir) throw new Error('--dir is required');
  else if (cmd === 'push') await push(path.resolve(dir));
  else await pull(path.resolve(dir));
} catch (error) {
  console.error(String(error?.message || error));
  process.exit(1);
}
