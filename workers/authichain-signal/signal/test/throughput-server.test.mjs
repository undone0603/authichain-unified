// Throughput fixes #1-#3 end to end on a loopback Signal instance with a mock
// facilitator and a scratch ledger. No real payment, chain or outside host.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { SETTLEMENT_PENDING } from '../src/x402.mjs';

const PAYTO = '0x1111111111111111111111111111111111111111';
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const OLD_TX = `0x${'0e'.repeat(32)}`;
const OLD_FP = `0x${'0f'.repeat(32)}`;

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function paymentHeader(from = `0x${'22'.repeat(20)}`) {
  const now = Math.floor(Date.now() / 1000);
  const p = {
    x402Version: 2, scheme: 'exact', network: 'eip155:8453',
    accepted: { scheme: 'exact', network: 'eip155:8453', amount: '10000', payTo: PAYTO, asset: USDC },
    payload: {
      signature: `0x${crypto.randomBytes(65).toString('hex')}`,
      authorization: { from, to: PAYTO, value: '10000', validAfter: String(now - 60), validBefore: String(now + 600), nonce: `0x${crypto.randomBytes(32).toString('hex')}` },
    },
  };
  return Buffer.from(JSON.stringify(p)).toString('base64');
}

// mode: 'ok' | 'no-tx' | 'pending'
const fac = { mode: 'ok', settles: 0, lastTx: null };
let facServer;
let rpcServer;

test.before(async () => {
  facServer = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && req.url.endsWith('/settle')) {
        fac.settles += 1;
        let payer = null;
        try { payer = JSON.parse(body)?.paymentPayload?.payload?.authorization?.from || null; } catch {}
        const tx = `0x${crypto.randomBytes(32).toString('hex')}`;
        fac.lastTx = tx;
        if (fac.mode === 'no-tx') return res.end(JSON.stringify({ success: true, payer }));
        if (fac.mode === 'pending') return res.end(JSON.stringify({ success: false, errorReason: SETTLEMENT_PENDING, transaction: tx, payer }));
        return res.end(JSON.stringify({ success: true, transaction: tx, payer, network: 'eip155:8453' }));
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  rpcServer = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let msg = {};
      try { msg = JSON.parse(body); } catch {}
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: null }));
    });
  });
});

test.after(() => {
  facServer?.close();
  rpcServer?.close();
});

async function freePort() {
  const probe = await listen(() => {});
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  return port;
}

