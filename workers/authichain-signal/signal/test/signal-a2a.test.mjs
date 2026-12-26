// A2A 1.0 REST message:send at POST /offer/message:send (loopback only).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  A2A_MAX_BODY_BYTES,
  A2A_MESSAGE_SEND_PATH,
  a2aInfoText,
  a2aSendMessageResponse,
  isA2aMessageSendPath,
} from '../src/signal-a2a.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

async function startShop() {
  const rpc = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let msg = {};
      try { msg = JSON.parse(body); } catch {}
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: '0x0' }));
    });
  });
  const fac = await listen((req, res) => {
    res.statusCode = 500;
    res.end('{}');
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-a2a-send-'));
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
    PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
  };
  const child = spawn(process.execPath, [path.resolve(ROOT, 'src/server.mjs')], { cwd: dir, env, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${base}/api/state`);
      if (r.ok) {
        return {
          base,
          stop() {
            child.kill('SIGKILL');
            rpc.close();
            fac.close();
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
          },
        };
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill('SIGKILL');
  rpc.close();
  fac.close();
  throw new Error('server did not start');
}

function probeBody(contextId) {
  const message = {
    messageId: 'probe-1',
    role: 'ROLE_USER',
    parts: [{ text: 'Hello, what can you do?' }],
  };
  if (contextId !== undefined) message.contextId = contextId;
  return JSON.stringify({ message, configuration: {} });
}

function assertNoPaidDataOrPrices(text) {
  assert.doesNotMatch(text, /WATCH|\$[A-Z]{2,}|0x[0-9a-fA-F]{40}/, 'no WATCH, token symbol, or address data');
  assert.doesNotMatch(text, /\b\d+(\.\d+)?\s*USDC\b|\b\d{4,}\s*atomic\b|\$\d/i, 'no hard-coded prices');
  assert.doesNotMatch(text, /"(tape|rows|candidates|live|alpha|passes)"\s*:/, 'no tape payload');
}

test('unit: path match, response shape, contextId rules, fixed text', () => {
  assert.equal(A2A_MESSAGE_SEND_PATH, '/offer/message:send');
  assert.equal(isA2aMessageSendPath('/offer/message:send'), true);
  assert.equal(isA2aMessageSendPath('/offer'), false);
  assert.equal(isA2aMessageSendPath('/api/x402/offer/message:send'), false);

  const kept = a2aSendMessageResponse({ message: { contextId: 'ctx-abc' } }, 'https://example.test/');
  assert.match(kept.message.messageId, UUID_RE);
  assert.equal(kept.message.contextId, 'ctx-abc');
  assert.equal(kept.message.role, 'ROLE_AGENT');
  assert.equal(kept.message.parts[0].text, a2aInfoText('https://example.test'));
  assert.match(kept.message.parts[0].text, /GET https:\/\/example\.test\/api\/x402\/signal/);

  for (const bad of [undefined, '', 42, 'x'.repeat(129), { a: 1 }]) {
    const fresh = a2aSendMessageResponse({ message: { contextId: bad } });
    assert.match(fresh.message.contextId, UUID_RE);
  }
  const a = a2aSendMessageResponse({});
  const b = a2aSendMessageResponse({});
  assert.notEqual(a.message.messageId, b.message.messageId);
  assertNoPaidDataOrPrices(a.message.parts[0].text);
});

test('HTTP: POST /offer/message:send returns an A2A 1.0 SendMessageResponse; /offer unchanged', async (t) => {
  const shop = await startShop();
  t.after(() => shop.stop());
  assert.ok(shop.base.startsWith('http://127.0.0.1:'));

  const offerBefore = await fetch(`${shop.base}/offer`);
  const offerBeforeText = await offerBefore.text();
  assert.equal(offerBefore.status, 200);

  const card = await (await fetch(`${shop.base}/.well-known/agent-card.json`)).json();
  assert.equal(card.supportedInterfaces[0].url, `${shop.base}/offer`);
  assert.equal(card.supportedInterfaces[0].protocolBinding, 'HTTP+JSON');

  const res = await fetch(`${shop.base}/offer/message:send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'a2a-version': '1.0' },
    body: probeBody('ctx-from-client'),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /^application\/json/);
  const body = await res.json();
  assert.deepEqual(Object.keys(body), ['message']);
  assert.match(body.message.messageId, UUID_RE);
  assert.equal(body.message.contextId, 'ctx-from-client');
  assert.equal(body.message.role, 'ROLE_AGENT');
  assert.equal(typeof body.message.parts[0].text, 'string');
  assert.match(body.message.parts[0].text, /free and read-only/);
  assert.match(body.message.parts[0].text, new RegExp(`GET ${shop.base.replace(/[.]/g, '\\.')}\\/api\\/x402\\/signal returns HTTP 402`));
  assertNoPaidDataOrPrices(JSON.stringify(body));

  const fresh = await (await fetch(`${shop.base}/offer/message:send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: probeBody(),
  })).json();
  assert.match(fresh.message.contextId, UUID_RE);

  const offerAfter = await fetch(`${shop.base}/offer`);
  assert.equal(offerAfter.status, 200);
  assert.equal(await offerAfter.text(), offerBeforeText);
  const offerJson = JSON.parse(offerBeforeText);
  assert.equal(typeof offerJson.product, 'string');
  assert.equal(offerJson.message, undefined);
});

test('HTTP: bad JSON, non-object JSON, and oversized body return 400 with object-shaped error', async (t) => {
  const shop = await startShop();
  t.after(() => shop.stop());
  for (const bad of ['{not json', '', '[1,2]', '"str"', 'null']) {
    const res = await fetch(`${shop.base}/offer/message:send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: bad,
    });
    assert.equal(res.status, 400, `body ${JSON.stringify(bad)}`);
    const body = await res.json();
    assert.equal(typeof body.error, 'object');
    assert.equal(body.error.code, 400);
    assert.equal(body.error.status, 'INVALID_ARGUMENT');
  }
  const big = JSON.stringify({ message: { parts: [{ text: 'x'.repeat(A2A_MAX_BODY_BYTES + 10) }] } });
  const res = await fetch(`${shop.base}/offer/message:send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: big,
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(typeof body.error, 'object');
  assert.equal(body.error.code, 400);
});

test('HTTP: non-POST methods on /offer/message:send return 405, Allow: POST, object-shaped error', async (t) => {
  const shop = await startShop();
  t.after(() => shop.stop());
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const res = await fetch(`${shop.base}/offer/message:send`, { method });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get('allow'), 'POST', method);
    const body = await res.json();
    assert.equal(typeof body.error, 'object');
    assert.equal(body.error.code, 405);
    assert.equal(body.error.status, 'UNIMPLEMENTED');
  }
});
