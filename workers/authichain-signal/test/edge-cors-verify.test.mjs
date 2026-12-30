import assert from 'node:assert/strict';
import { test } from 'node:test';
import { register } from 'node:module';

register('./fixtures/workers-hooks.mjs', import.meta.url);
const {
  AGENTPEERING_VERIFY_TOKEN,
  AGENT_TOOLS_VERIFY_TOKEN,
  agentHelloEdge,
  agentPeeringVerify,
  agentToolsVerify,
  optionsPreflightCors,
} = await import('../src/index.mjs');

test('agentPeeringVerify serves token on GET/HEAD/OPTIONS without DO', async () => {
  const getRes = agentPeeringVerify(new Request('https://signal.authichain.com/.well-known/agentpeering-verify'));
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(getRes.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(await getRes.text(), AGENTPEERING_VERIFY_TOKEN);

  const headRes = agentPeeringVerify(new Request('https://signal.authichain.com/.well-known/agentpeering-verify', { method: 'HEAD' }));
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), '');

  const optRes = agentPeeringVerify(new Request('https://signal.authichain.com/.well-known/agentpeering-verify', { method: 'OPTIONS' }));
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get('access-control-allow-origin'), '*');

  assert.equal(agentPeeringVerify(new Request('https://signal.authichain.com/offer')), null);
});

test('agentToolsVerify serves token on GET/HEAD/OPTIONS without DO', async () => {
  const getRes = agentToolsVerify(new Request('https://signal.authichain.com/.well-known/agent-tools-verify.txt'));
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(getRes.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(await getRes.text(), AGENT_TOOLS_VERIFY_TOKEN);

  const headRes = agentToolsVerify(new Request('https://signal.authichain.com/.well-known/agent-tools-verify.txt', { method: 'HEAD' }));
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), '');

  const optRes = agentToolsVerify(new Request('https://signal.authichain.com/.well-known/agent-tools-verify.txt', { method: 'OPTIONS' }));
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get('access-control-allow-origin'), '*');

  assert.equal(agentToolsVerify(new Request('https://signal.authichain.com/offer')), null);
});

test('agentHelloEdge serves l0/1.0 with sanitized echo and CORS', async () => {
  const res = agentHelloEdge(new Request('https://signal.authichain.com/.well-known/agent-hello?echo=grade-a<script>'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.equal(body.hello, 'l0/1.0');
  assert.equal(body.service, 'authichain-signal');
  assert.equal(body.nonce_echo, 'grade-ascript');

  const optRes = agentHelloEdge(new Request('https://signal.authichain.com/.well-known/agent-hello', { method: 'OPTIONS' }));
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get('access-control-allow-origin'), '*');
});

test('optionsPreflightCors answers OPTIONS 204 on /api/x402/* and /.well-known/*', () => {
  for (const path of ['/api/x402/discovery', '/api/x402/pass', '/api/x402/token-verdict', '/.well-known/x402']) {
    const res = optionsPreflightCors(new Request(`https://signal.authichain.com${path}`, { method: 'OPTIONS' }));
    assert.ok(res, `expected response for ${path}`);
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.match(res.headers.get('access-control-allow-headers') || '', /PAYMENT-SIGNATURE/);
    assert.match(res.headers.get('access-control-expose-headers') || '', /PAYMENT-REQUIRED/);
  }
  assert.equal(optionsPreflightCors(new Request('https://signal.authichain.com/api/x402/discovery', { method: 'GET' })), null);
  assert.equal(optionsPreflightCors(new Request('https://signal.authichain.com/offer', { method: 'OPTIONS' })), null);
});
