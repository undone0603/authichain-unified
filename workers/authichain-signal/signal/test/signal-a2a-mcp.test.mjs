// PR C: short-path redirects, A2A Agent Card, and Signal MCP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resourceLiveQuote, signalUrlQuote } from '../src/x402.mjs';
import {
  A2A_SPEC_VERSION,
  AGENT_CARD_PATHS,
  SIGNAL_AGENT_NAME,
  X402_A2A_EXTENSION_URI,
  offeredSignalQuotes,
  signalAgentCard,
} from '../src/signal-agent-card.mjs';
import { SHORT_PATH_MAP, shortPathRedirect } from '../src/signal-short-paths.mjs';
import {
  SIGNAL_MCP_NAME,
  SIGNAL_MCP_SERVER_JSON,
  bearerAccessAttempt,
  dispatchSignalMcp,
  extractPassProof,
  signalMcpTools,
} from '../src/signal-mcp.mjs';
import {
  PassChallengeStore,
  addressFromPrivateKey,
  encodePassProofHeader,
  signPersonalMessage,
} from '../src/pass-proof.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

test('short paths 301 on GET/HEAD and 308 otherwise, keeping the query string', () => {
  assert.deepEqual(shortPathRedirect('GET', '/signal', '?tx=1'), { status: 301, location: '/api/x402/signal?tx=1' });
  assert.deepEqual(shortPathRedirect('HEAD', '/discovery/', '?foo=bar'), { status: 301, location: '/api/x402/discovery?foo=bar' });
  assert.deepEqual(shortPathRedirect('POST', '/pass', '?x=1'), { status: 308, location: '/api/x402/pass?x=1' });
  assert.deepEqual(shortPathRedirect('PUT', '/signal', ''), { status: 308, location: '/api/x402/signal' });
  assert.equal(shortPathRedirect('GET', '/api/x402/signal', ''), null);
  assert.equal(shortPathRedirect('GET', '/offer', ''), null);
  assert.deepEqual(Object.values(SHORT_PATH_MAP).sort(), ['/api/x402/discovery', '/api/x402/pass', '/api/x402/signal']);
});

test('README and server.json do not recommend the short paths as payable URLs', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /\/api\/x402\/signal/);
  assert.match(readme, /redirect/);
  assert.doesNotMatch(readme, /GET \/signal(?![\w/])/);
  assert.equal(SIGNAL_MCP_SERVER_JSON.name, 'com.authichain/signal');
  assert.equal(SIGNAL_MCP_SERVER_JSON.remotes[0].url, 'https://signal.authichain.com/mcp');
  assert.ok(SIGNAL_MCP_SERVER_JSON.description.length <= 100);
  const committed = JSON.parse(fs.readFileSync(path.join(ROOT, 'server.json'), 'utf8'));
  assert.deepEqual(committed, SIGNAL_MCP_SERVER_JSON);
});

function assertAgentCardShape(card) {
  for (const field of ['name', 'description', 'supportedInterfaces', 'version', 'capabilities', 'defaultInputModes', 'defaultOutputModes', 'skills']) {
    assert.ok(card[field] != null, `missing ${field} (A2A ${A2A_SPEC_VERSION})`);
  }
  assert.equal(card.name, SIGNAL_AGENT_NAME);
  assert.ok(Array.isArray(card.supportedInterfaces) && card.supportedInterfaces.length >= 1);
  const iface = card.supportedInterfaces[0];
  assert.equal(typeof iface.url, 'string');
  assert.equal(iface.protocolBinding, 'HTTP+JSON');
  assert.equal(iface.protocolVersion, '1.0');
  assert.ok(Array.isArray(card.skills));
  assert.ok(Array.isArray(card.defaultInputModes) && card.defaultInputModes.length);
  assert.ok(Array.isArray(card.defaultOutputModes) && card.defaultOutputModes.length);
  const ext = card.capabilities.extensions.find((row) => row.uri === X402_A2A_EXTENSION_URI);
  assert.ok(ext, 'official x402 A2A extension URI must be declared');
  assert.equal(ext.required, true);
  assert.match(JSON.stringify(card), /Paper signal, not financial advice/);
  assert.doesNotMatch(JSON.stringify(card), /X-Payment-Tx/);
  assert.doesNotMatch(JSON.stringify(card), /https:\/\/signal\.authichain\.com\/(signal|discovery|pass)(?![\w/])/);
  for (const skill of card.skills) {
    for (const field of ['id', 'name', 'description', 'tags']) assert.ok(skill[field], `skill.${field}`);
  }
}

