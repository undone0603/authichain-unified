// Throughput fix #1: append-only paid ledger (src/paid-ledger.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PaidLedger, backupV1Book, exportV1Book, paidLedgerPath } from '../src/paid-ledger.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'paid-ledger-'));
const hex = (c, n = 32) => `0x${c.repeat(n)}`;
const quiet = () => {};
const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);

// The pre-ledger markProofUsed, kept here as the reference semantics.
function oldMarkProofUsed(sets, proof, tx) {
  if (proof) sets.paidProofs.add(proof);
  if (tx) { sets.paidTxs.add(tx); sets.paidProofs.add(tx); }
}
const newMark = (ledger, proof, tx) => ledger.record({ txs: tx ? [tx] : [], proofs: [proof, tx].filter(Boolean) });

test('paidLedgerPath sits next to the book and honours PAID_LEDGER_FILE', () => {
  assert.equal(paidLedgerPath('/x/night-book.json', {}), '/x/night-book.paid.jsonl');
  assert.equal(paidLedgerPath('/x/book', {}), '/x/book.paid.jsonl');
  assert.equal(paidLedgerPath('/x/night-book.json', { PAID_LEDGER_FILE: '/y/p.jsonl' }), '/y/p.jsonl');
});

test('record keeps exactly the old markProofUsed Set semantics, and a restart rebuilds the same Sets', () => {
  const file = path.join(tmp(), 'night-book.paid.jsonl');
  const ledger = new PaidLedger(file, { log: quiet });
  ledger.load();
  const ref = { paidTxs: new Set(), paidProofs: new Set() };
  const calls = [
    ['fp-a', hex('a')],
    ['fp-b', hex('b')],
    ['fp-c', ''], // pass-window booking: proof only, no tx
    ['fp-a', hex('a')], // exact repeat
    [hex('d'), hex('d')], // X-Payment-Tx path: proof is the tx
  ];
  for (const [proof, tx] of calls) {
    oldMarkProofUsed(ref, proof, tx);
    newMark(ledger, proof, tx);
  }
  assert.deepEqual([...ledger.paidTxs].sort(), [...ref.paidTxs].sort());
  assert.deepEqual([...ledger.paidProofs].sort(), [...ref.paidProofs].sort());
  ledger.close();
  const again = new PaidLedger(file, { log: quiet });
  again.load();
  assert.deepEqual([...again.paidTxs].sort(), [...ref.paidTxs].sort());
  assert.deepEqual([...again.paidProofs].sort(), [...ref.paidProofs].sort());
  assert.equal(again.stats.skipped, 0);
});

test('one line per booking, and values already present are never written again (dedupe)', () => {
  const file = path.join(tmp(), 'p.jsonl');
  const ledger = new PaidLedger(file, { log: quiet });
  assert.equal(newMark(ledger, 'fp-1', hex('1')), true);
  assert.equal(newMark(ledger, 'fp-1', hex('1')), false, 'a repeat appends nothing');
  assert.equal(newMark(ledger, 'fp-2', hex('1')), true, 'only the new proof is written');
  const rows = lines(file).map((l) => JSON.parse(l));
  assert.deepEqual(rows, [
    { t: [hex('1')], p: ['fp-1', hex('1')] },
    { t: [], p: ['fp-2'] },
  ]);
  ledger.close();
});

test('the book rewrite no longer grows with sales: the ledger line is O(1) per sale', () => {
  const file = path.join(tmp(), 'p.jsonl');
  const ledger = new PaidLedger(file, { log: quiet, fsync: false });
  let before = 0;
  const sizes = [];
  for (let i = 0; i < 2000; i += 1) {
    newMark(ledger, `fp-${String(i).padStart(63, '0')}`, `0x${i.toString(16).padStart(64, '0')}`);
    const now = fs.statSync(file).size;
    sizes.push(now - before);
    before = now;
  }
  assert.equal(Math.max(...sizes), Math.min(...sizes), 'every sale appends the same number of bytes');
  ledger.close();
});

test('a torn last line (crash mid-append) is cut, kept for forensics, and the next append starts clean', () => {
  const dir = tmp();
  const file = path.join(dir, 'p.jsonl');
  const ledger = new PaidLedger(file, { log: quiet });
  newMark(ledger, 'fp-ok', hex('e'));
  ledger.close();
  fs.appendFileSync(file, '{"t":["0xdead');
  const logs = [];
  const reopened = new PaidLedger(file, { log: (m) => logs.push(m) });
  const stats = reopened.load();
  assert.equal(stats.partialTail, true);
  assert.ok(reopened.paidTxs.has(hex('e')));
  assert.equal(reopened.paidTxs.size, 1, 'the torn booking is not half-applied');
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('p.jsonl.partial-')));
  assert.ok(fs.readFileSync(file, 'utf8').endsWith('\n'));
  newMark(reopened, 'fp-next', hex('f'));
  reopened.close();
  const third = new PaidLedger(file, { log: quiet });
  third.load();
  assert.equal(third.stats.skipped, 0);
  assert.equal(third.stats.partialTail, false);
  assert.ok(third.paidTxs.has(hex('f')));
  assert.match(logs.join(' '), /torn last line/);
});

