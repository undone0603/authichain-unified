// In-memory store for VirtualFs: used by the Node test harness. Same contract
// as SqlStore (see virtual-fs.mjs).
export class MemoryStore {
  constructor() {
    this.files = new Map(); // path -> { meta, chunks }
    this.ino = 1000;
    this.rowsWritten = 0;
  }

  meta(path) {
    const f = this.files.get(path);
    return f ? { ...f.meta } : null;
  }

  chunks(path) {
    return this.files.get(path)?.chunks.slice() || [];
  }

  replace(path, chunks, meta) {
    this.files.set(path, { meta: { ...meta }, chunks: chunks.map((c) => c.slice()) });
    this.rowsWritten += 1 + chunks.length;
  }

  append(path, bytes, meta) {
    const f = this.files.get(path) || { meta: { ...meta }, chunks: [] };
    f.chunks.push(bytes.slice());
    f.meta = { ...meta };
    this.files.set(path, f);
    this.rowsWritten += 2;
  }

  rename(from, to, meta) {
    const f = this.files.get(from);
    if (!f) return;
    this.files.delete(from);
    this.files.set(to, { meta: { ...meta }, chunks: f.chunks });
    this.rowsWritten += 2 + f.chunks.length;
  }

  remove(path) {
    this.files.delete(path);
  }

  list() {
    return [...this.files.keys()].sort();
  }

  nextIno() {
    this.ino += 1;
    return this.ino;
  }
}

MemoryStore.prototype.getFlag = function getFlag(key) {
  this.flags ||= new Map();
  return this.flags.has(key) ? this.flags.get(key) : null;
};
MemoryStore.prototype.setFlag = function setFlag(key, value) {
  this.flags ||= new Map();
  this.flags.set(key, String(value));
};
