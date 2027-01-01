import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAgentHello, sanitizeEchoNonce } from '../src/agent-hello.mjs';

test('buildAgentHello produces valid l0/1.0 schema with echo nonce', () => {
  const doc = buildAgentHello({ priceUsd: 0.01, echo: 'live-20261227' });
  assert.equal(doc.hello, 'l0/1.0');
  assert.equal(doc.mode, 'paid_x402');
  assert.equal(doc.read_only, true);
  assert.equal(doc.price_usd, 0.01);
  assert.equal(doc.nonce_echo, 'live-20261227');
  assert.equal(doc.cors, true);
});

test('sanitizeEchoNonce strips XSS/HTML and caps at 128 chars', () => {
  assert.equal(sanitizeEchoNonce('<script>alert(1)</script>abc_123'), 'abc_123');
  assert.equal(sanitizeEchoNonce('x'.repeat(250)).length, 128);
  assert.equal(sanitizeEchoNonce('   '), null);
});
