// Parity: the same Signal server answered through the Worker runtime
// (VirtualFs + Fetch adapter) must return what the PC's Node process returns,
// route for route: status, headers, and body bytes. Both boot from the same
// state files and talk to the same loopback mock RPC and facilitator.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLAIM, baseEnv, loopbackOnlyFetch, mockFacilitator, mockRpc, seedFiles, startNodeServer, startWorkerApp,
} from './helpers.mjs';

loopbackOnlyFetch();

const TOKEN = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
// Headers Node adds on its own socket and the Worker platform sets itself.
const TRANSPORT = new Set(['date', 'connection', 'keep-alive', 'content-length', 'transfer-encoding']);
// Routes whose bodies carry this process's own clock or boot receipt.
const VOLATILE = new Set(['/api/x402/health', '/api/verify', '/api/state', '/api/dpp/passport']);
// Routes whose bodies carry a fresh random nonce per request.
const RANDOM = new Set(['/api/x402/pass-challenge']);

function withoutNonce(buf) {
  const doc = JSON.parse(buf.toString('utf8'));
  delete doc.nonce;
  delete doc.message;
  return doc;
}

const ROUTES = [
  ['GET', '/api/x402/discovery'],
  ['GET', '/api/x402/signal'],
  ['GET', '/api/x402/pass'],
  ['GET', `/api/x402/token-verdict?token=${TOKEN}`],
  ['GET', '/api/x402/token-verdict'],
  ['HEAD', '/api/x402/signal'],
  ['GET', '/openapi.json'],
  ['GET', '/.well-known/x402'],
  ['GET', '/.well-known/x402.json'],
  ['GET', '/.well-known/agent.json'],
  ['GET', '/.well-known/agent-card.json'],
  ['GET', '/llms.txt'],
  ['GET', '/offer'],
  ['GET', '/api/health'],
  ['GET', '/server.json'],
  ['GET', '/signal'],
  ['GET', '/discovery?x=1'],
  ['POST', '/pass'],
  ['GET', '/robots.txt'],
  ['GET', '/sitemap.xml'],
  ['GET', '/favicon.ico'],
  ['GET', '/does-not-exist'],
  ['GET', '/'],
  ['GET', '/api/x402/pass-challenge?payer=0x2222222222222222222222222222222222222222&resource=/api/x402/signal'],
  ['POST', '/api/toggle'],
  ['POST', '/api/x402/public-url'],
  ['GET', '/.well-known/402index-verify.txt'],
  ['GET', '/.well-known/agent-discovery-board.txt'],
  ['GET', '/api/x402/ops'],
  ['GET', '/api/dpp/passport?id=0x0000000000000000000000000000000000000001'],
];

function cleanHeaders(h) {
  return Object.fromEntries(Object.entries(h).filter(([k]) => !TRANSPORT.has(k)).sort(([a], [b]) => a.localeCompare(b)));
}

