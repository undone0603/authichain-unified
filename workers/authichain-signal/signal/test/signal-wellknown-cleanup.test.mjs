// Dec 11 signal.authichain.com cleanups (Zac t420u): agent-card skill text drops
// the fixed "0.01 USDC" wording, the card lists /api/x402/token-verdict, and
// /favicon.ico (PR #28) stays 200 image/x-icon. Metadata only; no amount changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG_LIVE_QUOTE_NOTE } from '../src/x402.mjs';
import { AGENT_CARD_PATHS, signalAgentCard } from '../src/signal-agent-card.mjs';
import {
  TOKEN_VERDICT_AMOUNT,
  TOKEN_VERDICT_DESCRIPTION,
  TOKEN_VERDICT_PATH,
  TOKEN_VERDICT_PRICE,
  TOKEN_VERDICT_QUERY_SCHEMA,
  TOKEN_VERDICT_SKU,
} from '../src/token-verdict.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const base = 'https://signal.authichain.com';

const unsold = { usdcIn: { discovery: 0, alpha: 0, pass: 0 }, payers: {} };
const sold = { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payers: {} };
const states = [
  { name: 'pass unsold, no WATCH', hasSetup: false, revenue: unsold, passActive: false, stale: false },
  { name: 'pass unsold, pass active', hasSetup: false, revenue: unsold, passActive: true, stale: false },
  { name: 'pass sold, WATCH live', hasSetup: true, revenue: sold, passActive: false, stale: false },
  { name: 'pass sold, idle', hasSetup: false, revenue: sold, passActive: false, stale: false },
  { name: 'stale tape', hasSetup: false, revenue: sold, passActive: false, stale: true },
];

for (const state of states) {
  test(`agent card skill descriptions carry no fixed "0.01 USDC" and point at the live 402 (${state.name})`, () => {
    const card = signalAgentCard({ publicUrl: base, ...state });
    for (const skill of card.skills) {
      assert.equal(skill.description.includes('0.01 USDC'), false, `${skill.id}: ${skill.description}`);
      assert.equal(/\b\d+ atomic\b/.test(skill.description), false, `${skill.id}: ${skill.description}`);
      if (skill.id !== 'token-verdict') {
        assert.ok(skill.description.includes(CATALOG_LIVE_QUOTE_NOTE), skill.description);
        assert.equal(/\d\.\d\d USDC/.test(skill.description), false, `${skill.id}: ${skill.description}`);
      }
    }
    assert.equal(JSON.stringify(card.skills).includes('0.01 USDC'), false);
  });

  test(`agent card lists /api/x402/token-verdict with the route's own description and schema (${state.name})`, () => {
    const card = signalAgentCard({ publicUrl: base, ...state });
    const resources = card.capabilities.extensions[0].params.resources;
    const row = resources.find((r) => r.path === TOKEN_VERDICT_PATH);
    const skill = card.skills.find((s) => s.id === 'token-verdict');
    if (state.stale) {
      assert.equal(row, undefined, 'stale tape: verdict route answers 503, not listed');
      assert.equal(skill, undefined);
      return;
    }
    assert.ok(row, 'token-verdict resource row');
    assert.equal(row.url, `${base}${TOKEN_VERDICT_PATH}`);
    assert.equal(row.sku, TOKEN_VERDICT_SKU);
    assert.equal(row.amount, String(TOKEN_VERDICT_AMOUNT));
    assert.equal(row.amount, '50000');
    assert.equal(row.price, TOKEN_VERDICT_PRICE);
    assert.deepEqual(row.queryParams, TOKEN_VERDICT_QUERY_SCHEMA);
    assert.ok(skill, 'token-verdict skill');
    assert.ok(skill.description.startsWith(TOKEN_VERDICT_DESCRIPTION), skill.description);
    assert.ok(skill.description.includes(`${base}${TOKEN_VERDICT_PATH}?token=`));
    assert.equal(skill.description.includes('0.01'), false);
    assert.ok(skill.examples.some((e) => e.includes(TOKEN_VERDICT_PATH)));
  });
}

