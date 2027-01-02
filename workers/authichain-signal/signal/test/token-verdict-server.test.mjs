// CD-22 / CD-17 route checks against a real server process on loopback with
// a mock Base RPC and a mock facilitator. No AuthiChain host is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RECEIVER = '0x1111111111111111111111111111111111111111'; // test-only address
const BUYER = '0x2222222222222222222222222222222222222222';
const TOKEN = '0x4444444444444444444444444444444444444444';
const SETTLED_TX = '0x' + 'ef'.repeat(32);
const CODE = '0x6080604052' + '5b'.repeat(400);
const TOKEN_NULL_RESULT = '0x5555555555555555555555555555555555555555';
const TOKEN_NO_RESULT = '0x6666666666666666666666666666666666666666';

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

let rpc; let fac; let child; let port; let dir; const facilitatorBodies = []; const rpcMethods = [];

test.before(async () => {
  rpc = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let msg = {};
      try { msg = JSON.parse(body); } catch {}
      rpcMethods.push(msg.method);
      const reply = (result) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })); };
      if (msg.method === 'eth_getCode') {
        const addr = String(msg.params?.[0] || '').toLowerCase();
        // B1: HTTP 200 with result null, or with no result field at all.
        if (addr === TOKEN_NULL_RESULT) return reply(null);
        if (addr === TOKEN_NO_RESULT) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id })); return; }
        return reply(CODE);
      }
      if (msg.method === 'eth_getStorageAt') return reply('0x' + '00'.repeat(32));
      if (msg.method === 'eth_blockNumber') return reply('0x65');
      return reply('0x0');
    });
  });
  fac = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url !== '/settle') { res.statusCode = 404; res.end('{}'); return; }
      facilitatorBodies.push(JSON.parse(body));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ success: true, transaction: SETTLED_TX, payer: BUYER, network: 'eip155:8453' }));
    });
  });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-verdict-'));
  const probe = await listen(() => {});
  port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  child = spawn(process.execPath, [path.resolve('src/server.mjs')], {
    cwd: dir,
    env: {
      PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, PORT: String(port), HOST: '127.0.0.1',
      BASE_RPC_URL: `http://127.0.0.1:${rpc.address().port}`,
      X402_FACILITATOR_URL: `http://127.0.0.1:${fac.address().port}`,
      X402_RECEIVER: RECEIVER, PAYAI_ENV_FILE: path.join(dir, 'none.env'),
      LM_STUDIO_URL: 'http://127.0.0.1:9', CDP_API_KEY_ID: '', CDP_API_KEY_SECRET: '',
      STALE_TAPE_HOURS: '0',
      CHAIN_FILE: path.join(dir, 'night-chain.jsonl'), BOOK_FILE: path.join(dir, 'night-book.json'), LOG_FILE: path.join(dir, 'log.txt'),
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/state`); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});

test.after(() => {
  child?.kill('SIGKILL');
  rpc?.close(); fac?.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
});

const at = (p) => `http://127.0.0.1:${port}${p}`;
const sig = (value = '50000', nonce = '0x' + '33'.repeat(32)) => Buffer.from(JSON.stringify({ x402Version: 2, scheme: 'exact', payload: { signature: '0x' + '11'.repeat(65), authorization: { from: BUYER, to: RECEIVER, value, validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 600), nonce } } })).toString('base64');

test('route: GET /api/x402/token-verdict answers 402 for 50000 to payTo; bad input is a free 400', async () => {
  const bare = await fetch(at('/api/x402/token-verdict'));
  assert.equal(bare.status, 402);
  assert.equal(bare.headers.get('x-payment-amount'), '50000');
  assert.equal(bare.headers.get('x-payment-receiver'), RECEIVER);
  const doc = await bare.json();
  assert.equal(doc.accepts[0].amount, '50000');
  assert.equal(doc.accepts[0].payTo, RECEIVER);
  assert.ok(doc.extensions.bazaar.schema.properties.input.properties.queryParams);
  const withToken = await fetch(at(`/api/x402/token-verdict?token=${TOKEN}`));
  assert.equal(withToken.status, 402);
  const bad = await fetch(at('/api/x402/token-verdict?token=0x12'), { headers: { 'PAYMENT-SIGNATURE': sig() } });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).charged, false);
  assert.equal(facilitatorBodies.length, 0);
});

test('route: the existing paid URLs still quote their usual amounts', async () => {
  const disc = await fetch(at('/api/x402/discovery'));
  assert.equal(disc.status, 402);
  assert.equal(disc.headers.get('x-payment-amount'), '10000');
  const pass = await fetch(at('/api/x402/pass'));
  assert.equal(pass.status, 402);
  assert.equal(pass.headers.get('x-payment-amount'), '100000');
  const signal = await fetch(at('/api/x402/signal'));
  assert.equal(signal.status, 402);
  assert.equal(signal.headers.get('x-payment-amount'), '100000', 'pass unsold: /signal sells the pass, as before');
});

