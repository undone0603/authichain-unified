// Durable Object SQLite store for VirtualFs. ctx.storage.sql is synchronous,
// which is what lets the server's synchronous fs calls keep their semantics.
// Each statement is billed as rows read/written on the Workers Free plan
// (5M reads, 100k writes per day); an append is 2 rows written.
export class SqlStore {
  constructor(sql) {
    this.sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS vfs_files (
      path TEXT PRIMARY KEY,
      ino INTEGER NOT NULL,
      size INTEGER NOT NULL,
      mtime_ms REAL NOT NULL,
      next_seq INTEGER NOT NULL DEFAULT 0
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS vfs_chunks (
      path TEXT NOT NULL,
      seq INTEGER NOT NULL,
      data BLOB NOT NULL,
      PRIMARY KEY (path, seq)
    )`);
    sql.exec('CREATE TABLE IF NOT EXISTS vfs_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    const top = sql.exec('SELECT MAX(ino) AS ino FROM vfs_files').toArray()[0];
    this.ino = Math.max(1000, Number(top?.ino || 0));
  }

  meta(path) {
    const rows = this.sql.exec('SELECT ino, size, mtime_ms FROM vfs_files WHERE path = ?', path).toArray();
    if (!rows.length) return null;
    return { ino: Number(rows[0].ino), size: Number(rows[0].size), mtimeMs: Number(rows[0].mtime_ms) };
  }

  chunks(path) {
    return this.sql.exec('SELECT data FROM vfs_chunks WHERE path = ? ORDER BY seq', path)
      .toArray()
      .map((row) => new Uint8Array(row.data));
  }

  replace(path, chunks, meta) {
    this.sql.exec('DELETE FROM vfs_chunks WHERE path = ?', path);
    chunks.forEach((bytes, seq) => {
      this.sql.exec('INSERT INTO vfs_chunks (path, seq, data) VALUES (?, ?, ?)', path, seq, bytes);
    });
    this.sql.exec(
      `INSERT INTO vfs_files (path, ino, size, mtime_ms, next_seq) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET ino = excluded.ino, size = excluded.size, mtime_ms = excluded.mtime_ms, next_seq = excluded.next_seq`,
      path, meta.ino, meta.size, meta.mtimeMs, chunks.length,
    );
  }

  append(path, bytes, meta) {
    const rows = this.sql.exec('SELECT next_seq FROM vfs_files WHERE path = ?', path).toArray();
    const seq = rows.length ? Number(rows[0].next_seq) : 0;
    this.sql.exec('INSERT INTO vfs_chunks (path, seq, data) VALUES (?, ?, ?)', path, seq, bytes);
    this.sql.exec(
      `INSERT INTO vfs_files (path, ino, size, mtime_ms, next_seq) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET ino = excluded.ino, size = excluded.size, mtime_ms = excluded.mtime_ms, next_seq = excluded.next_seq`,
      path, meta.ino, meta.size, meta.mtimeMs, seq + 1,
    );
  }

  rename(from, to, meta) {
    this.sql.exec('DELETE FROM vfs_chunks WHERE path = ?', to);
    this.sql.exec('DELETE FROM vfs_files WHERE path = ?', to);
    this.sql.exec('UPDATE vfs_chunks SET path = ? WHERE path = ?', to, from);
    this.sql.exec('UPDATE vfs_files SET path = ?, ino = ?, size = ?, mtime_ms = ? WHERE path = ?', to, meta.ino, meta.size, meta.mtimeMs, from);
  }

  remove(path) {
    this.sql.exec('DELETE FROM vfs_chunks WHERE path = ?', path);
    this.sql.exec('DELETE FROM vfs_files WHERE path = ?', path);
  }

  list() {
    return this.sql.exec('SELECT path FROM vfs_files ORDER BY path').toArray().map((row) => String(row.path));
  }

  nextIno() {
    // Every stored file keeps its ino, so MAX(ino) at construction is enough
    // to stay unique without a counter row.
    this.ino += 1;
    return this.ino;
  }

  getFlag(key) {
    const rows = this.sql.exec('SELECT v FROM vfs_kv WHERE k = ?', `flag:${key}`).toArray();
    return rows.length ? String(rows[0].v) : null;
  }

  setFlag(key, value) {
    this.sql.exec('INSERT INTO vfs_kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', `flag:${key}`, String(value));
  }
}
