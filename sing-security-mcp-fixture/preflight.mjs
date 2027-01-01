#!/usr/bin/env node
// Offline preflight for the synthetic MCP evidence package.
//
// Makes no network calls and starts no processes. It checks structure and
// scope only:
//   - required files are present
//   - fixture and capture code import no network modules
//   - package files contain no secret-shaped strings or contact details
//   - evidence/manifest.json (if present) is well-formed, uses only the allowed
//     status words, does not report PASS while any check is HOLD,
//     INCONCLUSIVE, or FAIL, lists limitations, matches the current source
//     digests, and matches evidence/manifest.sha256
//
// PREFLIGHT_OK means only that these structural checks passed. It does not
// certify the fixture, the method, or any security property.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Hex, canonicalize } from './lib/canonical.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const REQUIRED = [
  'README.md', 'METHOD.md', 'LIMITATIONS.md', 'CLAIMS-MAP.md', 'REPRODUCE.md',
  'package.json', '.nvmrc', '.gitattributes',
  'fixture/server.mjs', 'capture.mjs', 'preflight.mjs', 'lib/canonical.mjs',
  'test/determinism.test.mjs', 'evidence/manifest.json', 'evidence/manifest.sha256',
];
const CODE = ['fixture/server.mjs', 'capture.mjs', 'lib/canonical.mjs'];
const NET_MODULES = ['http', 'https', 'http2', 'net', 'tls', 'dgram', 'dns'];
const NET_IMPORT_RE = new RegExp(`(?:\\bfrom\\s+|\\bimport\\s+|\\bimport\\s*\\(\\s*|\\brequire\\s*\\(\\s*)['"](?:node:)?(?:${NET_MODULES.join('|')})(?:/[^'"]*)?['"]`);
const NETWORK_PATTERNS = [
  NET_IMPORT_RE,
  /\bfetch\s*\(/, /\bWebSocket\b/, /\bXMLHttpRequest\b/, /\beval\s*\(/, /new\s+Function\s*\(/,
];
const SERVER_ONLY_FORBIDDEN = [/['"](node:)?child_process['"]/, /['"](node:)?fs['"]/, /\bMath\.random\b/, /\bDate\.now\b/, /new\s+Date\s*\(/];
const SECRET_PATTERNS = [
  ['aws_access_key', /AKIA[0-9A-Z]{16}/],
  ['github_token', /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|github_pat_[A-Za-z0-9_]{20,}/],
  ['openai_style_key', /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ['slack_token', /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/],
  ['private_key_block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['bearer_token', /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/],
  ['email_address', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ['phone_number', /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/],
];
const STATUSES = new Set(['PASS', 'FAIL', 'HOLD', 'INCONCLUSIVE', 'NOT_APPLICABLE']);

const results = [];
const check = (id, ok, detail) => results.push({ id, status: ok ? 'OK' : 'FAILED', detail });

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(relative(ROOT, p).split('\\').join('/'));
  }
  return out.sort();
}

// 1. required files
const missing = REQUIRED.filter((f) => !existsSync(join(ROOT, f)));
check('FILES', missing.length === 0, missing.length ? `missing: ${missing.join(', ')}` : `${REQUIRED.length} required files present`);

// 2. no network modules in fixture/capture code
const netHits = [];
for (const f of CODE) {
  if (!existsSync(join(ROOT, f))) continue;
  const src = readFileSync(join(ROOT, f), 'utf8');
  for (const re of NETWORK_PATTERNS) if (re.test(src)) netHits.push(`${f}: ${re}`);
}
check('NO-NETWORK-STATIC', netHits.length === 0, netHits.length ? netHits.join('; ') : 'no network, eval, or dynamic-code patterns in fixture, capture, or lib');

// 3. server has no fs, child processes, clock, or randomness
const serverSrc = existsSync(join(ROOT, 'fixture/server.mjs')) ? readFileSync(join(ROOT, 'fixture/server.mjs'), 'utf8') : '';
const serverHits = SERVER_ONLY_FORBIDDEN.filter((re) => re.test(serverSrc)).map(String);
check('SERVER-PURE', serverHits.length === 0, serverHits.length ? serverHits.join('; ') : 'server reads no files, spawns nothing, reads no clock, uses no randomness');

// 4. secret / personal-data scan over every package file
const files = walk(ROOT);
const secretHits = [];
for (const f of files) {
  const text = readFileSync(join(ROOT, f), 'utf8');
  for (const [name, re] of SECRET_PATTERNS) {
    if (f === 'preflight.mjs') continue; // the pattern list itself
    if (re.test(text)) secretHits.push(`${f}: ${name}`);
  }
}
check('NO-SECRETS-OR-CONTACT-DATA', secretHits.length === 0, secretHits.length ? secretHits.join('; ') : `${files.length} files scanned`);

// 5. manifest structure
const mPath = join(ROOT, 'evidence/manifest.json');
if (existsSync(mPath)) {
  const bytes = readFileSync(mPath);
  let m = null;
  try { m = JSON.parse(bytes.toString('utf8')); } catch (e) { check('MANIFEST-JSON', false, e.message); }
  if (m) {
    check('MANIFEST-CANONICAL', canonicalize(m) === bytes.toString('utf8'), 'file bytes equal canonical serialization (no trailing newline)');
    const keys = ['schema', 'method', 'fixture', 'environment', 'sourceDigests', 'initialize', 'protocolVersion', 'tools', 'authorizationBoundary', 'invocations', 'transcript', 'server', 'checks', 'overall', 'limitations'];
    const absent = keys.filter((k) => !(k in m));
    check('MANIFEST-KEYS', absent.length === 0, absent.length ? `missing: ${absent.join(', ')}` : 'all top-level keys present');
    const bad = (m.checks || []).filter((c) => !STATUSES.has(c.status));
    check('STATUS-VOCAB', bad.length === 0 && Array.isArray(m.checks) && m.checks.length > 0, bad.length ? `bad statuses: ${bad.map((c) => c.id).join(',')}` : 'all check statuses in PASS/FAIL/HOLD/INCONCLUSIVE/NOT_APPLICABLE');
    const statusSet = new Set((m.checks || []).map((c) => c.status));
    const expectedOverall = statusSet.has('FAIL') ? 'FAIL' : statusSet.has('HOLD') ? 'HOLD' : statusSet.has('INCONCLUSIVE') ? 'INCONCLUSIVE' : 'PASS';
    const unresolved = (m.checks || []).filter((c) => ['HOLD', 'INCONCLUSIVE', 'FAIL'].includes(c.status));
    check('NO-SILENT-PASS', m.overall === expectedOverall, `overall ${m.overall} (expected ${expectedOverall}); unresolved checks: ${unresolved.map((c) => `${c.id}=${c.status}`).join(', ') || 'none'}`);
    check('LIMITATIONS-PRESENT', Array.isArray(m.limitations) && m.limitations.length > 0, `${(m.limitations || []).length} limitations listed`);
    const drift = (m.sourceDigests || []).filter((d) => !existsSync(join(ROOT, d.path)) || sha256Hex(readFileSync(join(ROOT, d.path))) !== d.sha256);
    check('SOURCE-DIGESTS', drift.length === 0 && (m.sourceDigests || []).length > 0, drift.length ? `differs: ${drift.map((d) => d.path).join(', ')}` : 'manifest source digests match the files on disk');
    const text = bytes.toString('utf8');
    const leaks = [/\/home\//, /\/Users\//, /[A-Za-z]:\\\\/, /\/workspace\//, /\/tmp\//].filter((re) => re.test(text)).map(String);
    check('NO-HOST-PATHS', leaks.length === 0, leaks.length ? leaks.join('; ') : 'no absolute host paths in manifest');
  }
  const shaFile = join(ROOT, 'evidence/manifest.sha256');
  if (existsSync(shaFile)) {
    const expected = readFileSync(shaFile, 'utf8').trim().split(/\s+/)[0];
    const actual = sha256Hex(bytes);
    check('MANIFEST-SHA256', expected === actual, `expected ${expected}, file ${actual}`);
  }
}

const ok = results.every((r) => r.status === 'OK');
console.log(JSON.stringify({
  state: ok ? 'PREFLIGHT_OK' : 'PREFLIGHT_FAILED',
  scope: 'offline structural and scope checks only; no certification of the fixture, the method, or any security property',
  results,
}, null, 2));
process.exitCode = ok ? 0 : 1;
