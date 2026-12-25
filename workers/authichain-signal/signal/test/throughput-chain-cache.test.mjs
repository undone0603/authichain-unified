// Throughput fix #2: read-path chain cache (src/chain-cache.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendReceipt, genesisHash, readChain } from '../src/ledger.mjs';
import { ChainReadCache } from '../src/chain-cache.mjs';

function chainFile(n) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chain-cache-')), 'night-chain.jsonl');
  let prev = genesisHash();
  for (let i = 1; i <= n; i += 1) prev = appendReceipt(file, { seq: i, prevHash: prev, tag: i % 2 ? 'PAYMENT' : 'SCAN', reason: `row ${i}` });
  return { file, head: prev };
}

// Push the file's mtime well into the past so the racy window is over.
function age(file, seconds = 60) {
  const t = new Date(Date.now() - seconds * 1000);
  fs.utimesSync(file, t, t);
}

function appendVia(cache, file, body) {
  const before = cache.keyBeforeAppend();
  const hash = appendReceipt(file, body);
  cache.noteAppend(body, hash, before);
  return hash;
}

test('a verified chain is reused while the file is unchanged (no re-hash per read)', () => {
  const { file } = chainFile(50);
  age(file);
  const cache = new ChainReadCache(file);
  const first = cache.get();
  assert.equal(first.valid, true);
  assert.equal(first.count, 50);
  for (let i = 0; i < 20; i += 1) assert.equal(cache.get(), first);
  assert.equal(cache.stats.fullReads, 1);
  assert.equal(cache.stats.hits, 20);
  assert.deepEqual(first, readChain(file), 'same shape and content as readChain');
});

test('an append through noteAppend extends the cache exactly (head, count, rows) without a full re-read', () => {
  let { file, head } = chainFile(10);
  age(file);
  const cache = new ChainReadCache(file);
  cache.get();
  for (let i = 11; i <= 30; i += 1) head = appendVia(cache, file, { seq: i, prevHash: head, tag: 'PAYMENT', reason: `row ${i}` });
  const now = cache.get();
  assert.equal(cache.stats.fullReads, 1, 'appends never forced a re-verify');
  assert.equal(now.count, 30);
  assert.equal(now.head, head);
  assert.equal(now.rows.length, 30);
  const disk = readChain(file);
  assert.equal(disk.valid, true);
  assert.deepEqual(now.rows, disk.rows);
  assert.equal(now.head, disk.head);
});

test('derived values (memo) are dropped on every append, so stale summaries never linger', () => {
  let { file, head } = chainFile(4);
  age(file);
  const cache = new ChainReadCache(file);
  let computed = 0;
  const payments = () => cache.memo('payments', (c) => { computed += 1; return c.rows.filter((r) => r.tag === 'PAYMENT').length; });
  assert.equal(payments(), 2);
  assert.equal(payments(), 2);
  assert.equal(computed, 1, 'memo hit');
  head = appendVia(cache, file, { seq: 5, prevHash: head, tag: 'PAYMENT', reason: 'sale' });
  assert.equal(payments(), 3, 'fresh after append');
  assert.equal(computed, 2);
});

test('an append by someone else (not noteAppend) is picked up with a full re-verify', () => {
  const { file, head } = chainFile(5);
  age(file);
  const cache = new ChainReadCache(file);
  cache.get();
  appendReceipt(file, { seq: 6, prevHash: head, tag: 'SCAN', reason: 'outside' });
  const now = cache.get();
  assert.equal(now.count, 6);
  assert.equal(cache.stats.fullReads, 2);
});

test('a same-size tamper inside the racy window is caught by the byte fingerprint', () => {
  const { file } = chainFile(3);
  const cache = new ChainReadCache(file);
  assert.equal(cache.get().valid, true);
  const text = fs.readFileSync(file, 'utf8');
  const st = fs.statSync(file);
  fs.writeFileSync(file, text.replace('row 2', 'ROW 2'));
  fs.utimesSync(file, st.atime, st.mtime); // same size AND same mtime
  const after = cache.get();
  assert.equal(after.valid, false);
  assert.equal(after.rows.length, 0);
});

test('a tamper after the racy window changes mtime and is re-verified', () => {
  const { file } = chainFile(3);
  age(file);
  const cache = new ChainReadCache(file);
  assert.equal(cache.get().valid, true);
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, text.replace('row 3', 'ROW 3'));
  assert.equal(cache.get().valid, false);
});

test('truncation or replacement of the file is caught', () => {
  const { file } = chainFile(6);
  age(file);
  const cache = new ChainReadCache(file);
  cache.get();
  const kept = fs.readFileSync(file, 'utf8').split('\n').slice(0, 3).join('\n') + '\n';
  const other = `${file}.new`;
  fs.writeFileSync(other, kept);
  fs.renameSync(other, file);
  const now = cache.get();
  assert.equal(now.valid, true);
  assert.equal(now.count, 3);
});

