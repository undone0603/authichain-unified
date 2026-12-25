import fs from '../../src/runtime/fs.mjs';
import path from 'node:path';

// Throughput fix #1 (Research brief signal-throughput-ceiling-2026-12-04,
// approved by Zac Dec 4 2026). saveBook() used to stringify and fsync the
// whole book on every sale, including every paid tx and payment fingerprint
// ever seen, so each sale cost about 1 ms more per 1,000 sales already booked.
// The replay sets (paidTxs, paidProofs) now live in an append-only NDJSON
// file next to the book. One line per booking, written with one write() and
// flushed with fsync before the buyer gets an answer, so a booking is either
// fully on disk or not at all. Boot rebuilds the same two Sets from the file.
//
// Line shape: {"t":[<added to paidTxs>],"p":[<added to paidProofs>]}
// Values already in a Set are never written again (dedupe preserved).

export const PAID_LEDGER_VERSION = 1;

/** Path of the paid ledger for a given book file (env PAID_LEDGER_FILE wins). */
export function paidLedgerPath(bookFile, env = process.env) {
  const override = String(env?.PAID_LEDGER_FILE || '').trim();
  if (override) return override;
  const file = String(bookFile || 'night-book.json');
  return `${file.replace(/\.json$/i, '')}.paid.jsonl`;
}

function cleanList(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((v) => typeof v === 'string' && v.length > 0);
}

export class PaidLedger {
  constructor(file, { fsync = true, log = (msg) => console.error(msg) } = {}) {
    this.file = file;
    this.fsync = fsync;
    this.log = log;
    this.paidTxs = new Set();
    this.paidProofs = new Set();
    this.fd = null;
    this.pending = '';
    this.durable = { txs: 0, proofs: 0 };
    this.stats = { lines: 0, skipped: 0, partialTail: false, recoveredTailBytes: 0 };
  }

  /**
   * Rebuild the Sets from disk. A torn last line (crash mid-write) is cut off
   * and kept beside the ledger as `<file>.partial-<ms>` for forensics; that
   * booking never reached the buyer, because the append happens before the
   * response. A corrupt line in the middle is skipped and counted
   * (stats.skipped); the server refuses to start on that, see openPaidLedger.
   */
  load() {
    if (!fs.existsSync(this.file)) return this.stats;
    const buf = fs.readFileSync(this.file);
    // All offsets below are BYTE offsets on the raw Buffer. (A cut computed on
    // decoded text would shift after any invalid UTF-8 earlier in the file.)
    let end = buf.length;
    if (end > 0 && buf[end - 1] !== 0x0a) {
      const cut = buf.lastIndexOf(0x0a) + 1;
      const tailBuf = buf.subarray(cut);
      let tailRow = null;
      try { tailRow = JSON.parse(tailBuf.toString('utf8')); } catch { tailRow = null; }
      if (tailRow && this.#apply(tailRow)) {
        // Complete JSON that only lost its newline: keep it, add the newline.
        this.stats.lines += 1;
        this.pending = '\n';
        end = cut;
      } else {
        this.stats.partialTail = true;
        this.stats.recoveredTailBytes = tailBuf.length;
        try { fs.writeFileSync(`${this.file}.partial-${Date.now()}`, tailBuf); } catch { /* forensics only */ }
        fs.truncateSync(this.file, cut);
        end = cut;
        this.log(`paid-ledger: cut a torn last line (${this.stats.recoveredTailBytes} bytes) from ${path.basename(this.file)}`);
      }
    }
    let start = 0;
    while (start < end) {
      let nl = buf.indexOf(0x0a, start);
      if (nl === -1 || nl >= end) nl = end;
      const trimmed = buf.toString('utf8', start, nl).trim();
      start = nl + 1;
      if (!trimmed) continue;
      let row;
      try { row = JSON.parse(trimmed); } catch { row = null; }
      if (row && this.#apply(row)) this.stats.lines += 1;
      else this.stats.skipped += 1;
    }
    if (this.stats.skipped) this.log(`paid-ledger: skipped ${this.stats.skipped} unreadable line(s) in ${path.basename(this.file)}`);
    this.#markDurable();
    return this.stats;
  }

  /** Counts that are on disk (fsynced). The book records these, never unflushed memory. */
  durableCounts() {
    return { txs: this.durable.txs, proofs: this.durable.proofs };
  }

  #markDurable() {
    if (!this.pending) this.durable = { txs: this.paidTxs.size, proofs: this.paidProofs.size };
  }