test('agent card structured tape amounts are unchanged by the wording cleanup', () => {
  const card = signalAgentCard({ publicUrl: base, hasSetup: false, revenue: sold, passActive: false, stale: false });
  const rows = Object.fromEntries(card.capabilities.extensions[0].params.resources.map((r) => [r.path, r]));
  assert.deepEqual([rows['/api/x402/signal'].amount, rows['/api/x402/signal'].price, rows['/api/x402/signal'].sku], ['10000', '0.01', 'discovery']);
  assert.deepEqual([rows['/api/x402/discovery'].amount, rows['/api/x402/discovery'].price], ['10000', '0.01']);
  assert.deepEqual([rows['/api/x402/pass'].amount, rows['/api/x402/pass'].price], ['100000', '0.10']);
});

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// Same loopback setup as test/signal-a2a-mcp.test.mjs: fake RPC/facilitator, STALE_TAPE_HOURS=0.
async function startShop() {
  const rpc = await listen((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0' }));
    });
  });
  const fac = await listen((req, res) => { req.resume(); res.statusCode = 500; res.end('{}'); });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-wk-cleanup-'));
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify({}));
  const probe = await listen(() => {});
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const env = {
    PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, PORT: String(port), HOST: '127.0.0.1',
    BASE_RPC_URL: `http://127.0.0.1:${rpc.address().port}`,
    X402_FACILITATOR_URL: `http://127.0.0.1:${fac.address().port}`,
    X402_RECEIVER: '0x1111111111111111111111111111111111111111',
    PAYAI_ENV_FILE: path.join(dir, 'none.env'),
    LM_STUDIO_URL: 'http://127.0.0.1:9',
    CDP_API_KEY_ID: '', CDP_API_KEY_SECRET: '',
    CHAIN_FILE: path.join(dir, 'night-chain.jsonl'),
    BOOK_FILE: path.join(dir, 'night-book.json'),
    LOG_FILE: path.join(dir, 'log.txt'),
    STALE_TAPE_HOURS: '0',
  };
  const child = spawn(process.execPath, ['--import', path.join(ROOT, 'test/fixtures/loopback-only.mjs'), path.join(ROOT, 'src/server.mjs')], { cwd: dir, env, stdio: 'ignore' });
  const shopBase = `http://127.0.0.1:${port}`;
  const stop = () => {
    child.kill('SIGKILL');
    rpc.close();
    fac.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  };
  for (let i = 0; i < 100; i += 1) {
    try {
      const res = await fetch(`${shopBase}/api/state`);
      if (res.ok) return { base: shopBase, stop };
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  stop();
  throw new Error('shop did not start');
}

test('HTTP: agent-card.json and agent.json are identical, list token-verdict, and show no "0.01 USDC"; favicon 200', async (t) => {
  const shop = await startShop();
  t.after(() => shop.stop());
  assert.ok(shop.base.startsWith('http://127.0.0.1:'));
  const bodies = [];
  for (const p of AGENT_CARD_PATHS) {
    const res = await fetch(`${shop.base}${p}`);
    assert.equal(res.status, 200, p);
    bodies.push(await res.text());
  }
  assert.equal(bodies[0], bodies[1], 'agent.json mirrors agent-card.json');
  const card = JSON.parse(bodies[0]);
  for (const skill of card.skills) assert.equal(skill.description.includes('0.01 USDC'), false, skill.description);
  const verdict402 = await fetch(`${shop.base}${TOKEN_VERDICT_PATH}`);
  assert.equal(verdict402.status, 402);
  const doc = await verdict402.json();
  const row = card.capabilities.extensions[0].params.resources.find((r) => r.path === TOKEN_VERDICT_PATH);
  assert.ok(row, 'card lists token-verdict');
  assert.equal(row.amount, String(doc.accepts[0].amount), 'card verdict amount equals the live 402');
  const skill = card.skills.find((s) => s.id === 'token-verdict');
  assert.ok(skill.description.startsWith(doc.resource.description), 'card verdict description equals the live 402 description');
  const fav = await fetch(`${shop.base}/favicon.ico`);
  assert.equal(fav.status, 200);
  assert.equal(fav.headers.get('content-type'), 'image/x-icon');
});
