#!/usr/bin/env node
// Rollback helper for throughput fix #1. Writes a version-1 night-book.json
// (the shape 8a9a5ac7 and earlier read) with paidTxs and paidProofs merged
// back in from the append-only paid ledger, so rolling the code back never
// drops replay protection for sales booked after the upgrade.
//
// Usage (with Signal stopped):
//   node scripts/book-v1-export.mjs [path/to/night-book.json] [--out file]
// Default output: <book>.v1-export.json (never overwrites the live book).
// Then: move the export over night-book.json and start the old code.
import fs from 'node:fs';
import path from 'node:path';
import { readJsonWithFallback, writeFileAtomic } from '../src/atomic-file.mjs';
import { PaidLedger, exportV1Book, paidLedgerPath } from '../src/paid-ledger.mjs';

const args = process.argv.slice(2);
let out = null;
const positional = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--out') { out = args[i + 1]; i += 1; } else positional.push(args[i]);
}
const bookFile = path.resolve(positional[0] || process.env.BOOK_FILE || 'night-book.json');
const target = path.resolve(out || `${bookFile}.v1-export.json`);
if (target === bookFile) {
  console.error('refusing to overwrite the live book; pass a different --out');
  process.exit(2);
}
const { value: snapshot } = readJsonWithFallback(bookFile);
if (!snapshot) {
  console.error(`book unreadable: ${bookFile}`);
  process.exit(1);
}
const ledger = new PaidLedger(paidLedgerPath(bookFile), { fsync: false });
ledger.load();
const v1 = exportV1Book(snapshot, ledger);
writeFileAtomic(target, JSON.stringify(v1, null, 2));
console.log(JSON.stringify({ out: target, paidTxs: v1.paidTxs.length, paidProofs: v1.paidProofs.length, ledgerSkipped: ledger.stats.skipped }));
