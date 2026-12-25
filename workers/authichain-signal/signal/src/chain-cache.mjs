import fs from '../../src/runtime/fs.mjs';
import crypto from 'node:crypto';
import { canonical } from './canonical.mjs';
import { bufferLines, genesisHash, verifyLines } from './ledger.mjs';

// Throughput fix #2 (read paths only). /api/state, /api/x402/ops, /api/verify
// and the DPP lookup each re-hashed the whole receipt chain per request
// (979 ms at 100k rows, and the terminal polls /api/state every 2 s). This
// cache keeps the last full verification and reuses it while the file is
// provably unchanged:
//
//  - Appends made by this process go through noteAppend(), which extends the
//    cached result with exactly the row that was written (new head, count,
//    rows) and records the file's new size/mtime. Derived values (memo) are
//    either advanced by their step(value, row) for exactly the appended row,
//    or dropped when they have no step, so no stale summary outlives a write.
//  - Anything else (an outside edit, truncation, replacement) changes inode,
//    size or mtime and forces a full re-verify.
//  - "Racy" guard (as in git's index): an entry verified within RACY_MS of the
//    file's mtime is not trusted on stat alone, because a same-size edit inside
//    one coarse timestamp tick keeps size and mtime equal. Such a read re-reads
//    the bytes and compares a SHA-256 of the whole file with the one taken at
//    verification (cheap next to re-hashing every receipt); any difference
//    forces a full re-verify.
//
// The write path (logDecision's head and count) never reads from this cache.

export const RACY_MS = 2_000;

function statKey(st) {
  return { ino: Number(st.ino), size: Number(st.size), mtimeMs: Number(st.mtimeMs) };
}