test('noteAppend on a cache that did not match the file drops it instead of guessing', () => {
  const { file, head } = chainFile(3);
  age(file);
  const cache = new ChainReadCache(file);
  cache.get();
  const before = cache.keyBeforeAppend();
  // Wrong prevHash: the cached head is not what this row links to.
  const body = { seq: 4, prevHash: genesisHash(), tag: 'SCAN', reason: 'bad link' };
  const hash = appendReceipt(file, body);
  assert.equal(cache.noteAppend(body, hash, before), false);
  const now = cache.get();
  assert.equal(now.valid, false, 'the full re-verify sees the broken link');
  assert.notEqual(head, hash);
});

test('a missing chain file reads as an empty valid chain, like readChain', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chain-cache-')), 'none.jsonl');
  const cache = new ChainReadCache(file);
  assert.deepEqual(cache.get(), readChain(file));
});

test('bufferLines splits exactly like toString().split("\\n"), including multibyte text and no trailing newline', async () => {
  const { bufferLines } = await import('../src/ledger.mjs');
  for (const text of ['', '\n', 'a', 'a\n', 'a\nb', 'a\n\nb\n', 'héllo ✓ 💸\nzweite Zeile\n', '{"x":1}\n{"y":"\u00e9"}']) {
    assert.deepEqual(bufferLines(Buffer.from(text, 'utf8')), text.split('\n'), JSON.stringify(text));
  }
});

test('stepped memos (payment summary, payment rows) stay equal to a full recompute across appends, with no re-verify', async () => {
  const { stepLedgerPaymentSummary, stepPaymentRows } = await import('../src/read-path-steps.mjs');
  const { ledgerPaymentSummary } = await import('../src/x402.mjs');
  let { file, head } = chainFile(20);
  age(file);
  const cache = new ChainReadCache(file);
  const summary = () => cache.memo('sum', (c) => ledgerPaymentSummary(c.rows, { verified: true }), stepLedgerPaymentSummary);
  const pays = () => cache.memo('pays', (c) => c.rows.filter((r) => r?.tag === 'PAYMENT'), stepPaymentRows);
  summary(); pays();
  const payers = [null, `0x${'31'.repeat(20)}`, `0x${'32'.repeat(20)}`];
  for (let i = 21; i <= 60; i += 1) {
    const payer = payers[i % 3];
    head = appendVia(cache, file, { seq: i, prevHash: head, tag: i % 4 ? 'PAYMENT' : 'SCAN', reason: `r${i}`, meta: payer ? { payer, from: payer } : {} });
    const disk = readChain(file);
    assert.deepEqual(summary(), ledgerPaymentSummary(disk.rows, { verified: true }));
    assert.deepEqual(pays(), disk.rows.filter((r) => r?.tag === 'PAYMENT'));
  }
  assert.equal(cache.stats.fullReads, 1);
});

// ---- Research B3 / Auditor F1029-2 ----

test('B3: a read failure after a successful stat (EBUSY) throws and never returns or caches an empty valid chain', () => {
  const { file } = chainFile(5);
  age(file);
  const cache = new ChainReadCache(file);
  const realRead = fs.readFileSync;
  let fail = true;
  fs.readFileSync = (p, ...rest) => {
    if (fail && String(p) === file) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    return realRead(p, ...rest);
  };
  try {
    assert.throws(() => cache.get(), /EBUSY/);
    assert.throws(() => cache.verify(), /EBUSY/);
    assert.equal(cache.entry, null, 'nothing cached from the failure');
    fail = false;
    const ok = cache.get();
    assert.equal(ok.valid, true);
    assert.equal(ok.count, 5, 'recovers on the next read, with the real chain');
  } finally {
    fs.readFileSync = realRead;
  }
});

test('B3: a stat failure other than ENOENT (EACCES) throws instead of reading as an empty valid chain', () => {
  const { file } = chainFile(2);
  const cache = new ChainReadCache(file);
  const realStat = fs.statSync;
  fs.statSync = (p, ...rest) => {
    if (String(p) === file) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return realStat(p, ...rest);
  };
  try {
    assert.throws(() => cache.get(), /EACCES/);
    assert.throws(() => cache.verify(), /EACCES/);
    assert.equal(cache.keyBeforeAppend(), null, 'the append-side helper never throws');
  } finally {
    fs.statSync = realStat;
  }
});

test('F1029-2: verify() catches a same-size edit that keeps mtime after an in-process append, and the cache then stops serving the broken chain', () => {
  let { file, head } = chainFile(8);
  age(file);
  const cache = new ChainReadCache(file);
  cache.get();
  head = appendVia(cache, file, { seq: 9, prevHash: head, tag: 'PAYMENT', reason: 'sale' });
  assert.equal(cache.get().valid, true);
  // Same-size edit of an EARLIER row, mtime restored to what it was after the append.
  const st = fs.statSync(file);
  const text = fs.readFileSync(file, 'utf8');
  const first = text.split('\n')[0];
  const flipped = first.replace(/"receiptHash":"(.)/, (m, c) => `"receiptHash":"${c === '0' ? '1' : '0'}`);
  assert.equal(flipped.length, first.length);
  fs.writeFileSync(file, text.replace(first, flipped));
  fs.utimesSync(file, st.atimeMs / 1000, st.mtimeMs / 1000);
  assert.equal(fs.statSync(file).size, st.size);
  const checked = cache.verify();
  assert.equal(checked.valid, false);
  assert.equal(readChain(file).valid, false);
  assert.equal(cache.get().valid, false, 'verify() invalidated the cache entry');
});