test('A2A card is spec-valid and skill amounts equal the live quote functions', () => {
  const states = [
    { hasSetup: false, revenue: { usdcIn: { discovery: 0, alpha: 0, pass: 0 }, payers: {} }, passActive: false, stale: false },
    { hasSetup: false, revenue: { usdcIn: { discovery: 10000, alpha: 0, pass: 100000 }, payers: {} }, passActive: true, stale: false },
    { hasSetup: true, revenue: { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payers: {} }, passActive: false, stale: false },
    { hasSetup: false, revenue: { usdcIn: { discovery: 0, alpha: 0, pass: 0 }, payers: {} }, passActive: false, stale: true },
  ];
  for (const state of states) {
    const card = signalAgentCard({ publicUrl: 'https://signal.authichain.com', ...state });
    assertAgentCardShape(card);
    const offered = offeredSignalQuotes(state);
    const resources = card.capabilities.extensions[0].params.resources;
    const expected = ['signal', 'discovery', 'pass'].filter((kind) => offered[kind]);
    // Dec 11 cleanup: the token-verdict skill/resource is listed unless the tape is stale.
    const verdictListed = state.stale ? 0 : 1;
    assert.equal(resources.length, expected.length + verdictListed, JSON.stringify({ state, expected }));
    assert.equal(card.skills.length, expected.length + verdictListed);
    for (const kind of expected) {
      const quote = kind === 'signal'
        ? signalUrlQuote({ hasSetup: state.hasSetup, revenue: state.revenue })
        : resourceLiveQuote({ kind, hasSetup: state.hasSetup, revenue: state.revenue });
      const row = resources.find((item) => item.path === quote.path || item.path.endsWith(`/${kind === 'signal' ? 'signal' : kind}`));
      assert.ok(row, `missing resource for ${kind}`);
      assert.equal(String(row.amount), String(quote.amount), `${kind} amount`);
      assert.equal(row.sku, quote.sku);
      const skill = card.skills.find((item) => item.description.includes(row.url));
      assert.ok(skill, `skill for ${kind}`);
      // Dec 11 cleanup: skill text no longer prints the amount; the structured row still equals the live quote.
      assert.equal(skill.description.includes(quote.amount), false, skill.description);
      assert.ok(skill.description.includes('The live 402 quotes the amount.'), skill.description);
    }
    if (!state.hasSetup) {
      assert.equal(card.skills.some((skill) => /\bWATCH\b/.test(skill.name) && !offered.signal), false);
    }
    if (state.passActive || state.stale) {
      assert.equal(resources.some((row) => row.path === '/api/x402/pass'), false);
    }
  }
});

test('MCP tools and tools/call 402 use the same live quote amounts', () => {
  const ctx = { publicUrl: 'https://signal.authichain.com', hasSetup: false, revenue: { usdcIn: { discovery: 0, alpha: 0, pass: 0 }, payers: {} }, passActive: false, stale: false };
  const tools = signalMcpTools(ctx);
  const signalQuote = signalUrlQuote({ hasSetup: false, revenue: ctx.revenue });
  const signalTool = tools.find((tool) => tool.name === 'get_signal');
  assert.equal(signalTool.annotations.amount, String(signalQuote.amount));
  assert.equal(signalTool.annotations.sku, signalQuote.sku);
  const listed = dispatchSignalMcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, ctx);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.result.tools[0].annotations.amount, tools[0].annotations.amount);
  const called = dispatchSignalMcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_signal', arguments: {} } }, ctx);
  assert.equal(called.status, 402);
  assert.equal(String(called.body.accepts[0].amount), String(signalQuote.amount));
  const init = dispatchSignalMcp({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2025-11-25' } }, ctx);
  assert.equal(init.body.result.serverInfo.name, SIGNAL_MCP_NAME);
});