test('a complete last line that only lost its newline is kept, and a newline goes before the next line', () => {
  const file = path.join(tmp(), 'p.jsonl');
  fs.writeFileSync(file, JSON.stringify({ t: [hex('1')], p: ['fp-1', hex('1')] }));
  const ledger = new PaidLedger(file, { log: quiet });
  ledger.load();
  assert.ok(ledger.paidTxs.has(hex('1')));
  newMark(ledger, 'fp-2', hex('2'));
  ledger.close();
  assert.equal(lines(file).length, 2);
  const again = new PaidLedger(file, { log: quiet });
  again.load();
  assert.equal(again.stats.skipped, 0);
  assert.equal(again.paidTxs.size, 2);
});

test('a corrupt middle line is skipped and counted, the rest still load', () => {
  const file = path.join(tmp(), 'p.jsonl');
  fs.writeFileSync(file, `${JSON.stringify({ t: [hex('1')], p: [hex('1')] })}\nNOT JSON\n${JSON.stringify({ t: [hex('2')], p: [hex('2')] })}\n`);
  const logs = [];
  const ledger = new PaidLedger(file, { log: (m) => logs.push(m) });
  ledger.load();
  assert.equal(ledger.stats.skipped, 1);
  assert.equal(ledger.paidTxs.size, 2);
  assert.match(logs.join(' '), /skipped 1/);
});

test('an append that fails keeps the values in memory (no replay in-process) and is retried on the next flush', () => {
  const dir = tmp();
  const file = path.join(dir, 'missing-dir', 'p.jsonl');
  const logs = [];
  const ledger = new PaidLedger(file, { log: (m) => logs.push(m) });
  newMark(ledger, 'fp-1', hex('1'));
  assert.ok(ledger.paidTxs.has(hex('1')), 'memory updated even though the write failed');
  assert.match(logs.join(' '), /append failed/);
  fs.mkdirSync(path.join(dir, 'missing-dir'));
  assert.equal(ledger.flush(), true);
  ledger.close();
  const again = new PaidLedger(file, { log: quiet });
  again.load();
  assert.ok(again.paidTxs.has(hex('1')));
});

test('migration: a version-1 book\'s arrays are absorbed once, idempotently, and the v1 backup is never overwritten', () => {
  const dir = tmp();
  const bookFile = path.join(dir, 'night-book.json');
  const v1 = { version: 1, paidTxs: [hex('1'), hex('2')], paidProofs: [hex('1'), 'fp-1', hex('2'), 'fp-2'], passes: {} };
  fs.writeFileSync(bookFile, JSON.stringify(v1));
  const ledger = new PaidLedger(paidLedgerPath(bookFile, {}), { log: quiet });
  ledger.load();
  const added = ledger.absorbSnapshot(v1);
  assert.deepEqual(added, { txs: 2, proofs: 4, flushed: true });
  const backup = backupV1Book(bookFile);
  assert.equal(backup, `${bookFile}.v1-pre-ledger.bak`);
  assert.deepEqual(JSON.parse(fs.readFileSync(backup, 'utf8')), v1);
  fs.writeFileSync(bookFile, JSON.stringify({ version: 2 }));
  assert.equal(backupV1Book(bookFile), null, 'an existing backup is kept as is');
  assert.deepEqual(JSON.parse(fs.readFileSync(backup, 'utf8')), v1);
  ledger.close();
  const again = new PaidLedger(paidLedgerPath(bookFile, {}), { log: quiet });
  again.load();
  assert.deepEqual(again.absorbSnapshot(v1), { txs: 0, proofs: 0, flushed: true }, 'second boot appends nothing');
  assert.equal(lines(again.file).length, 1);
  assert.deepEqual([...again.paidTxs].sort(), [...v1.paidTxs].sort());
  assert.deepEqual([...again.paidProofs].sort(), [...v1.paidProofs].sort());
});

test('rollback export rebuilds a version-1 book with every tx and proof', () => {
  const file = path.join(tmp(), 'p.jsonl');
  const ledger = new PaidLedger(file, { log: quiet });
  newMark(ledger, 'fp-new', hex('9'));
  const v2 = { version: 2, paidLedger: { file: 'p.jsonl', txs: 1, proofs: 2 }, passes: { a: 1 } };
  const out = exportV1Book(v2, ledger);
  assert.equal(out.version, 1);
  assert.equal('paidLedger' in out, false);
  assert.deepEqual(out.passes, { a: 1 });
  assert.deepEqual(out.paidTxs, [hex('9')]);
  assert.deepEqual(out.paidProofs.sort(), ['fp-new', hex('9')].sort());
  ledger.close();
});

