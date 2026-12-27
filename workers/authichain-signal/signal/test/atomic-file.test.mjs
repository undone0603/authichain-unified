import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJsonWithFallback, writeFileAtomic } from '../src/atomic-file.mjs';
import { appendReceipt, genesisHash } from '../src/ledger.mjs';
import { executeHybridDigitalTwinLookup, readChainCached } from '../src/mcp-hybrid-tool.mjs';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-'));
}

test('writeFileAtomic replaces the file and leaves no .tmp behind', () => {
  const file = path.join(tmpDir(), 'book.json');
  writeFileAtomic(file, JSON.stringify({ v: 1 }));
  writeFileAtomic(file, JSON.stringify({ v: 2 }));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 2 });
  assert.equal(fs.existsSync(`${file}.tmp`), false);
});

test('a zero-filled book (the 2026-11-14 crash) is recovered from .tmp', () => {
  const file = path.join(tmpDir(), 'book.json');
  fs.writeFileSync(file, Buffer.alloc(4096));
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, equity: { currentBalance: 71.12 } }));
  const { value, source } = readJsonWithFallback(file);
  assert.equal(source, `${file}.tmp`);
  assert.equal(value.equity.currentBalance, 71.12);
});

test('a valid book is preferred over a stale .tmp, and two bad files return null', () => {
  const file = path.join(tmpDir(), 'book.json');
  fs.writeFileSync(file, JSON.stringify({ v: 'main' }));
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ v: 'tmp' }));
  assert.equal(readJsonWithFallback(file).value.v, 'main');
  fs.writeFileSync(file, Buffer.alloc(16));
  fs.writeFileSync(`${file}.tmp`, '{"truncated":');
  assert.deepEqual(readJsonWithFallback(file), { value: null, source: null });
});

test('the chain cache reuses a verification until the file changes, and still catches tampering', async () => {
  const file = path.join(tmpDir(), 'chain.jsonl');
  const epc = 'E28011606000020497A3B1C2';
  let prev = genesisHash();
  prev = appendReceipt(file, { seq: 1, prevHash: prev, tag: 'BOOT', reason: 'boot' });
  prev = appendReceipt(file, { seq: 2, prevHash: prev, tag: 'SCAN', reason: `scanned ${epc}` });

  const first = readChainCached(file);
  assert.equal(readChainCached(file), first, 'unchanged file returns the cached verification');

  appendReceipt(file, { seq: 3, prevHash: prev, tag: 'SCAN', reason: 'again' });
  const grown = readChainCached(file);
  assert.notEqual(grown, first);
  assert.equal(grown.count, 3);

  // Same-length edit to an earlier receipt: mtime changes, so it is re-verified.
  const lines = fs.readFileSync(file, 'utf8');
  await new Promise((r) => setTimeout(r, 20));
  fs.writeFileSync(file, lines.replace('scanned', 'SCANNED'));
  const tampered = await executeHybridDigitalTwinLookup({ identifier: epc, chainFile: file });
  assert.equal(tampered._raw.status, 'LEDGER_INVALID');
  assert.equal(tampered._raw.provenanceHistory.length, 0);
});