test('MCP tools/call refuses a bearer tx hash and an unsigned from', () => {
  const ctx = { publicUrl: 'https://signal.authichain.com', hasSetup: false, revenue: { usdcIn: { discovery: 0, alpha: 0, pass: 100000 }, payers: {} }, passActive: false, stale: false };
  const tx = '0x2f7d90828e9b3631aa87f6ee374a206ca90c0069b66328ffb8c9128e991b5d0d';
  const byHeader = dispatchSignalMcp({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_discovery', arguments: {} },
  }, { ...ctx, headers: { 'x-payment-tx': tx } });
  assert.equal(byHeader.status, 402);
  const byArg = dispatchSignalMcp({
    jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_discovery', arguments: { tx } },
  }, ctx);
  assert.equal(byArg.status, 402);
  const unsigned = Buffer.from(JSON.stringify({
    x402Version: 2,
    scheme: 'exact',
    payload: { authorization: { from: '0x171d8021b98c53DCbB3c9C30CBbBeb1b01850fCA' } },
  })).toString('base64');
  const byFrom = dispatchSignalMcp({
    jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_discovery', arguments: {} },
  }, { ...ctx, headers: { 'payment-signature': unsigned } });
  assert.equal(byFrom.status, 402);
  assert.equal(bearerAccessAttempt({ headers: { 'x-payment-tx': tx } }).kind, 'tx');
  assert.equal(extractPassProof({ headers: {}, arguments: { tx } }), null);
});

test('MCP tools/call with a valid pass proof uses the store and does not grant unsigned access', () => {
  const key = '0x' + '00'.repeat(31) + '01';
  const payer = addressFromPrivateKey(key);
  const store = new PassChallengeStore({ ttlMs: 60_000 });
  const resource = 'https://signal.authichain.com/api/x402/discovery';
  const issued = store.issue({ payer, resource, hasPass: true });
  const signed = signPersonalMessage(key, issued.message);
  const proof = {
    payer, resource, nonce: issued.nonce, expiresAt: issued.expiresAt, signature: signed.signature,
  };
  let served = null;
  const ok = dispatchSignalMcp({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'get_discovery', arguments: { proof: encodePassProofHeader(proof) } },
  }, {
    publicUrl: 'https://signal.authichain.com',
    hasSetup: false,
    revenue: { usdcIn: { discovery: 0, alpha: 0, pass: 100000 }, payers: {} },
    passActive: true,
    stale: false,
    res: {},
    requestPassProof(header, resourceUrl) {
      const body = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
      const verified = store.verify(body);
      if (!verified.ok) return verified;
      return { ok: true, payer: verified.payer, pass: { until: Date.now() + 60_000, alphaCredits: 1 } };
    },
    serveVerifiedPass(res, args) { served = args; },
  });
  assert.equal(ok.written, true);
  assert.equal(served.payer, payer);
  const reused = dispatchSignalMcp({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'get_discovery', arguments: { proof: encodePassProofHeader(proof) } },
  }, {
    publicUrl: 'https://signal.authichain.com',
    hasSetup: false,
    revenue: { usdcIn: { discovery: 0, alpha: 0, pass: 100000 }, payers: {} },
    res: {},
    requestPassProof() { return { ok: false, reason: 'nonce already used' }; },
  });
  assert.equal(reused.status, 402);
});

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