function sameKey(a, b) {
  return a && b && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

function fingerprint(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** readChain() on bytes already read: same result shape as ledger.readChain. */
export function chainFromBuffer(buf) {
  const lines = bufferLines(buf);
  const result = verifyLines(lines);
  const rows = [];
  if (result.valid) {
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      rows.push(JSON.parse(trimmed));
    }
  }
  return { ...result, rows };
}

function emptyChain() {
  return { valid: true, count: 0, head: genesisHash(), rows: [] };
}

export class ChainReadCache {
  constructor(file, { now = Date.now, racyMs = RACY_MS } = {}) {
    this.file = file;
    this.now = now;
    this.racyMs = racyMs;
    this.entry = null;
    this.stats = { hits: 0, racyChecks: 0, fullReads: 0, appends: 0 };
  }

  // A missing file is the empty chain (as readChain). Any other stat failure
  // (EBUSY, EACCES, EIO) is NOT "no chain": it throws, like the base readChain.
  #stat() {
    try { return statKey(fs.statSync(this.file)); } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
      this.entry = null;
      throw error;
    }
  }

  /** Seed with a chain already verified from disk (boot), keyed to `key`. */
  seed(chain, key = this.#stat()) {
    // No fingerprint for a seeded chain: a racy read re-verifies once.
    if (!chain || !key) { this.entry = null; return; }
    this.entry = { key, chain, verifiedAt: this.now(), trusted: false, fp: null, memo: new Map() };
  }

  #trust(entry, key) {
    if (!entry || !sameKey(entry.key, key)) return false;
    if (entry.trusted) return true;
    return entry.key.mtimeMs + this.racyMs < entry.verifiedAt;
  }

  #fullRead(key) {
    const verifiedAt = this.now();
    let buf;
    try {
      buf = fs.readFileSync(this.file);
    } catch (error) {
      // Unreadable after a successful stat (EBUSY/EACCES on Windows): never an
      // empty valid chain, and nothing is cached. Same as base readChain.
      this.entry = null;
      if (error?.code === 'ENOENT') return emptyChain();
      throw error;
    }
    const chain = chainFromBuffer(buf);
    this.stats.fullReads += 1;
    // Keyed to the stat taken before the read; if the file moved on meanwhile,
    // the next get() sees a different key (or a different fingerprint).
    this.entry = { key, chain, verifiedAt, trusted: false, fp: fingerprint(buf), memo: new Map() };
    return chain;
  }

  /** Same shape as readChain(file): { valid, count, head, rows, brokenAt?, reason? }. */
  get() {
    const key = this.#stat();
    if (!key) {
      this.entry = null;
      return emptyChain();
    }
    const entry = this.entry;
    if (this.#trust(entry, key)) {
      this.stats.hits += 1;
      return entry.chain;
    }
    if (entry && entry.fp && sameKey(entry.key, key)) {
      // Racy window: same stat, so compare the bytes before trusting.
      this.stats.racyChecks += 1;
      let buf = null;
      try { buf = fs.readFileSync(this.file); } catch { buf = null; } // falls through to #fullRead, which throws
      if (buf && buf.length === key.size && fingerprint(buf) === entry.fp) {
        this.stats.hits += 1;
        return entry.chain;
      }
    }
    return this.#fullRead(key);
  }

  /**
   * Authoritative check for /api/verify: always reads and re-hashes the whole
   * file now, never trusting size+mtime (a same-size edit that keeps mtime, or
   * an edit after an in-process append, is invisible to stat). The fresh result
   * replaces the cache entry, so /api/state and /ops stop serving a chain that
   * this check found broken. Throws if the file cannot be read.
   */
  verify() {
    const key = this.#stat();
    if (!key) {
      this.entry = null;
      return emptyChain();
    }
    return this.#fullRead(key);
  }

  /**
   * Called right after appendReceipt(file, body) returned `receiptHash`.
   * Extends the cached chain only when it was valid and matched the file
   * exactly before this append; otherwise drops it (next get() re-verifies).
   */
  noteAppend(body, receiptHash, beforeKey) {
    this.stats.appends += 1;
    const entry = this.entry;
    let key = null;
    try { key = this.#stat(); } catch { key = null; }
    const lineBytes = Buffer.byteLength(`${canonical({ ...body, receiptHash })}\n`, 'utf8');
    if (!entry || !key || !entry.chain?.valid || !beforeKey || !sameKey(entry.key, beforeKey)
      || entry.chain.head !== body.prevHash || key.ino !== beforeKey.ino || key.size !== beforeKey.size + lineBytes) {
      this.entry = null;
      return false;
    }
    // Push in place: copying the rows array would make every append O(rows)
    // again. Callers use a returned chain synchronously and never keep it.
    const rows = Array.isArray(entry.chain.rows) ? entry.chain.rows : [];
    const row = { ...body, receiptHash };
    rows.push(row);
    entry.chain = { ...entry.chain, valid: true, count: entry.chain.count + 1, head: receiptHash, rows };
    entry.key = key;
    entry.trusted = true;
    entry.fp = null;
    const memo = new Map();
    for (const [name, slot] of entry.memo) {
      if (typeof slot.step !== 'function') continue;
      try { memo.set(name, { value: slot.step(slot.value, row), step: slot.step }); } catch { /* recompute on next read */ }
    }
    entry.memo = memo;
    return true;
  }

  /** Stat key to pass to noteAppend (take it just before the append). */
  keyBeforeAppend() {
    try { return this.#stat(); } catch { return null; } // the append itself decides; noteAppend then drops the cache
  }

  /**
   * Derived value cached until the next re-verify. With `step(value, row)` it
   * is advanced in O(1) per appended row (step must give the same result as
   * compute over the longer chain); without it, it is dropped on append.
   */
  memo(name, compute, step = null) {
    const chain = this.get();
    const entry = this.entry;
    if (!entry || entry.chain !== chain) return compute(chain);
    const slot = entry.memo.get(name);
    if (slot) return slot.value;
    const value = compute(chain);
    entry.memo.set(name, { value, step });
    return value;
  }

  invalidate() {
    this.entry = null;
  }
}

const shared = new Map();

/** Process-wide cache per chain file (used by the read paths and the DPP tool). */
export function chainReadCache(file) {
  let cache = shared.get(file);
  if (!cache) {
    cache = new ChainReadCache(file);
    shared.set(file, cache);
  }
  return cache;
}