test('route: /openapi.json and /.well-known/x402 carry the token verdict; CD-17 copy; /favicon.ico is 200', async () => {
  const spec = await (await fetch(at('/openapi.json'))).json();
  const op = spec.paths['/api/x402/token-verdict'].get;
  assert.equal(op['x-payment-info'].price.amount, '0.05');
  assert.equal(op['x-payment-info'].price.mode, 'fixed');
  assert.ok(op.responses['200'].content['application/json'].schema.required.includes('verdict'));
  assert.ok(spec.info['x-guidance']);
  const cat = await (await fetch(at('/.well-known/x402'))).json();
  const row = cat.resources.find((r) => r.url.endsWith('/api/x402/token-verdict'));
  assert.equal(row.amount, '50000');
  assert.equal(row.accepts[0].payTo, RECEIVER);
  for (const r of cat.resources) assert.equal(String(r.description).includes('0.01 USDC'), false, r.url);
  const fav = await fetch(at('/favicon.ico'));
  assert.equal(fav.status, 200);
  assert.equal(fav.headers.get('content-type'), 'image/x-icon');
  const bytes = Buffer.from(await fav.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 4)], [0, 0, 1, 0], 'ICO header');
  assert.ok(bytes.length > 22);
});

test('route: a 50000 signature is settled once, booked as verdict, and replays are refused', async () => {
  const r = await fetch(at(`/api/x402/token-verdict?token=${TOKEN}`), { headers: { 'PAYMENT-SIGNATURE': sig() } });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.sku, 'verdict');
  assert.equal(body.amount, '50000');
  assert.equal(body.verdict.token, TOKEN);
  assert.equal(body.verdict.verdict, 'PASS');
  assert.equal(JSON.stringify(body).includes(BUYER), false, 'payer not echoed');
  assert.ok(rpcMethods.includes('eth_getCode'));
  assert.equal(facilitatorBodies.length, 1);
  const sent = facilitatorBodies[0];
  assert.equal(sent.paymentRequirements.amount, '50000');
  assert.equal(sent.paymentRequirements.payTo, RECEIVER);
  assert.equal(sent.paymentRequirements.network, 'eip155:8453');
  assert.match(sent.paymentPayload.resource.url, /\/api\/x402\/token-verdict$/);
  const replay = await fetch(at(`/api/x402/token-verdict?token=${TOKEN}`), { headers: { 'PAYMENT-SIGNATURE': sig() } });
  assert.equal(replay.status, 409);
  assert.equal(facilitatorBodies.length, 1, 'replay never reaches the facilitator');
  const wrong = await fetch(at(`/api/x402/token-verdict?token=${TOKEN}`), { headers: { 'PAYMENT-SIGNATURE': sig('100000', '0x' + '44'.repeat(32)) } });
  assert.equal(wrong.status, 402);
  assert.equal(facilitatorBodies.length, 1);
  const st = await (await fetch(at('/api/state'))).json();
  assert.equal(JSON.stringify(st).includes(BUYER), false, 'no full payer address on /api/state');
  assert.equal(JSON.stringify(st).includes(SETTLED_TX), false, 'no settlement tx hash on /api/state');
});

test('B1 route: RPC eth_getCode result null or missing result answers 503 charged:false, nothing settled or booked', async () => {
  for (const [label, token, nonce] of [['result null', TOKEN_NULL_RESULT, '0x' + '77'.repeat(32)], ['missing result', TOKEN_NO_RESULT, '0x' + '78'.repeat(32)]]) {
    const before = facilitatorBodies.length;
    const r = await fetch(at(`/api/x402/token-verdict?token=${token}`), { headers: { 'PAYMENT-SIGNATURE': sig('50000', nonce) } });
    assert.equal(r.status, 503, label);
    const body = await r.json();
    assert.equal(body.charged, false, label);
    assert.equal(facilitatorBodies.length, before, `${label}: facilitator never called`);
  }
  const chain = fs.existsSync(path.join(dir, 'night-chain.jsonl')) ? fs.readFileSync(path.join(dir, 'night-chain.jsonl'), 'utf8') : '';
  for (const line of chain.trim().split('\n').filter(Boolean)) {
    const row = JSON.parse(line);
    if (row?.tag !== 'PAYMENT') continue;
    assert.notEqual(row?.meta?.tx, undefined);
  }
  const book = fs.existsSync(path.join(dir, 'night-book.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'night-book.json'), 'utf8')) : {};
  assert.equal(Number(book?.revenue?.usdcIn?.verdict || 0), 50000, 'only the one paid verdict from the earlier test is booked');
});
