// Synchronous node:fs subset over a durable store, for the Signal server's
// state files (night-book.json, night-book.paid.jsonl, night-chain.jsonl,
// night.log). Only the calls the server makes are implemented:
//
//   existsSync readFileSync writeFileSync appendFileSync statSync renameSync
//   truncateSync copyFileSync openSync writeSync fsyncSync closeSync constants
//
// Files are stored as ordered chunks, so an append (the receipt chain and the
// paid ledger are append-only) writes one row instead of rewriting the file.
// Every write gets a fresh mtimeMs; a whole-file replace or rename gets a new
// ino, which is what chain-cache.mjs keys on to notice a change.
//
// Store interface (sync; see sql-store.mjs and memory-store.mjs):
//   meta(path) -> { ino, size, mtimeMs } | null
//   chunks(path) -> Uint8Array[] (in order)
//   replace(path, chunks, meta)  whole-file write (chunks may be empty)
//   append(path, bytes, meta)    add one chunk; creates the file if missing
//   rename(from, to, meta)       to is replaced if it exists
//   remove(path)
//   list() -> string[]
//   nextIno() -> number

const enc = new TextEncoder();
const dec = new TextDecoder();
export const MAX_CHUNK_BYTES = 1024 * 1024; // SQLite rows cap at 8 MB
export const COMPACT_AFTER_CHUNKS = 512;

function fsError(code, syscall, path) {
  const messages = { ENOENT: 'no such file or directory', EEXIST: 'file already exists', EBADF: 'bad file descriptor', EISDIR: 'illegal operation on a directory' };
  const err = new Error(`${code}: ${messages[code] || 'error'}, ${syscall} '${path}'`);
  err.code = code;
  err.errno = { ENOENT: -2, EEXIST: -17, EBADF: -9, EISDIR: -21 }[code] ?? -1;
  err.syscall = syscall;
  err.path = path;
  return err;
}

function toBytes(data, encoding) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  const text = String(data);
  if (encoding && encoding !== 'utf8' && encoding !== 'utf-8') return Buffer.from(text, encoding);
  return enc.encode(text);
}

function concat(parts) {
  let size = 0;
  for (const p of parts) size += p.byteLength;
  const out = new Uint8Array(size);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.byteLength; }
  return out;
}

function encodingOf(options) {
  if (typeof options === 'string') return options;
  return options?.encoding || null;
}

export class VirtualFs {
  constructor(store, { staticFiles = {}, now = () => Date.now() } = {}) {
    this.store = store;
    // Read-only files bundled with the Worker (terminal.html). A write to one
    // of these paths goes to the store and wins from then on.
    this.staticFiles = new Map(Object.entries(staticFiles).map(([k, v]) => [k, toBytes(v)]));
    this.now = now;
    this.lastMtime = 0;
    this.fds = new Map();
    this.nextFd = 100;
    this.constants = Object.freeze({ COPYFILE_EXCL: 1, COPYFILE_FICLONE: 2, F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1 });
    this.stats = { rowsWritten: 0, appends: 0, replaces: 0 };
  }