async function startShop({ book, env: extraEnv } = {}) {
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-a2a-'));
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify(book || {}));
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
  if (typeof extraEnv === 'function') Object.assign(env, extraEnv(port));
  const child = spawn(process.execPath, [path.resolve(ROOT, 'src/server.mjs')], { cwd: dir, env, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${base}/api/state`);
      if (r.ok) {
        return {
          base, port, dir, child, rpc, fac,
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

test('HTTP: short paths redirect, A2A card and MCP amounts match the live 402', async (t) => {
  const shop = await startShop();
  t.after(() => shop.stop());
  for (const [short, dest] of Object.entries(SHORT_PATH_MAP)) {
    const redirected = await fetch(`${shop.base}${short}?keep=1`, { redirect: 'manual' });
    assert.equal(redirected.status, 301, short);
    assert.equal(redirected.headers.get('location'), `${dest}?keep=1`);
    const posted = await fetch(`${shop.base}${short}?keep=1`, { method: 'POST', redirect: 'manual' });
    assert.equal(posted.status, 308, `POST ${short}`);
    assert.equal(posted.headers.get('location'), `${dest}?keep=1`);
  }

  const signal402 = await fetch(`${shop.base}/api/x402/signal`);
  assert.equal(signal402.status, 402);
  const signalDoc = await signal402.json();
  const liveAmount = String(signalDoc.accepts[0].amount);

  for (const cardPath of AGENT_CARD_PATHS) {
    const res = await fetch(`${shop.base}${cardPath}`);
    assert.equal(res.status, 200, cardPath);
    const card = await res.json();
    assertAgentCardShape(card);
    const signalRow = card.capabilities.extensions[0].params.resources.find((row) => row.path === '/api/x402/signal');
    assert.equal(String(signalRow.amount), liveAmount);
  }

  const discovery402 = await fetch(`${shop.base}/api/x402/discovery`);
  const pass402 = await fetch(`${shop.base}/api/x402/pass`);
  const card = await (await fetch(`${shop.base}/.well-known/agent-card.json`)).json();
  const resources = Object.fromEntries(card.capabilities.extensions[0].params.resources.map((row) => [row.path, row]));
  if (discovery402.status === 402) {
    const doc = await discovery402.json();
    assert.equal(String(resources['/api/x402/discovery'].amount), String(doc.accepts[0].amount));
  } else {
    assert.equal(resources['/api/x402/discovery'], undefined);
  }
  if (pass402.status === 402) {
    const doc = await pass402.json();
    assert.equal(String(resources['/api/x402/pass'].amount), String(doc.accepts[0].amount));
  } else {
    assert.equal(resources['/api/x402/pass'], undefined);
  }

  const mcpInit = await fetch(`${shop.base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }),
  });
  assert.equal(mcpInit.status, 200);
  const initBody = await mcpInit.json();
  assert.equal(initBody.result.serverInfo.name, SIGNAL_MCP_NAME);

  const listed = await fetch(`${shop.base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  const listedBody = await listed.json();
  const signalTool = listedBody.result.tools.find((tool) => tool.name === 'get_signal');
  assert.equal(String(signalTool.annotations.amount), liveAmount);

  const called = await fetch(`${shop.base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_signal', arguments: {} } }),
  });
  assert.equal(called.status, 402);
  const calledDoc = await called.json();
  assert.equal(String(calledDoc.accepts[0].amount), liveAmount);

  const tx = '0x2f7d90828e9b3631aa87f6ee374a206ca90c0069b66328ffb8c9128e991b5d0d';
  const byTx = await fetch(`${shop.base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Payment-Tx': tx },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_signal', arguments: { tx } } }),
  });
  assert.equal(byTx.status, 402);

  const manifest = await fetch(`${shop.base}/server.json`);
  assert.equal(manifest.status, 200);
  assert.equal((await manifest.json()).name, 'com.authichain/signal');
});


test('F1005-1: /mcp passes the client IP, so a bad-proof flood from IP A does not lock out IP B', () => {
  const src = fs.readFileSync(path.resolve(ROOT, 'src/server.mjs'), 'utf8');
  assert.match(src, /requestPassProof: \(proofHeader, resourceUrl\) => requestPassProof\(proofHeader, resourceUrl, Date\.now\(\), clientIp\(req\)\)/);

  const key = '0x' + '00'.repeat(31) + '01';
  const payer = addressFromPrivateKey(key);
  const store = new PassChallengeStore({
    ttlMs: 60_000, maxPerPayer: 100, issueLimitPerPayer: 100, issueLimitPerIp: 100, issueLimitGlobal: 1000,
    verifyLimitPerPayer: 100, verifyLimitPerIp: 3,
  });
  const resource = 'https://signal.authichain.com/api/x402/discovery';
  // Same shape as server.mjs requestPassProof(proofHeader, resourceUrl, now, ip).
  const serverRequestPassProof = (header, _url, now, ip) => {
    const body = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    const verified = store.verify({ ...body, now, ip, passActive: true });
    if (!verified.ok) return verified;
    return { ok: true, payer: verified.payer, pass: { until: Date.now() + 60_000, alphaCredits: 1 } };
  };
  const call = (ip, proof) => {
    let served = null;
    const out = dispatchSignalMcp({
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'get_discovery', arguments: { proof: encodePassProofHeader(proof) } },
    }, {
      publicUrl: 'https://signal.authichain.com', hasSetup: false,
      revenue: { usdcIn: { discovery: 0, alpha: 0, pass: 100000 }, payers: {} },
      passActive: true, stale: false, res: {},
      requestPassProof: (h, u) => serverRequestPassProof(h, u, Date.now(), ip),
      serveVerifiedPass(res, args) { served = args; },
    });
    return { out, served };
  };
  const proofFor = (ip, good) => {
    const issued = store.issue({ payer, resource, hasPass: true, ip });
    assert.equal(issued.ok, true);
    const sig = good ? signPersonalMessage(key, issued.message).signature : '0x' + '11'.repeat(65);
    return { payer, resource, nonce: issued.nonce, expiresAt: issued.expiresAt, signature: sig };
  };
  for (let i = 0; i < 10; i += 1) {
    const bad = call('203.0.113.1', proofFor('203.0.113.1', false));
    assert.equal(bad.served, null);
    assert.equal(bad.out.status, 402);
  }
  const lockedA = call('203.0.113.1', proofFor('203.0.113.1', true));
  assert.equal(lockedA.served, null, 'IP A is still limited');
  const okB = call('198.51.100.2', proofFor('198.51.100.2', true));
  assert.equal(okB.out.written, true, 'IP B is not locked out');
  assert.equal(okB.served.payer, payer);
});

test('F27-1 route: 32 bad-signature /mcp proofs for holder V from 203.0.113.x do not lock V out from 192.0.2.55', { timeout: 30_000 }, async (t) => {
  const keyOf = (n) => '0x' + crypto.createHash('sha256').update('k' + n).digest('hex');
  const A = keyOf(1);
  const V = keyOf(2);
  const a = addressFromPrivateKey(A);
  const v = addressFromPrivateKey(V);
  const until = Date.now() + 3_600_000;
  const book = {
    version: 1,
    passes: {
      [a.toLowerCase()]: { until, alphaCredits: 1, proof: '0x' + 'ab'.repeat(32) },
      [v.toLowerCase()]: { until, alphaCredits: 1, proof: '0x' + 'cd'.repeat(32) },
    },
    paidTxs: [], paidProofs: [], latestAlphaSignal: null,
  };
  const shop = await startShop({ book, env: (port) => ({ PUBLIC_BASE_URL: `http://127.0.0.1:${port}`, AGENTZ_SCAN_DISABLED: '1' }) });
  t.after(() => shop.stop());
  const resource = `${shop.base}/api/x402/signal`;
  const challenge = async (payer, ip) => (await fetch(`${shop.base}/api/x402/pass-challenge?payer=${payer}&resource=${encodeURIComponent(resource)}`, { headers: { 'cf-connecting-ip': ip } })).json();
  const proofOf = (c, signature) => ({ payer: c.payer, resource: c.resource, nonce: c.nonce, expiresAt: c.expiresAt, signature });
  const mcp = async (proof, ip) => {
    const r = await fetch(`${shop.base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_signal', arguments: { proof: JSON.stringify(proof) } } }),
    });
    const j = await r.json().catch(() => null);
    return { status: r.status, sku: j?.sku ?? null };
  };
  const bad = '0x' + '11'.repeat(65);
  let flooded = 0;
  for (let i = 0; i < 32; i += 1) {
    const ip = `203.0.113.${1 + Math.floor(i / 4)}`;
    const ch = await challenge(v, ip);
    if (!ch.nonce) continue;
    const r = await mcp(proofOf(ch, bad), ip);
    assert.equal(r.status, 402);
    flooded += 1;
  }
  assert.ok(flooded >= 30, `flood reached verify ${flooded} times`);
  const c = await challenge(v, '192.0.2.55');
  assert.ok(c.nonce, 'victim challenge issued');
  const after = await mcp(proofOf(c, signPersonalMessage(V, c.message).signature), '192.0.2.55');
  assert.equal(after.status, 200);
  assert.equal(after.sku, 'pass');
});
