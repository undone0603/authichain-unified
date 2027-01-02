// Unit tests for the Worker runtime pieces: VirtualFs, the Fetch <-> node:http
// adapter, the operator routes, and the two pure-JS crypto fallbacks.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { adminRoute, isAdminPath, migratingResponse, tokenMatches } from '../src/admin.mjs';
import { signP256, sign as wrappedSign } from '../src/runtime/crypto.mjs';
import { dispatchToHandler } from '../src/runtime/http.mjs';
import { keccak256 } from '../src/runtime/keccak.mjs';
import { MemoryStore } from '../src/runtime/memory-store.mjs';
import { PC_CLAIM_DIR, STATE_DIR, applyEnvDefaults, importPath } from '../src/runtime/signal-app.mjs';
import { COMPACT_AFTER_CHUNKS, VirtualFs } from '../src/runtime/virtual-fs.mjs';

test('keccak256: Ethereum vectors, including multi-block input', () => {
  assert.equal(keccak256('').toString('hex'), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(keccak256('abc').toString('hex'), '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
  // Transfer(address,address,uint256) topic, as on every USDC transfer log.
  assert.equal(keccak256('Transfer(address,address,uint256)').toString('hex'), 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef');
  // 136-byte rate boundary and a two-block input.
  assert.equal(keccak256(Buffer.alloc(136, 0x61)).length, 32);
  assert.notEqual(keccak256(Buffer.alloc(135, 0x61)).toString('hex'), keccak256(Buffer.alloc(136, 0x61)).toString('hex'));
  assert.ok(Buffer.isBuffer(keccak256(new Uint8Array([1, 2, 3]))));
});

test('ECDSA P-256 fallback: RFC 6979 vector and real verify', () => {
  const d = 0xC9AFA9D845BA75166B5C215767B1D6934E50C3DB36E89B127B8A622B120F6721n;
  assert.equal(signP256(Buffer.from('sample'), d).toString('hex').toUpperCase(),
    'EFD48B2AACB6A8FD1140DD9CD45E81D69D2C877B56AAF991C34D0EA84EAF3716F7CB1C942D657C41D436C7A1B6E29F65F3E900DBB9AFF4064DC4AB2F843ACDA8');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwkD = BigInt(`0x${Buffer.from(privateKey.export({ format: 'jwk' }).d, 'base64url').toString('hex')}`);
  const sig = signP256(Buffer.from('header.payload'), jwkD);
  assert.equal(crypto.verify('sha256', Buffer.from('header.payload'), { key: publicKey, dsaEncoding: 'ieee-p1363' }, sig), true);
  // Under Node the wrapper is the real sign().
  const viaWrapper = wrappedSign('sha256', Buffer.from('m'), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  assert.equal(crypto.verify('sha256', Buffer.from('m'), { key: publicKey, dsaEncoding: 'ieee-p1363' }, viaWrapper), true);
});

test('VirtualFs: write, append, read, stat keys change on every write', () => {
  const vfs = new VirtualFs(new MemoryStore());
  const f = '/signal/state/a.jsonl';
  assert.equal(vfs.existsSync(f), false);
  assert.throws(() => vfs.readFileSync(f), (e) => e.code === 'ENOENT');
  assert.throws(() => vfs.statSync(f), (e) => e.code === 'ENOENT');
  vfs.appendFileSync(f, 'one\n', 'utf8');
  const s1 = vfs.statSync(f);
  vfs.appendFileSync(f, 'two\n');
  const s2 = vfs.statSync(f);
  assert.equal(vfs.readFileSync(f, 'utf8'), 'one\ntwo\n');
  assert.ok(Buffer.isBuffer(vfs.readFileSync(f)));
  assert.equal(s2.ino, s1.ino, 'append keeps the inode');
  assert.equal(s2.size, 8);
  assert.ok(s2.mtimeMs > s1.mtimeMs, 'every write moves mtime');
  vfs.writeFileSync(f, 'new');
  assert.notEqual(vfs.statSync(f).ino, s1.ino, 'replace gets a new inode');
  assert.equal(vfs.readFileSync(f, 'utf8'), 'new');
});

test('VirtualFs: atomic write pattern (open w, write, fsync, close, rename) and fd appends', () => {
  const vfs = new VirtualFs(new MemoryStore());
  const book = '/signal/state/night-book.json';
  vfs.writeFileSync(book, '{"old":true}');
  const fd = vfs.openSync(`${book}.tmp`, 'w');
  assert.equal(vfs.writeSync(fd, '{"new":'), 7);
  assert.equal(vfs.writeSync(fd, Buffer.from('xtrue}'), 1, 5), 5);
  vfs.fsyncSync(fd);
  vfs.closeSync(fd);
  vfs.renameSync(`${book}.tmp`, book);
  assert.equal(vfs.readFileSync(book, 'utf8'), '{"new":true}');
  assert.equal(vfs.existsSync(`${book}.tmp`), false);
  assert.throws(() => vfs.closeSync(fd), (e) => e.code === 'EBADF');
  const afd = vfs.openSync('/signal/state/l.jsonl', 'a');
  vfs.writeSync(afd, Buffer.from('a\n'), 0, 2);
  vfs.writeSync(afd, Buffer.from('b\n'), 0, 2);
  vfs.closeSync(afd);
  assert.equal(vfs.readFileSync('/signal/state/l.jsonl', 'utf8'), 'a\nb\n');
});

test('VirtualFs: truncate, copy with COPYFILE_EXCL, static files, compaction', () => {
  const vfs = new VirtualFs(new MemoryStore(), { staticFiles: { '/signal/src/terminal.html': '<html>' } });
  assert.equal(vfs.readFileSync(path.join('/signal/src', 'terminal.html'), 'utf8'), '<html>');
  assert.equal(vfs.existsSync('/signal/src/terminal.html'), true);
  vfs.writeFileSync(path.win32.join('C:\\claims', 'proof.json'), 'ok');
  assert.equal(vfs.readFileSync('C:/claims/proof.json', 'utf8'), 'ok');
  vfs.writeFileSync('/x', 'abcdef');
  vfs.truncateSync('/x', 3);
  assert.equal(vfs.readFileSync('/x', 'utf8'), 'abc');
  vfs.copyFileSync('/x', '/y', vfs.constants.COPYFILE_EXCL);
  assert.throws(() => vfs.copyFileSync('/x', '/y', vfs.constants.COPYFILE_EXCL), (e) => e.code === 'EEXIST');
  const store = new MemoryStore();
  const big = new VirtualFs(store);
  let expect = '';
  for (let i = 0; i <= COMPACT_AFTER_CHUNKS; i += 1) { big.appendFileSync('/chain', `${i}\n`); expect += `${i}\n`; }
  assert.equal(store.chunks('/chain').length, COMPACT_AFTER_CHUNKS + 1);
  assert.equal(big.readFileSync('/chain', 'utf8'), expect);
  assert.equal(store.chunks('/chain').length, 1, 'read compacts a long chunk list');
  assert.equal(big.readFileSync('/chain', 'utf8'), expect);
});

test('VirtualFs: the PC claim files keep their literal Windows paths', () => {
  assert.equal(importPath('402index-claim.json'), path.win32.join(PC_CLAIM_DIR, '402index-claim.json'));
  assert.equal(importPath('night-chain.jsonl'), path.posix.join(STATE_DIR, 'night-chain.jsonl'));
  assert.equal(importPath('../etc/passwd'), null);
  assert.equal(PC_CLAIM_DIR, 'C:\\Users\\rac\\.grok\\long-running-background-tasks');
});

test('applyEnvDefaults: PC values unless a var or secret overrides them', () => {
  const env = applyEnvDefaults({}, { BASE_RPC_URL: 'https://rpc.example', PUBLIC_BASE_URL: '' });
  assert.equal(env.PUBLIC_BASE_URL, 'https://signal.authichain.com');
  assert.equal(env.PORT, '3099');
  assert.equal(env.HOST, '127.0.0.1');
  assert.equal(env.BOOK_FILE, `${STATE_DIR}/night-book.json`);
  assert.equal(env.BASE_RPC_URL, 'https://rpc.example');
});

test('http adapter: headers, body, HEAD, redirects, client IP as the tunnel gave it', async () => {
  const seen = {};
  const handler = (req, res) => {
    seen.method = req.method;
    seen.url = req.url;
    seen.host = req.headers.host;
    seen.ip = req.socket.remoteAddress;
    seen.cf = req.headers['cf-connecting-ip'];
    if (req.url.startsWith('/redirect')) { res.writeHead(307, { Location: '/there', 'cache-control': 'no-store' }); res.end(); return; }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(201, { 'content-type': 'application/json', 'content-length': 999, 'x-a': 'b' });
      res.end(JSON.stringify({ body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', () => {});
  };
  const post = await dispatchToHandler(handler, new Request('https://signal.authichain.com/p?q=1', { method: 'POST', body: 'hello', headers: { 'cf-connecting-ip': '203.0.113.9' } }));
  assert.equal(post.status, 201);
  assert.equal(post.headers.get('x-a'), 'b');
  assert.equal(post.headers.get('content-length') === '999', false, 'stale content-length dropped');
  assert.deepEqual(await post.json(), { body: 'hello' });
  assert.equal(seen.url, '/p?q=1');
  assert.equal(seen.host, 'signal.authichain.com');
  assert.equal(seen.ip, '127.0.0.1', 'socket looks like cloudflared on loopback');
  assert.equal(seen.cf, '203.0.113.9');
  const head = await dispatchToHandler(handler, new Request('https://signal.authichain.com/h', { method: 'HEAD' }));
  assert.equal(head.status, 201);
  assert.equal(await head.text(), '');
  const redirect = await dispatchToHandler(handler, new Request('https://signal.authichain.com/redirect'));
  assert.equal(redirect.status, 307);
  assert.equal(redirect.headers.get('location'), '/there');
});

test('admin: absent token = 404; wrong token = 401; upload in parts, commit, export', async () => {
  const store = new MemoryStore();
  let booted = false;
  const ctx = (env) => ({ env, store, booted: () => booted, bootError: () => null, boot: async () => { booted = true; }, vfs: () => null });
  const req = (method, p, { token = 'T'.repeat(32), body } = {}) => new Request(`https://signal.authichain.com/__signal-admin${p}`, { method, body, headers: token ? { authorization: `Bearer ${token}` } : {} });
  const env = { SIGNAL_ADMIN_TOKEN: 'T'.repeat(32) };
  assert.equal(isAdminPath('/__signal-admin/status'), true);
  assert.equal(isAdminPath('/__signal-adminx'), false);
  assert.equal((await adminRoute(req('GET', '/status'), ctx({}))).status, 404);
  assert.equal((await adminRoute(req('GET', '/status', { token: 'nope' }), ctx(env))).status, 401);
  assert.equal(await tokenMatches('short', 'short'), false, 'tokens under 24 chars never match');
  assert.equal((await adminRoute(req('POST', '/commit'), ctx(env))).status, 409, 'nothing uploaded yet');
  assert.equal((await adminRoute(req('PUT', '/file/../../etc', { body: 'x' }), ctx(env))).status, 404);
  assert.equal((await adminRoute(req('PUT', '/file/night-chain.jsonl?part=1', { body: 'x' }), ctx(env))).status, 409, 'part 0 first');
  for (const [part, text] of [[0, 'line1\n'], [1, 'line2\n']]) {
    const r = await adminRoute(req('PUT', `/file/night-chain.jsonl?part=${part}`, { body: text }), ctx(env));
    assert.equal(r.status, 200);
  }
  assert.equal((await adminRoute(req('PUT', '/file/night-book.json?part=0', { body: '{}' }), ctx(env))).status, 200);
  assert.equal((await adminRoute(req('PUT', '/file/402index-claim.json?part=0', { body: '{"verification_hash":"x"}' }), ctx(env))).status, 200);
  assert.equal(new VirtualFs(store).readFileSync(`${PC_CLAIM_DIR}\\402index-claim.json`, 'utf8'), '{"verification_hash":"x"}');
  const commit = await adminRoute(req('POST', '/commit'), ctx(env));
  assert.equal(commit.status, 200);
  assert.equal(booted, true);
  assert.equal(store.getFlag('ready'), '1');
  assert.equal((await adminRoute(req('PUT', '/file/night-book.json?part=0', { body: '{}' }), ctx(env))).status, 409, 'no upload over live state');
  const out = await adminRoute(req('GET', '/file/night-chain.jsonl'), ctx(env));
  assert.equal(await out.text(), 'line1\nline2\n');
  const status = await (await adminRoute(req('GET', '/status'), ctx(env))).json();
  assert.equal(status.ready, true);
  assert.equal(status.files.find((f) => f.name === 'night-chain.jsonl').size, 12);
  const reopen = await adminRoute(req('POST', '/reopen'), ctx(env));
  assert.equal(reopen.status, 200);
  assert.equal(store.getFlag('ready'), '0');
});

test('before import every public path is a 503 that charges nothing', async () => {
  const r = migratingResponse(new Request('https://signal.authichain.com/api/x402/signal'));
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('retry-after'), '120');
  assert.equal((await r.json()).charged, false);
});