  #mtime() {
    // Strictly increasing, so two writes in the same millisecond still look
    // different to chain-cache's (ino, size, mtimeMs) key.
    const t = Math.max(this.now(), this.lastMtime + 0.001);
    this.lastMtime = t;
    return t;
  }

  #key(path) {
    return String(path instanceof URL ? path.pathname : path).replace(/\\/g, '/');
  }

  #meta(path) {
    const meta = this.store.meta(path);
    if (meta) return meta;
    const st = this.staticFiles.get(path);
    if (st) return { ino: 1, size: st.byteLength, mtimeMs: 0, static: true };
    return null;
  }

  #read(path, syscall = 'open') {
    const meta = this.store.meta(path);
    if (meta) {
      const parts = this.store.chunks(path);
      if (parts.length > COMPACT_AFTER_CHUNKS) {
        const all = concat(parts);
        this.#replaceBytes(path, all, { keepIno: meta.ino, mtimeMs: meta.mtimeMs });
        return all;
      }
      return parts.length === 1 ? parts[0] : concat(parts);
    }
    const st = this.staticFiles.get(path);
    if (st) return st;
    throw fsError('ENOENT', syscall, path);
  }

  #replaceBytes(path, bytes, { keepIno = null, mtimeMs = null } = {}) {
    const meta = { ino: keepIno ?? this.store.nextIno(), size: bytes.byteLength, mtimeMs: mtimeMs ?? this.#mtime() };
    const chunks = [];
    for (let off = 0; off < bytes.byteLength; off += MAX_CHUNK_BYTES) chunks.push(bytes.subarray(off, off + MAX_CHUNK_BYTES));
    this.store.replace(path, chunks, meta);
    this.stats.replaces += 1;
  }

  #appendBytes(path, bytes) {
    const prev = this.store.meta(path);
    if (!prev && this.staticFiles.has(path)) {
      this.#replaceBytes(path, concat([this.staticFiles.get(path), bytes]));
      return;
    }
    if (bytes.byteLength === 0) {
      if (!prev) this.#replaceBytes(path, new Uint8Array(0));
      return;
    }
    const meta = {
      ino: prev?.ino ?? this.store.nextIno(),
      size: (prev?.size || 0) + bytes.byteLength,
      mtimeMs: this.#mtime(),
    };
    for (let off = 0; off < bytes.byteLength; off += MAX_CHUNK_BYTES) {
      this.store.append(path, bytes.subarray(off, off + MAX_CHUNK_BYTES), meta);
    }
    this.stats.appends += 1;
  }

  existsSync(path) {
    try { return Boolean(this.#meta(this.#key(path))); } catch { return false; }
  }

  readFileSync(path, options) {
    const key = this.#key(path);
    const bytes = this.#read(key);
    const encoding = encodingOf(options);
    if (!encoding) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (encoding === 'utf8' || encoding === 'utf-8') return dec.decode(bytes);
    return Buffer.from(bytes).toString(encoding);
  }

  writeFileSync(path, data, options) {
    const key = this.#key(path);
    const flag = typeof options === 'object' ? options?.flag : null;
    if (flag === 'wx' && this.existsSync(key)) throw fsError('EEXIST', 'open', key);
    if (flag === 'a') { this.appendFileSync(key, data, options); return; }
    this.#replaceBytes(key, toBytes(data, encodingOf(options)));
  }

  appendFileSync(path, data, options) {
    this.#appendBytes(this.#key(path), toBytes(data, encodingOf(options)));
  }

  statSync(path, options) {
    const key = this.#key(path);
    const meta = this.#meta(key);
    if (!meta) {
      if (options?.throwIfNoEntry === false) return undefined;
      throw fsError('ENOENT', 'stat', key);
    }
    const mtimeMs = meta.mtimeMs;
    return {
      ino: meta.ino,
      size: meta.size,
      mtimeMs,
      mtime: new Date(mtimeMs),
      ctimeMs: mtimeMs,
      dev: 1,
      mode: 0o100644,
      isFile: () => true,
      isDirectory: () => false,
      isSymbolicLink: () => false,
    };
  }

  renameSync(from, to) {
    const src = this.#key(from);
    const dst = this.#key(to);
    const meta = this.store.meta(src);
    if (!meta) throw fsError('ENOENT', 'rename', src);
    if (src === dst) return;
    this.store.rename(src, dst, { ...meta, mtimeMs: meta.mtimeMs });
  }

  truncateSync(path, len = 0) {
    const key = this.#key(path);
    const bytes = this.#read(key, 'open');
    const meta = this.store.meta(key);
    const out = len <= bytes.byteLength ? bytes.slice(0, len) : concat([bytes, new Uint8Array(len - bytes.byteLength)]);
    this.#replaceBytes(key, out, { keepIno: meta?.ino ?? null });
  }

  copyFileSync(from, to, mode = 0) {
    const src = this.#key(from);
    const dst = this.#key(to);
    if ((mode & this.constants.COPYFILE_EXCL) && this.existsSync(dst)) throw fsError('EEXIST', 'copyfile', dst);
    this.#replaceBytes(dst, this.#read(src, 'copyfile').slice());
  }

  unlinkSync(path) {
    const key = this.#key(path);
    if (!this.store.meta(key)) throw fsError('ENOENT', 'unlink', key);
    this.store.remove(key);
  }

  rmSync(path, { force = false } = {}) {
    const key = this.#key(path);
    if (!this.store.meta(key)) {
      if (force) return;
      throw fsError('ENOENT', 'rm', key);
    }
    this.store.remove(key);
  }

  mkdirSync() { /* flat namespace: directories always exist */ }

  openSync(path, flags = 'r') {
    const key = this.#key(path);
    const f = String(flags);
    if (f.startsWith('w')) {
      if (f === 'wx' && this.existsSync(key)) throw fsError('EEXIST', 'open', key);
      this.#replaceBytes(key, new Uint8Array(0));
    } else if (f.startsWith('a')) {
      if (!this.store.meta(key)) this.#replaceBytes(key, this.staticFiles.get(key) || new Uint8Array(0));
    } else if (!this.#meta(key)) {
      throw fsError('ENOENT', 'open', key);
    }
    const fd = this.nextFd;
    this.nextFd += 1;
    this.fds.set(fd, { path: key, flags: f });
    return fd;
  }

  writeSync(fd, data, offsetOrPosition, lengthOrEncoding) {
    const entry = this.fds.get(fd);
    if (!entry) throw fsError('EBADF', 'write', String(fd));
    let bytes;
    if (typeof data === 'string') {
      bytes = toBytes(data, typeof lengthOrEncoding === 'string' ? lengthOrEncoding : null);
    } else {
      const all = toBytes(data);
      const off = Number.isInteger(offsetOrPosition) ? offsetOrPosition : 0;
      const len = Number.isInteger(lengthOrEncoding) ? lengthOrEncoding : all.byteLength - off;
      bytes = all.subarray(off, off + len);
    }
    this.#appendBytes(entry.path, bytes);
    return bytes.byteLength;
  }

  fsyncSync(fd) {
    if (!this.fds.has(fd)) throw fsError('EBADF', 'fsync', String(fd));
    // Durable Object storage writes are durable before the response leaves
    // (output gate), so there is nothing else to flush.
  }

  closeSync(fd) {
    if (!this.fds.delete(fd)) throw fsError('EBADF', 'close', String(fd));
  }

  /** Admin helpers: whole-file export and import (not part of node:fs). */
  listFiles() {
    return this.store.list();
  }

  exportFile(path) {
    return this.#read(this.#key(path));
  }
}
