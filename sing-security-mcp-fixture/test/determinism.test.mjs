// Determinism and visible-uncertainty tests. Run: node --test test/determinism.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalize, sha256Hex } from '../lib/canonical.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'mcp-fixture-'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));

function capture(name, variant = 'baseline') {
  const out = join(tmp, `${name}.json`);
  execFileSync(process.execPath, [join(ROOT, 'capture.mjs'), '--out', out, '--variant', variant], { cwd: ROOT, stdio: 'pipe' });
  const bytes = readFileSync(out);
  return { bytes, sha: sha256Hex(bytes), manifest: JSON.parse(bytes.toString('utf8')) };
}
const status = (m, id) => m.checks.find((c) => c.id === id).status;

test('canonicalization is independent of key order', () => {
  assert.equal(canonicalize({ b: 1, a: [true, null, 'x'] }), canonicalize({ a: [true, null, 'x'], b: 1 }));
  assert.equal(canonicalize({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

test('two captures produce byte-identical manifests with the same SHA-256', () => {
  const one = capture('run1');
  const two = capture('run2');
  assert.equal(one.sha, two.sha);
  assert.ok(one.bytes.equals(two.bytes));
});

test('capture matches the published manifest and its expected SHA-256', () => {
  const run = capture('run3');
  const published = readFileSync(join(ROOT, 'evidence/manifest.json'));
  const expected = readFileSync(join(ROOT, 'evidence/manifest.sha256'), 'utf8').trim().split(/\s+/)[0];
  assert.equal(sha256Hex(published), expected);
  assert.equal(run.sha, expected);
});

test('baseline: unresolved evidence stays visible and overall is HOLD, not PASS', () => {
  const { manifest } = capture('run4');
  assert.equal(manifest.overall, 'HOLD');
  assert.equal(status(manifest, 'REPRO-1'), 'HOLD');
  assert.equal(status(manifest, 'ID-1'), 'HOLD');
  assert.equal(status(manifest, 'AUTH-2'), 'INCONCLUSIVE');
  assert.equal(manifest.protocolVersion.negotiated, '2025-11-25');
  assert.equal(manifest.authorizationBoundary.observedDenials.length, 1);
});

test('drift variant: one changed tool description changes that tool and the toolset fingerprint only', () => {
  const base = capture('base5').manifest;
  const drift = capture('drift5', 'drift').manifest;
  assert.notEqual(base.tools.toolsetSha256, drift.tools.toolsetSha256);
  const byName = (m) => Object.fromEntries(m.tools.fingerprints.map((f) => [f.name, f]));
  const b = byName(base), d = byName(drift);
  assert.notEqual(b.echo_text.toolSha256, d.echo_text.toolSha256);
  assert.equal(b.echo_text.inputSchemaSha256, d.echo_text.inputSchemaSha256);
  for (const n of ['add_integers', 'lookup_fixture_record', 'write_fixture_record']) assert.equal(b[n].toolSha256, d[n].toolSha256);
});

test('omit-version variant: a missing protocolVersion is INCONCLUSIVE, never inferred', () => {
  const { manifest } = capture('omit6', 'omit-version');
  assert.equal(manifest.protocolVersion.negotiated, null);
  assert.equal(status(manifest, 'VER-1'), 'INCONCLUSIVE');
  assert.notEqual(manifest.overall, 'PASS');
});

test('unsupported-version variant: an unsupported negotiated version is FAIL', () => {
  const { manifest } = capture('unsup7', 'unsupported-version');
  assert.equal(status(manifest, 'VER-1'), 'FAIL');
  assert.equal(manifest.overall, 'FAIL');
});

test('offline preflight passes on the package', () => {
  const out = execFileSync(process.execPath, [join(ROOT, 'preflight.mjs')], { cwd: ROOT, stdio: 'pipe' }).toString();
  assert.equal(JSON.parse(out).state, 'PREFLIGHT_OK');
});