async function startShop(dir) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = {
    PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, PORT: String(port), HOST: '127.0.0.1',
    BASE_RPC_URL: `http://127.0.0.1:${rpcServer.address().port}`,
    X402_FACILITATOR_URL: `http://127.0.0.1:${facServer.address().port}`,
    X402_RECEIVER: PAYTO, PAYAI_ENV_FILE: path.join(dir, 'none.env'),
    LM_STUDIO_URL: 'http://127.0.0.1:9', CDP_API_KEY_ID: '', CDP_API_KEY_SECRET: '',
    CHAIN_FILE: path.join(dir, 'night-chain.jsonl'), BOOK_FILE: path.join(dir, 'night-book.json'), LOG_FILE: path.join(dir, 'log.txt'),
    STALE_TAPE_HOURS: '0', PUBLIC_BASE_URL: base,
  };
  const errs = [];
  const child = spawn(process.execPath, ['--import', path.resolve('test/fixtures/loopback-only.mjs'), path.resolve('src/server.mjs')], { cwd: dir, env, stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', (c) => errs.push(String(c)));
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${base}/api/state`);
      if (r.ok) {
        return {
          base, child, errs,
          async stop() {
            const done = new Promise((r2) => child.once('exit', r2));
            child.kill('SIGTERM');
            await done;
          },
        };
      }
    } catch {}
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill('SIGKILL');
  throw new Error(`server did not start: ${errs.join('').slice(0, 400)}`);
}

const paid = (base, header) => fetch(`${base}/api/x402/discovery`, { headers: { 'payment-signature': header, accept: 'application/json' } });
const paymentRows = (dir) => {
  const f = path.join(dir, 'night-chain.jsonl');
  if (!fs.existsSync(f)) return 0;
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.tag === 'PAYMENT').length;
};
const ledgerFile = (dir) => path.join(dir, 'night-book.paid.jsonl');
const ledgerText = (dir) => (fs.existsSync(ledgerFile(dir)) ? fs.readFileSync(ledgerFile(dir), 'utf8') : '');

test('migration, booking, restart dedupe, FB-2, settlement_pending and read-path freshness on a live loopback shop', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-throughput-'));
  const v1 = { version: 1, passes: {}, paidTxs: [OLD_TX], paidProofs: [OLD_TX, OLD_FP] };
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify(v1));

  let shop = await startShop(dir);
  try {
    // Migration: the v1 arrays are in the ledger and a v1 backup exists.
    assert.match(ledgerText(dir), new RegExp(OLD_TX));
    assert.match(ledgerText(dir), new RegExp(OLD_FP));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'night-book.json.v1-pre-ledger.bak'), 'utf8')), v1);
    // An old tx is still refused as a replay.
    const replayOld = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'x-payment-tx': OLD_TX } });
    assert.equal(replayOld.status, 409);

    const stateBefore = await (await fetch(`${shop.base}/api/state`)).json();
    const receiptsBefore = stateBefore.revenue.ledger.receipts;
    const verifyBefore = await (await fetch(`${shop.base}/api/verify`)).json();

    // A normal sale books: one PAYMENT row, one ledger line, v2 book.
    fac.mode = 'ok';
    const header = paymentHeader();
    const settlesBefore = fac.settles;
    const sale = await paid(shop.base, header);
    assert.equal(sale.status, 200);
    assert.equal(fac.settles - settlesBefore, 1);
    assert.equal(paymentRows(dir), 1);
    assert.ok(ledgerText(dir).includes(fac.lastTx.toLowerCase()), 'the settled tx is in the paid ledger');
    const bookV2 = JSON.parse(fs.readFileSync(path.join(dir, 'night-book.json'), 'utf8'));
    assert.equal(bookV2.version, 2);
    assert.equal('paidTxs' in bookV2, false);
    assert.equal('paidProofs' in bookV2, false);
    assert.equal(bookV2.paidLedger.file, 'night-book.paid.jsonl');
    assert.equal(bookV2.paidLedger.txs, 2);

    // Read paths see the append at once (cache extended on append).
    const stateAfter = await (await fetch(`${shop.base}/api/state`)).json();
    assert.equal(stateAfter.revenue.ledger.receipts, receiptsBefore + 1);
    const verifyAfter = await (await fetch(`${shop.base}/api/verify`)).json();
    assert.equal(verifyAfter.valid, true);
    assert.ok(verifyAfter.count > verifyBefore.count);
    const onDisk = fs.readFileSync(path.join(dir, 'night-chain.jsonl'), 'utf8').split('\n').filter(Boolean);
    assert.equal(verifyAfter.count, onDisk.length);
    assert.equal(verifyAfter.head, JSON.parse(onDisk.at(-1)).receiptHash);

    // Same payload again in this process: replay.
    assert.equal((await paid(shop.base, header)).status, 409);

    // FB-2: success:true without a tx books nothing and grants nothing.
    fac.mode = 'no-tx';
    const ledgerBeforeNoTx = ledgerText(dir);
    const s1 = fac.settles;
    const noTx = await paid(shop.base, paymentHeader());
    assert.equal(noTx.status, 402);
    assert.match(JSON.stringify(await noTx.json()), new RegExp(SETTLEMENT_PENDING));
    assert.equal(fac.settles - s1, 1, 'no retry, no failover');
    assert.equal(paymentRows(dir), 1);
    assert.equal(ledgerText(dir), ledgerBeforeNoTx);

    // settlement_pending: pending, not granted, not retried.
    fac.mode = 'pending';
    const s2 = fac.settles;
    const pend = await paid(shop.base, paymentHeader());
    assert.equal(pend.status, 402);
    assert.match(JSON.stringify(await pend.json()), new RegExp(SETTLEMENT_PENDING));
    assert.equal(fac.settles - s2, 1);
    assert.equal(paymentRows(dir), 1);
    assert.equal(ledgerText(dir), ledgerBeforeNoTx);

    // Restart: the Sets come back from the ledger; both replays still refused.
    await shop.stop();
    shop = await startShop(dir);
    fac.mode = 'ok';
    const s3 = fac.settles;
    assert.equal((await paid(shop.base, header)).status, 409, 'payload fingerprint survives restart');
    assert.equal(fac.settles - s3, 0, 'a replay never reaches the facilitator');
    const replayOld2 = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'x-payment-tx': OLD_TX } });
    assert.equal(replayOld2.status, 409);
  } finally {
    await shop.stop().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a version-2 book whose paid ledger is missing refuses to start (replay protection never silently lost)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-throughput-'));
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify({ version: 2, passes: {}, paidLedger: { file: 'night-book.paid.jsonl', txs: 3, proofs: 6 } }));
  await assert.rejects(startShop(dir), /server did not start: .*paid ledger missing/s);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a torn ledger line from a crash does not stop the shop from starting', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-throughput-'));
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify({ version: 2, passes: {}, paidLedger: { file: 'night-book.paid.jsonl', txs: 1, proofs: 1 } }));
  fs.writeFileSync(ledgerFile(dir), `${JSON.stringify({ t: [OLD_TX], p: [OLD_TX] })}\n{"t":["0xtorn`);
  const shop = await startShop(dir);
  try {
    const replay = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'x-payment-tx': OLD_TX } });
    assert.equal(replay.status, 409);
    assert.ok(fs.readFileSync(ledgerFile(dir), 'utf8').endsWith('\n'));
  } finally {
    await shop.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Research B1 / Auditor F1029-3: fail closed on a ledger that lost entries ----

async function bootRefusal(ledgerBytes, bookExtra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-throughput-'));
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify({ version: 2, passes: {}, paidLedger: { file: 'night-book.paid.jsonl', txs: 1, proofs: 2 }, ...bookExtra }));
  fs.writeFileSync(ledgerFile(dir), ledgerBytes);
  const before = fac.settles;
  try {
    await assert.rejects(startShop(dir), /server did not start: .*paid ledger (short|corrupt)/s);
    assert.equal(fac.settles, before, 'no settle ran');
    assert.equal(paymentRows(dir), 0, 'no PAYMENT row: nothing was double-booked');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('B1: a 0-byte ledger with a v2 book expecting a tx refuses to start', async () => {
  await bootRefusal('');
});

test('B1: a NUL-filled ledger refuses to start', async () => {
  await bootRefusal(Buffer.alloc(4096, 0));
});

test('B1/F1029-3: a ledger with a malformed line in the middle refuses to start (even when the counts add up)', async () => {
  const good = (c) => `${JSON.stringify({ t: [`0x${c.repeat(64)}`], p: [`0x${c.repeat(64)}`] })}\n`;
  await bootRefusal(`${good('1')}{"t":["0xbroken\n${good('2')}`, { paidLedger: { file: 'night-book.paid.jsonl', txs: 2, proofs: 2 } });
});

test('B1: a ledger holding fewer txs than the book recorded refuses to start', async () => {
  const one = `${JSON.stringify({ t: [OLD_TX], p: [OLD_TX, OLD_FP] })}\n`;
  await bootRefusal(one, { paidLedger: { file: 'night-book.paid.jsonl', txs: 2, proofs: 3 } });
});

test('a replay of a booked tx is still refused after boot on a ledger whose counts match', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-throughput-'));
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify({ version: 2, passes: {}, paidLedger: { file: 'night-book.paid.jsonl', txs: 1, proofs: 2 } }));
  fs.writeFileSync(ledgerFile(dir), `${JSON.stringify({ t: [OLD_TX], p: [OLD_TX, OLD_FP] })}\n`);
  const shop = await startShop(dir);
  try {
    assert.equal((await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'x-payment-tx': OLD_TX } })).status, 409);
  } finally {
    await shop.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Auditor F1029-2 and Research B3 through the real /api/verify ----

test('F1029-2: /api/verify does a direct verification: a same-size earlier-row edit after a sale reports invalid', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-throughput-'));
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify({ version: 1, passes: {} }));
  const shop = await startShop(dir);
  try {
    fac.mode = 'ok';
    assert.equal((await paid(shop.base, paymentHeader())).status, 200);
    assert.equal((await (await fetch(`${shop.base}/api/verify`)).json()).valid, true);
    const chainFile = path.join(dir, 'night-chain.jsonl');
    const st = fs.statSync(chainFile);
    const text = fs.readFileSync(chainFile, 'utf8');
    const first = text.split('\n')[0];
    const flipped = first.replace(/"receiptHash":"(.)/, (m, c) => `"receiptHash":"${c === '0' ? '1' : '0'}`);
    assert.equal(flipped.length, first.length);
    fs.writeFileSync(chainFile, text.replace(first, flipped));
    fs.utimesSync(chainFile, st.atime, st.mtime);
    const v = await (await fetch(`${shop.base}/api/verify`)).json();
    assert.equal(v.valid, false);
    const health = await (await fetch(`${shop.base}/api/health`)).json();
    assert.equal(health.chainVerified, false);
    assert.equal(health.paused, true);
  } finally {
    await shop.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B3: when the chain cannot be read, /api/verify answers 503 valid:false and does not touch chainVerified', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-throughput-'));
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify({ version: 1, passes: {} }));
  const shop = await startShop(dir);
  const chainFile = path.join(dir, 'night-chain.jsonl');
  try {
    assert.equal((await (await fetch(`${shop.base}/api/verify`)).json()).valid, true);
    fs.renameSync(chainFile, `${chainFile}.away`);
    fs.mkdirSync(chainFile); // stat succeeds, read fails (EISDIR): the same shape as EBUSY/EACCES
    const r = await fetch(`${shop.base}/api/verify`);
    assert.equal(r.status, 503);
    const body = await r.json();
    assert.equal(body.valid, false);
    assert.equal((await (await fetch(`${shop.base}/api/health`)).json()).chainVerified, true, 'unchanged, not flipped by the failed read');
    const state = await fetch(`${shop.base}/api/state`);
    assert.equal(state.status, 200);
    assert.equal((await state.json()).revenue.ledger.verified, false, '/api/state reports the ledger summary as unverified, not as an empty valid chain');
  } finally {
    fs.rmdirSync(chainFile);
    await shop.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
