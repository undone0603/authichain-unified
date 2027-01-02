import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./fixtures/workers-hooks.mjs', import.meta.url);
const { index402Verify } = await import('../src/index.mjs');

const H = '67858825de60aaacbf5ff52f587ea9ca0d7358a32ca7a8cbfa8d4b250a93f468';
const req = (p, m = 'GET') => new Request('https://signal.authichain.com' + p, { method: m });

test('402index-verify serves the hash with a newline', async () => {
  const r = index402Verify(req('/.well-known/402index-verify.txt'), { INDEX402_VERIFICATION_HASH: H });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), H + '\n');
  assert.match(r.headers.get('content-type'), /^text\/plain/);
});
test('other paths, methods, and bad vars fall through', () => {
  assert.equal(index402Verify(req('/api/x402/signal'), { INDEX402_VERIFICATION_HASH: H }), null);
  assert.equal(index402Verify(req('/.well-known/402index-verify.txt', 'POST'), { INDEX402_VERIFICATION_HASH: H }), null);
  assert.equal(index402Verify(req('/.well-known/402index-verify.txt'), {}), null);
  assert.equal(index402Verify(req('/.well-known/402index-verify.txt'), { INDEX402_VERIFICATION_HASH: 'nope' }), null);
});
