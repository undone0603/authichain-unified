import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENDPOINT, FREE_TOOLS, EXPECTED_SERVER_VERSION, run } from './free-record-smoke.mjs';

const tools = FREE_TOOLS.map(name => ({
  name, annotations: { readOnlyHint: true, destructiveHint: false },
}));
const reply = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});

function mock(overrides = {}) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, ...opts });
    assert.equal(url, ENDPOINT);
    if (opts.method === 'GET') return reply({
      endpoint: ENDPOINT,
      serverInfo: { name: 'authichain-free', version: overrides.serverVersion ?? EXPECTED_SERVER_VERSION },
      tools: overrides.discoveryTools ?? FREE_TOOLS,
    });
    const req = JSON.parse(opts.body);
    if (req.method === 'initialize') return reply({ jsonrpc: '2.0', id: overrides.wrongRpcId ? req.id + 100 : req.id, result: {
      protocolVersion: overrides.protocolVersion ?? '2025-06-18', serverInfo: { name: 'authichain-free', version: overrides.postServerVersion ?? EXPECTED_SERVER_VERSION },
    } });
    if (req.method === 'tools/list') {
      if (overrides.sseResponse) return new Response('event: message\ndata: {}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
      return reply({ jsonrpc: '2.0', id: req.id, result: {
      tools: overrides.listTools ?? tools,
    } });
    }
    if (req.method === 'tools/call') {
      if (overrides.paymentRequired) return reply({ error: 'payment required' }, 402);
      return reply({ jsonrpc: '2.0', id: req.id, result: {
        isError: overrides.toolError === true,
        content: [{ type: 'text', text: JSON.stringify(overrides.record ?? {
          source: 'published_example', demonstration: true, verdict: 'unverified',
          protocolVerdict: 'verified', anchorOnChain: false,
          limits: 'Signature only; does not inspect a physical product.',
        }) }],
      } });
    }
    throw new Error('Unexpected method');
  };
  return { fetchImpl, calls };
}


test('pins the six advertised discovery tools to the reviewed 1.5.0 catalog', async () => {
  const m = mock();
  await run({ fetchImpl: m.fetchImpl, log: () => {} });
  assert.equal(m.calls.length, 4); assert.equal(EXPECTED_SERVER_VERSION, '1.5.0'); assert.deepEqual(FREE_TOOLS, ['verify_attestation', 'verify_record', 'dpp_readiness_check', 'scan_living_qr', 'discover_agents', 'discover_live_intents']);
});

test('fails closed on an unreviewed server version before POST', async () => {
  const m = mock({ serverVersion: '1.6.0' });
  await assert.rejects(run({ fetchImpl: m.fetchImpl, log: () => {} }), /Unreviewed free MCP server version/);
  assert.equal(m.calls.length, 1);
});

test('fails before tools/call if POST tools/list differs from the pinned catalog', async () => {
  const m = mock({ listTools: tools.slice(1) });
  await assert.rejects(run({ fetchImpl: m.fetchImpl, log: () => {} }), /version-pinned free catalog/);
  assert.equal(m.calls.length, 3);
});

test('free example completes three JSON-RPC requests and never attempts a paid operation', async () => {
  const m = mock();
  const result = await run({ fetchImpl: m.fetchImpl, log: () => {} });
  assert.equal(result.demoOnly, true);
  assert.equal(result.verdict, 'unverified');
  assert.equal(result.paidCalls, 0);
  assert.deepEqual(m.calls.map(x => x.method), ['GET', 'POST', 'POST', 'POST']);
  assert.deepEqual(m.calls.slice(1).map(x => JSON.parse(x.body).method),
    ['initialize', 'tools/list', 'tools/call']);
  const call = JSON.parse(m.calls[3].body);
  assert.deepEqual(call.params, { name: 'verify_record', arguments: { id: 'polygon-anchor-1' } });
  for (const x of m.calls) {
    assert.equal(x.redirect, 'manual');
    assert.equal(x.headers?.Authorization, undefined);
    assert.equal(x.headers?.['PAYMENT-SIGNATURE'], undefined);
    assert.equal(x.headers?.['X-Payment-Tx'], undefined);
    assert.equal(x.headers?.['X-API-Key'], undefined);
  }
});

