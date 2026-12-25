// D3 chaos drill: the ledger survives the corruption modes seen in production
// (NUL-filled file, truncation, garbage) when a good .tmp exists, and reports
// "nothing readable" (value: null) when neither copy parses, which loadBook
// turns into a refusal to start. Runs on temp copies only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJsonWithFallback, writeFileAtomic } from '../src/atomic-file.mjs';

const good = { version: 1, entries: [{ id: 'a', usdc: '0.05' }] };
const modes = {
  'NUL-filled (Nov 14 incident)': Buffer.alloc(4096, 0),
  'truncated mid-object': Buffer.from(JSON.stringify(good).slice(0, 20)),
  'random garbage': Buffer.from('\u0001\u0002{{{not json'),
  'empty file': Buffer.alloc(0),
};
const ledger = () => join(mkdtempSync(join(tmpdir(), 'chaos-ledger-')), 'night-book.json');

for (const [label, bytes] of Object.entries(modes)) {
  test(`recovers from ${label} using the .tmp copy`, () => {
    const f = ledger();
    writeFileSync(f, bytes);
    writeFileSync(`${f}.tmp`, JSON.stringify(good));
    assert.deepEqual(readJsonWithFallback(f), { value: good, source: `${f}.tmp` });
  });

  test(`reports nothing readable on ${label} with no usable .tmp`, () => {
    const f = ledger();
    writeFileSync(f, bytes);
    writeFileSync(`${f}.tmp`, bytes);
    assert.deepEqual(readJsonWithFallback(f), { value: null, source: null });
  });
}

test('a crash after the temp write but before rename leaves the main file intact', () => {
  const f = ledger();
  writeFileAtomic(f, JSON.stringify(good));
  writeFileSync(`${f}.tmp`, Buffer.alloc(512, 0)); // half-written next save
  assert.deepEqual(readJsonWithFallback(f), { value: good, source: f });
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), good);
});
