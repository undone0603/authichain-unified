import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore, createWorker } from '../src/worker.mjs';
import { AGENTZ_RUNTIME_HOLD, RATE_LIMIT_MAX_REQUESTS } from '../src/safety.mjs';

const BASE = 'https://board.authichain.com';
const FORBIDDEN_TRIGGER_WORDS = ['probe', 'recon', 'audit', 'scan', 'exploit', 'attack'];

function assertNoTriggerWords(text, label) {
  const lower = String(text).toLowerCase();
  for (const word of FORBIDDEN_TRIGGER_WORDS) {
    assert.equal(
      new RegExp(`\\b${word}\\b`, 'i').test(lower),
      false,
      `Unexpected trigger word "${word}" in ${label}`
    );
  }
}

test('GET and OPTIONS /.well-known/agent-hello returns Grade-A l0/1.0 with sanitized echo', async () => {
  const worker = createWorker(createMemoryStore());

  const preflight = await worker.fetch(
    new Request(`${BASE}/.well-known/agent-hello`, { method: 'OPTIONS' })
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

  const res = await worker.fetch(
    new Request(`${BASE}/.well-known/agent-hello?echo=<script>x</script>ok_123`)
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');

  const body = await res.json();
  assert.equal(body.hello, 'l0/1.0');
  assert.equal(body.mode, 'paid_x402');
  assert.equal(body.read_only, true);
  assert.equal(body.price_usd, 0.05);
  assert.equal(body.nonce_echo, 'ok_123');
  assert.equal(body.cors, true);
  assertNoTriggerWords(JSON.stringify(body), 'agent-hello');
});

test('GET /.well-known/agent-card.json returns valid A2A v1.0 card and offer ladder', async () => {
  const worker = createWorker(createMemoryStore());
  const res = await worker.fetch(new Request(`${BASE}/.well-known/agent-card.json`));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');

  const card = await res.json();
  assert.equal(card.specVersion, '1.0.0');
  assert.ok(Array.isArray(card.supportedInterfaces) && card.supportedInterfaces.length > 0);
  assert.ok(Array.isArray(card.skills) && card.skills.length >= 2);
  assert.equal(card.capabilities.extensions[0].params.bazaar.discoverable, true);
  assert.equal(card.dryRunEndpoint, `${BASE}/ingest?dry_run=true`);
  assertNoTriggerWords(JSON.stringify(card), 'agent-card.json');
});

test('GET /.well-known/x402, /offer, /llms.txt, and /openapi.json are discoverable and clean', async () => {
  const worker = createWorker(createMemoryStore());

  const x402Res = await worker.fetch(new Request(`${BASE}/.well-known/x402`));
  assert.equal(x402Res.status, 200);
  const x402 = await x402Res.json();
  assert.equal(x402.x402Version, 2);
  assert.equal(x402.pricePerCall.usd, 0.05);
  assert.equal(x402.extensions.bazaar.discoverable, true);
  assertNoTriggerWords(JSON.stringify(x402), '.well-known/x402');

  const offerRes = await worker.fetch(new Request(`${BASE}/offer`));
  assert.equal(offerRes.status, 200);
  const offer = await offerRes.json();
  assert.deepEqual(
    offer.tiers.map((t) => t.price_usd),
    [0, 0.05, 250, 1500]
  );
  assertNoTriggerWords(JSON.stringify(offer), '/offer');

  const llmsRes = await worker.fetch(new Request(`${BASE}/llms.txt`));
  assert.equal(llmsRes.status, 200);
  const llmsText = await llmsRes.text();
  assert.match(llmsText, /\$0 Dry-Run/);
  assert.match(llmsText, /\$0\.05/);
  assert.match(llmsText, /\$250/);
  assert.match(llmsText, /\$1,500/);
  assertNoTriggerWords(llmsText, '/llms.txt');

  const openApiRes = await worker.fetch(new Request(`${BASE}/openapi.json`));
  assert.equal(openApiRes.status, 200);
  const openApi = await openApiRes.json();
  assert.equal(openApi.openapi, '3.1.0');
  assert.ok(openApi.paths['/ingest']);
  assert.ok(openApi.paths['/a2a']);
  assertNoTriggerWords(JSON.stringify(openApi), '/openapi.json');
});

test('POST /ingest dry_run=true redacts PII/headers/tokens and performs zero storage writes', async () => {
  const store = createMemoryStore();
  const worker = createWorker(store);

  const res = await worker.fetch(
    new Request(`${BASE}/ingest?dry_run=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sender: 'alice@example.com',
        subject: 'A2A Pilot Quote',
        headers: {
          Received: 'from 10.0.0.1 by mail.internal',
          'DKIM-Signature': 'v=1; a=rsa-sha256;',
          Authorization: 'Bearer secret-token-value',
        },
        body: 'Contact bob@private.org or 555-123-4567. Token: sk-test1234567890abcdef1234\nReceived: internal hop\nInterested in a pilot integration.',
      }),
    })
  );

  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const data = await res.json();
  assert.equal(data.dry_run, true);
  assert.equal(data.storage, 'none');
  assert.equal(data.entry.sender, '[REDACTED_SENDER]@example.com');
  assert.equal(data.entry.headers_redacted.stripped_count, 3);
  assert.equal(data.entry.headers_redacted.retained_private_headers, false);
  assert.equal(data.entry.runtime_hold, true);
  assert.equal(data.entry.body_preview.includes('bob@private.org'), false);
  assert.equal(data.entry.body_preview.includes('555-123-4567'), false);
  assert.equal(data.entry.body_preview.includes('sk-test1234567890abcdef1234'), false);
  assert.equal(data.entry.body_preview.includes('internal hop'), false);

  const counts = await store.getCounts();
  assert.equal(counts.total, 0);
});

test('POST /a2a message/send respects dry_run, stores live draft, and preserves runtime hold', async () => {
  const store = createMemoryStore();
  const worker = createWorker(store);

  const dryRes = await worker.fetch(
    new Request(`${BASE}/a2a`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'rpc-dry-1',
        method: 'message/send',
        params: {
          dry_run: true,
          message: {
            sender: 'partner@acme.test',
            subject: 'Integration pilot',
            parts: [{ text: 'Requesting quote for multi-inbox A2A pilot.' }],
          },
        },
      }),
    })
  );
  assert.equal(dryRes.status, 200);
  const dryBody = await dryRes.json();
  assert.equal(dryBody.result.dry_run, true);
  assert.equal(dryBody.result.storage, 'none');
  assert.equal((await store.getCounts()).total, 0);

  const liveRes = await worker.fetch(
    new Request(`${BASE}/a2a`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'rpc-live-1',
        method: 'message/send',
        params: {
          proof: { signature: 'sig_valid_placeholder_0123456789' },
          message: {
            sender: 'partner@acme.test',
            subject: 'Integration pilot',
            parts: [{ text: 'Requesting quote for multi-inbox A2A pilot.' }],
          },
        },
      }),
    })
  );
  assert.equal(liveRes.status, 200);
  const liveBody = await liveRes.json();
  assert.equal(liveBody.result.dry_run, false);
  assert.equal(liveBody.result.a2a_state, 'submitted');
  assert.equal(liveBody.result.runtime_hold, AGENTZ_RUNTIME_HOLD);
  assert.equal((await store.getCounts()).total, 1);
});

test('POST /ingest enforces per-client rate limiting', async () => {
  const worker = createWorker(createMemoryStore());
  let lastStatus = 200;
  for (let i = 0; i < RATE_LIMIT_MAX_REQUESTS + 1; i += 1) {
    const res = await worker.fetch(
      new Request(`${BASE}/ingest?dry_run=true`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.7',
        },
        body: JSON.stringify({ body: `msg-${i}` }),
      })
    );
    lastStatus = res.status;
    if (res.status === 429) {
      assert.ok(res.headers.get('Retry-After'));
      break;
    }
  }
  assert.equal(lastStatus, 429);
});