test('scripts/book-v1-export.mjs writes a v1 book beside the live one and refuses to overwrite it', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = tmp();
  const bookFile = path.join(dir, 'night-book.json');
  fs.writeFileSync(bookFile, JSON.stringify({ version: 2, passes: { p: 1 }, paidLedger: { file: 'night-book.paid.jsonl', txs: 1, proofs: 2 } }));
  fs.writeFileSync(path.join(dir, 'night-book.paid.jsonl'), `${JSON.stringify({ t: [hex('7')], p: ['fp-7', hex('7')] })}\n`);
  const script = new URL('../scripts/book-v1-export.mjs', import.meta.url).pathname;
  const ok = spawnSync(process.execPath, [script, bookFile], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  const out = JSON.parse(fs.readFileSync(`${bookFile}.v1-export.json`, 'utf8'));
  assert.equal(out.version, 1);
  assert.deepEqual(out.paidTxs, [hex('7')]);
  assert.deepEqual(out.paidProofs.sort(), ['fp-7', hex('7')].sort());
  assert.deepEqual(out.passes, { p: 1 });
  const refused = spawnSync(process.execPath, [script, bookFile, '--out', bookFile], { encoding: 'utf8' });
  assert.equal(refused.status, 2);
  assert.equal(JSON.parse(fs.readFileSync(bookFile, 'utf8')).version, 2, 'live book untouched');
});

// ---- Research B2: the torn-tail cut is computed on bytes, never on decoded text ----

test('B2: invalid UTF-8 earlier in the file does not shift the torn-tail cut; the next booking reloads cleanly', () => {
  const dir = tmp();
  const file = path.join(dir, 'p.jsonl');
  const good1 = Buffer.from(`${JSON.stringify({ t: [hex('1')], p: [hex('1')] })}\n`);
  // Invalid UTF-8 inside a corrupt middle line: each bad byte decodes to a 3-byte-long
  // U+FFFD but counts 1 in text length, so any offset computed on decoded text is wrong.
  const bad = Buffer.concat([Buffer.from('{"t":["0xbad'), Buffer.from([0xff, 0xfe, 0xc3, 0x28, 0xff]), Buffer.from('\n')]);
  const good2 = Buffer.from(`${JSON.stringify({ t: [hex('2')], p: [hex('2')] })}\n`);
  const torn = Buffer.from('{"t":["0xtorn');
  fs.writeFileSync(file, Buffer.concat([good1, bad, good2, torn]));
  const cutAt = good1.length + bad.length + good2.length;
  const ledger = new PaidLedger(file, { log: quiet });
  const stats = ledger.load();
  assert.equal(stats.partialTail, true);
  assert.equal(stats.recoveredTailBytes, torn.length);
  assert.equal(fs.statSync(file).size, cutAt, 'cut at the exact byte boundary');
  assert.deepEqual(fs.readFileSync(file).subarray(cutAt - good2.length, cutAt), good2);
  assert.equal(stats.skipped, 1, 'the bad middle line is counted, not silently dropped');
  assert.ok(ledger.paidTxs.has(hex('1')) && ledger.paidTxs.has(hex('2')));
  const partial = fs.readdirSync(dir).find((f) => f.startsWith('p.jsonl.partial-'));
  assert.deepEqual(fs.readFileSync(path.join(dir, partial)), torn);
  // The next booking starts on its own line and survives a reboot.
  newMark(ledger, 'fp-after', hex('3'));
  ledger.close();
  const again = new PaidLedger(file, { log: quiet });
  const s2 = again.load();
  assert.equal(s2.partialTail, false);
  assert.equal(s2.skipped, 1, 'only the pre-existing bad line');
  assert.ok(again.paidTxs.has(hex('3')), 'the booking after the cut is not glued onto torn bytes');
  assert.ok(again.paidTxs.has(hex('2')));
});

test('B2: a multibyte character before a torn tail also cuts at the byte boundary', () => {
  const file = path.join(tmp(), 'p.jsonl');
  const row = Buffer.from(`${JSON.stringify({ t: [hex('1')], p: ['fp-é-✓-💸'] })}\n`);
  fs.writeFileSync(file, Buffer.concat([row, Buffer.from('{"t":["0x')]));
  const ledger = new PaidLedger(file, { log: quiet });
  ledger.load();
  assert.equal(fs.statSync(file).size, row.length);
  newMark(ledger, 'fp-n', hex('4'));
  ledger.close();
  const again = new PaidLedger(file, { log: quiet });
  again.load();
  assert.equal(again.stats.skipped, 0);
  assert.ok(again.paidProofs.has('fp-é-✓-💸') && again.paidTxs.has(hex('4')));
});

test('durableCounts only counts what is on disk (an unflushed booking is not recorded as durable)', () => {
  const dir = tmp();
  const file = path.join(dir, 'missing-dir', 'p.jsonl');
  const ledger = new PaidLedger(file, { log: quiet });
  ledger.load();
  assert.deepEqual(ledger.durableCounts(), { txs: 0, proofs: 0 });
  newMark(ledger, 'fp-1', hex('1'));
  assert.deepEqual(ledger.durableCounts(), { txs: 0, proofs: 0 }, 'append failed: still not durable');
  fs.mkdirSync(path.join(dir, 'missing-dir'));
  assert.equal(ledger.flush(), true);
  assert.deepEqual(ledger.durableCounts(), { txs: 1, proofs: 2 });
  ledger.close();
});