  #apply(row) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
    const t = cleanList(row.t);
    const p = cleanList(row.p);
    if (!t.length && !p.length) return false;
    for (const v of t) this.paidTxs.add(v);
    for (const v of p) this.paidProofs.add(v);
    return true;
  }

  /**
   * Add values to the Sets and append one durable line with only the new ones.
   * Memory is updated first (as markProofUsed always did), so an I/O error
   * never reopens a replay inside this process; the unwritten line is kept and
   * retried ahead of the next append. Returns true when a line was queued.
   */
  record({ txs = [], proofs = [] } = {}) {
    const t = [...new Set(cleanList(txs))].filter((v) => !this.paidTxs.has(v));
    const p = [...new Set(cleanList(proofs))].filter((v) => !this.paidProofs.has(v));
    if (!t.length && !p.length) return false;
    for (const v of t) this.paidTxs.add(v);
    for (const v of p) this.paidProofs.add(v);
    this.pending += `${JSON.stringify({ t, p })}\n`;
    this.flush();
    return true;
  }

  /** Write any queued lines; returns true when nothing is left queued. */
  flush() {
    if (!this.pending) return true;
    try {
      if (this.fd === null) this.fd = fs.openSync(this.file, 'a');
      const chunk = Buffer.from(this.pending, 'utf8');
      let off = 0;
      while (off < chunk.length) off += fs.writeSync(this.fd, chunk, off, chunk.length - off);
      if (this.fsync) fs.fsyncSync(this.fd);
      this.pending = '';
      this.#markDurable();
      return true;
    } catch (error) {
      this.log(`paid-ledger: append failed (${String(error?.code || error?.message || error).slice(0, 60)}); will retry`);
      try { if (this.fd !== null) fs.closeSync(this.fd); } catch { /* reopen next time */ }
      this.fd = null;
      return false;
    }
  }

  /**
   * Migration from a version-1 night-book.json that still carries paidTxs and
   * paidProofs arrays: any value not yet in the ledger is appended (one line,
   * fsynced) before the book is ever rewritten without the arrays.
   */
  absorbSnapshot({ paidTxs = [], paidProofs = [] } = {}) {
    const before = { t: this.paidTxs.size, p: this.paidProofs.size };
    this.record({ txs: paidTxs, proofs: paidProofs });
    return { txs: this.paidTxs.size - before.t, proofs: this.paidProofs.size - before.p, flushed: !this.pending };
  }

  close() {
    this.flush();
    if (this.fd !== null) {
      try { fs.closeSync(this.fd); } catch { /* ignore */ }
      this.fd = null;
    }
  }
}

/**
 * One-time backup of the pre-ledger book, taken before the first version-2
 * write drops the arrays. Never overwrites an existing backup.
 */
export function backupV1Book(bookFile) {
  const backup = `${bookFile}.v1-pre-ledger.bak`;
  if (!fs.existsSync(bookFile) || fs.existsSync(backup)) return null;
  fs.copyFileSync(bookFile, backup, fs.constants.COPYFILE_EXCL);
  return backup;
}

/**
 * Rollback helper: a version-1 book (the shape 8a9a5ac7 reads) with paidTxs
 * and paidProofs merged back in from the ledger.
 */
export function exportV1Book(snapshot, ledger) {
  const out = { ...(snapshot || {}) };
  delete out.paidLedger;
  out.version = 1;
  out.paidTxs = [...new Set([...cleanList(snapshot?.paidTxs), ...ledger.paidTxs])];
  out.paidProofs = [...new Set([...cleanList(snapshot?.paidProofs), ...ledger.paidProofs])];
  return out;
}
