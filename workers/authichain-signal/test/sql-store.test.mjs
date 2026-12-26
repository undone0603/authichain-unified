// SqlStore against real SQLite (node:sqlite), through the same exec() shape
// as ctx.storage.sql, then the whole VirtualFs contract on top of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SqlStore } from '../src/runtime/sql-store.mjs';
import { VirtualFs } from '../src/runtime/virtual-fs.mjs';

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* Node without node:sqlite */ }

function doSql(db) {
  return {
    exec(query, ...params) {
      const stmt = db.prepare(query);
      const rows = /^\s*(SELECT|PRAGMA)/i.test(query) ? stmt.all(...params) : (stmt.run(...params), []);
      return { toArray: () => rows };
    },
  };
}

test('SqlStore + VirtualFs on SQLite: appends, replace, rename, flags, ino survives reopen', { skip: !DatabaseSync && 'node:sqlite unavailable' }, () => {
  const db = new DatabaseSync(':memory:');
  const sql = doSql(db);
  let vfs = new VirtualFs(new SqlStore(sql));
  vfs.appendFileSync('/s/chain', 'a\n');
  vfs.appendFileSync('/s/chain', 'b\n');
  const fd = vfs.openSync('/s/book.tmp', 'w');
  vfs.writeSync(fd, '{"v":2}');
  vfs.closeSync(fd);
  vfs.renameSync('/s/book.tmp', '/s/book');
  vfs.writeFileSync('/s/big', Buffer.alloc(3 * 1024 * 1024 + 5, 7));
  const inoBefore = vfs.statSync('/s/chain').ino;
  const store = new SqlStore(sql);
  store.setFlag('ready', '1');
  vfs = new VirtualFs(store); // a restarted Durable Object over the same database
  assert.equal(vfs.readFileSync('/s/chain', 'utf8'), 'a\nb\n');
  assert.equal(vfs.readFileSync('/s/book', 'utf8'), '{"v":2}');
  assert.equal(vfs.existsSync('/s/book.tmp'), false);
  assert.equal(vfs.readFileSync('/s/big').length, 3 * 1024 * 1024 + 5);
  assert.equal(vfs.statSync('/s/chain').ino, inoBefore);
  vfs.writeFileSync('/s/new', 'x');
  assert.ok(vfs.statSync('/s/new').ino > inoBefore, 'new inode numbers stay unique after a restart');
  assert.equal(store.getFlag('ready'), '1');
  assert.deepEqual(store.list(), ['/s/big', '/s/book', '/s/chain', '/s/new']);
});