for (const [label, seed, extraEnv] of [
  ['fresh book, stale tape (sales paused)', {}, {}],
  ['fresh book, stale guard off (402 quotes)', {}, { STALE_TAPE_HOURS: '0' }],
  ['pass sold earlier (flat 0.01 quote)', {
    book: { revenue: { payments: 1, usdcIn: { pass: 100000 }, lastSku: 'pass', payerCount: 1 } },
  }, { STALE_TAPE_HOURS: '0' }],
  ['PC claim files imported (verification files, agentToolsVerify, ops treasury)', {
    book: { revenue: { payments: 1, usdcIn: { pass: 100000 }, lastSku: 'pass', payerCount: 1 } },
    claims: {
      [CLAIM('402index-claim.json')]: JSON.stringify({ verification_hash: 'ab'.repeat(32) }),
      [CLAIM('sarnai-claim.json')]: JSON.stringify({ token: `adb-${'f6'.repeat(20)}` }),
      [CLAIM('agent-tools-claim.json')]: JSON.stringify({ claim_token: 'agent-tools-verify-test-token' }),
      [CLAIM('agentz-flywheel.json')]: JSON.stringify({ treasury: { usdc: 1.23 }, housePayer: { usdc: 0.5 }, capitalDeployedUsdc: 0 }),
    },
  }, { STALE_TAPE_HOURS: '0' }],
]) {
  test(`parity: ${label}`, async () => {
    const rpc = await mockRpc();
    const fac = await mockFacilitator();
    const env = { ...baseEnv({ rpcPort: rpc.address().port, facPort: fac.server.address().port, dir: '/nonexistent' }), ...extraEnv };
    const files = seedFiles(seed);
    const node = await startNodeServer({ env, files });
    const worker = await startWorkerApp({ env, files });
    try {
      for (const [method, path] of ROUTES) {
        const a = await node.request(path, { method });
        const b = await worker.request(path, { method });
        const where = `${method} ${path}`;
        assert.equal(b.status, a.status, `${where}: status`);
        assert.deepEqual(cleanHeaders(b.headers), cleanHeaders(a.headers), `${where}: headers`);
        const bare = path.split('?')[0];
        if (RANDOM.has(bare)) assert.deepEqual(withoutNonce(b.body), withoutNonce(a.body), `${where}: body`);
        else if (!VOLATILE.has(bare)) assert.ok(b.body.equals(a.body), `${where}: body differs\nnode:   ${a.body.toString('utf8').slice(0, 300)}\nworker: ${b.body.toString('utf8').slice(0, 300)}`);
      }
      // Volatile bodies: same shape and the same money fields.
      for (const path of ['/api/x402/health', '/api/state']) {
        const a = JSON.parse((await node.request(path)).body);
        const b = JSON.parse((await worker.request(path)).body);
        assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort(), `${path}: keys`);
        for (const k of ['payTo', 'amount', 'open', 'next', 'revenue', 'passActive', 'charge', 'version', 'mode']) {
          if (k in a) assert.deepEqual(b[k], a[k], `${path}: ${k}`);
        }
      }
      if (seed.claims) {
        const idx = await worker.request('/.well-known/402index-verify.txt');
        assert.equal(idx.status, 200);
        assert.equal(idx.body.toString(), `${'ab'.repeat(32)}\n`);
        const board = await worker.request('/.well-known/agent-discovery-board.txt');
        assert.equal(board.status, 200);
        const disc = JSON.parse((await worker.request('/api/x402/discovery')).body);
        assert.equal(disc.agentToolsVerify, 'agent-tools-verify-test-token');
const discRes = await worker.request('/api/x402/discovery');
const prohibited = new Set(['till', 'live', 'tape', 'portfolioId', 'usdcAccountId', 'action']);
const findProhibited = (val, p = '$') => {
if (Array.isArray(val)) return val.flatMap((v, i) => findProhibited(v, `${p}[${i}]`));
if (!val || typeof val !== 'object') return [];
return Object.entries(val).flatMap(([k, v]) => [
...(prohibited.has(k) ? [`${p}.${k}`] : []),
...findProhibited(v, `${p}.${k}`),
]);
};
assert.equal(discRes.status, 402);
assert.deepEqual(findProhibited(disc), []);
const prHeader = JSON.parse(Buffer.from(discRes.headers['payment-required'], 'base64').toString('utf8'));
assert.deepEqual(findProhibited(prHeader), []);
assert.equal(disc.extensions?.bazaar?.info?.output?.example?.repeat?.pay, '/api/x402/discovery');
        const sigRes = await worker.request('/api/x402/signal');
        const sig = JSON.parse(sigRes.body);
        assert.equal(sigRes.status, 402);
        assert.deepEqual(findProhibited(sig), []);
        const sigPrHeader = JSON.parse(Buffer.from(sigRes.headers['payment-required'], 'base64').toString('utf8'));
        assert.deepEqual(findProhibited(sigPrHeader), []);
      }
      const va = JSON.parse((await node.request('/api/verify')).body);
      const vb = JSON.parse((await worker.request('/api/verify')).body);
      assert.equal(vb.valid, va.valid);
      assert.equal(vb.count, va.count);
    } finally {
      node.stop();
      worker.restoreEnv();
      rpc.close();
      fac.server.close();
    }
  });
}