test('fails before POST if discovery includes a paid or unknown tool', async () => {
  const m = mock({ discoveryTools: [...FREE_TOOLS, 'verify'] });
  await assert.rejects(run({ fetchImpl: m.fetchImpl, log: () => {} }), /version-pinned catalog/);
  assert.equal(m.calls.length, 1);
});

test('fails before POST if discovery omits an advertised tool', async () => {
  const m = mock({ discoveryTools: FREE_TOOLS.slice(1) });
  await assert.rejects(run({ fetchImpl: m.fetchImpl, log: () => {} }), /version-pinned catalog/);
  assert.equal(m.calls.length, 1);
});

test('fails before tools/call if readOnlyHint is missing', async () => {
  const m = mock({ listTools: tools.map(x => x.name === 'verify_record' ? { name: x.name } : x) });
  await assert.rejects(run({ fetchImpl: m.fetchImpl, log: () => {} }), /safety hints/);
  assert.equal(m.calls.length, 3);
});

test('does not retry, charge, or fall back when tool returns HTTP 402', async () => {
  const m = mock({ paymentRequired: true });
  await assert.rejects(run({ fetchImpl: m.fetchImpl, log: () => {} }), /HTTP 402/);
  assert.equal(m.calls.length, 4);
});

test('does not treat tool isError=true as verified', async () => {
  const m = mock({ toolError: true });
  await assert.rejects(run({ fetchImpl: m.fetchImpl, log: () => {} }), /reported an error/);
});

test('rejects a result that is not marked as a demonstration', async () => {
  const m = mock({ record: {
    source: 'submitted', demonstration: false, verdict: 'verified',
    protocolVerdict: 'verified', anchorOnChain: true,
    limits: 'Signature only; does not inspect a physical product.',
  } });
  await assert.rejects(run({ fetchImpl: m.fetchImpl, log: () => {} }), /demonstration record/);
});

test('accepts a properly reported published-demo verified verdict without claiming physical authenticity', async () => {
  const m = mock({ record: {
    source: 'published_example', demonstration: true, verdict: 'verified',
    protocolVerdict: 'verified', anchorOnChain: true,
    limits: 'The verifier does not inspect a physical product.',
  } });
  const v = await run({ fetchImpl: m.fetchImpl, log: () => {} });
  assert.equal(v.verdict, 'verified');
  assert.match(v.limitation, /Not independent evidence/);
});

test('rejects mismatched JSON-RPC response ID before listing tools', async () => {
  const m = mock({ wrongRpcId: true });
  await assert.rejects(run({ fetchImpl: m.fetchImpl, log: () => {} }), /invalid\/error JSON-RPC envelope/);
  assert.deepEqual(m.calls.map(x => x.method), ['GET', 'POST']);
});

test('rejects incompatible initialized protocol version before tools/list', async () => {
  const m = mock({ protocolVersion: '2099-01-01' });
  await assert.rejects(run({ fetchImpl: m.fetchImpl, log: () => {} }), /protocol mismatch/);
  assert.equal(m.calls.length, 2);
});

test('rejects initialization server version mismatch before tools/list', async () => {
  const m = mock({ postServerVersion: '1.6.0' });
  await assert.rejects(run({ fetchImpl: m.fetchImpl, log: () => {} }), /GET\/POST server identity or protocol mismatch/);
  assert.equal(m.calls.length, 2);
  assert.equal(JSON.parse(m.calls[1].body).method, 'initialize');
});

test('rejects SSE tools/list response without parsing or making tools/call', async () => {
  const m = mock({ sseResponse: true });
  await assert.rejects(run({ fetchImpl: m.fetchImpl, log: () => {} }), /expected application\/json/);
  assert.equal(m.calls.length, 3);
});
