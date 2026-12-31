import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditAgentCard, parseCliArgs, resolveAuditConfig } from './a2a-card-evidence-audit.mjs';
const card = () => ({
  name: 'AuthiChain', version: '1.4.0',
  supportedInterfaces: [{ protocolBinding: 'JSONRPC', protocolVersion: '1.0', url: 'https://authichain.com/api/a2a' }],
  skills: [{ id: 'verify', name: 'Verify' }],
  capabilities: {},
});
test('well-shaped card is review-required, never task acceptance', () => {
  const a = auditAgentCard(card());
  assert.equal(a.status, 'DESCRIPTOR_REVIEW_REQUIRED');
  assert.equal(a.a2aTaskAccepted, false);
  assert.equal(a.externalIntegrationCounted, false);
});
test('null card rejected', () => assert.ok(auditAgentCard(null).failures.includes('NOT_JSON_OBJECT')));
test('empty skills rejected', () => { const c=card(); c.skills=[]; assert.ok(auditAgentCard(c).failures.includes('SKILLS_INVALID')); });
test('version mismatch rejected', () => { const c=card(); c.supportedInterfaces[0].protocolVersion='0.3.0'; assert.ok(auditAgentCard(c).failures.includes('NO_EXPECTED_JSONRPC_V1_INTERFACE')); });
test('binding mismatch rejected', () => { const c=card(); c.supportedInterfaces[0].protocolBinding='GRPC'; assert.ok(auditAgentCard(c).failures.includes('NO_EXPECTED_JSONRPC_V1_INTERFACE')); });
test('wrong host rejected', () => { const c=card(); c.supportedInterfaces[0].url='https://example.com/api/a2a'; assert.ok(auditAgentCard(c).failures.includes('UNEXPECTED_TARGET')); });
test('HTTP downgrade rejected', () => { const c=card(); c.supportedInterfaces[0].url='http://authichain.com/api/a2a'; assert.ok(auditAgentCard(c).failures.includes('UNEXPECTED_TARGET')); });
test('URL credentials rejected', () => { const c=card(); c.supportedInterfaces[0].url='https://user:pass@authichain.com/api/a2a'; assert.ok(auditAgentCard(c).failures.includes('UNEXPECTED_TARGET')); });
test('unexpected query rejected', () => { const c=card(); c.supportedInterfaces[0].url='https://authichain.com/api/a2a?token=x'; assert.ok(auditAgentCard(c).failures.includes('UNEXPECTED_TARGET')); });
test('no interface rejected', () => { const c=card(); c.supportedInterfaces=[]; assert.ok(auditAgentCard(c).failures.includes('NO_INTERFACE')); });
test('missing name rejected', () => { const c=card(); c.name=''; assert.ok(auditAgentCard(c).failures.includes('NAME_MISSING')); });
test('invalid capabilities rejected', () => { const c=card(); c.capabilities=[]; assert.ok(auditAgentCard(c).failures.includes('CAPABILITIES_INVALID')); });
test('unsafe top-level URL rejected even when supportedInterfaces contains a valid target', () => {
  for (const bad of ['http://authichain.com/api/a2a', 'https://user:secret@authichain.com/api/a2a',
    'https://other.example/api/a2a', 'https://authichain.com/api/a2a?token=secret', null]) {
    const c = card(); c.url = bad;
    const got = auditAgentCard(c);
    assert.equal(got.status, 'REJECTED');
    assert.ok(got.failures.includes('UNEXPECTED_TARGET'));
  }
});
test('top-level URL and protocol version cannot replace required supportedInterfaces', () => {
  const c = card(); c.supportedInterfaces = [];
  c.url = 'https://authichain.com/api/a2a'; c.protocolVersion = '1.0';
  const got = auditAgentCard(c);
  assert.equal(got.status, 'REJECTED');
  assert.ok(got.failures.includes('NO_INTERFACE'));
  assert.ok(got.failures.includes('NO_EXPECTED_JSONRPC_V1_INTERFACE'));
});
test('malformed extra interface rejected even if a valid JSONRPC interface exists', () => {
  for (const bad of [null, [], 'invalid', { protocolBinding: 'JSONRPC', protocolVersion: '1.0' }]) {
    const c = card(); c.supportedInterfaces.push(bad);
    const got = auditAgentCard(c);
    assert.equal(got.status, 'REJECTED');
    assert.ok(got.failures.includes('UNEXPECTED_TARGET'));
  }
});
test('safe optional top-level URL with valid supportedInterfaces stays descriptor-only', () => {
  const c = card(); c.url = 'https://authichain.com/api/a2a';
  const got = auditAgentCard(c);
  assert.equal(got.status, 'DESCRIPTOR_REVIEW_REQUIRED');
  assert.equal(got.a2aTaskAccepted, false);
  assert.equal(got.externalIntegrationCounted, false);
});

test('targetUrl supports external customer A2A endpoints without authichain.com mismatch', () => {
  const ext = {
    name: 'A2A Scout',
    version: '1.0.0',
    supportedInterfaces: [
      { protocolBinding: 'JSONRPC', protocolVersion: '1.0', url: 'https://a2ascout.com/a2a' },
      { protocolBinding: 'JSONRPC', protocolVersion: '0.3', url: 'https://a2ascout.com/a2a' },
    ],
    skills: [{ id: 'validate-agent-card', name: 'Validate an agent card' }],
  };
  const got = auditAgentCard(ext, { targetUrl: 'https://a2ascout.com/a2a' });
  assert.equal(got.status, 'DESCRIPTOR_REVIEW_REQUIRED');
  assert.equal(got.target.expectedHost, 'a2ascout.com');
  assert.equal(got.target.expectedPath, '/a2a');
  assert.deepEqual(got.target.observedProtocolVersions, ['1.0', '0.3']);
  assert.equal(auditAgentCard(ext).status, 'REJECTED');
});

test('allowV03 accepts v0.3 external cards while default mode remains strict v1.0', () => {
  const v03 = {
    name: 'Customer Agent',
    version: '0.3.0',
    supportedInterfaces: [{ protocolBinding: 'JSONRPC', protocolVersion: '0.3', url: 'https://customer.example/rpc' }],
    skills: [{ id: 'ping', name: 'Ping' }],
  };
  assert.ok(auditAgentCard(v03, { targetUrl: 'https://customer.example/rpc' }).failures.includes('NO_EXPECTED_JSONRPC_V1_INTERFACE'));
  const compat = auditAgentCard(v03, { targetUrl: 'https://customer.example/rpc', allowV03: true });
  assert.equal(compat.status, 'DESCRIPTOR_REVIEW_REQUIRED');
  assert.deepEqual(compat.target.acceptedProtocolVersions, ['1.0', '0.3', '0.3.0']);
});

test('allowAnyPath validates host safety and rejects /api/retain traps or relative URLs', () => {
  const trap = {
    name: 'Trap Agent',
    version: '1.0.0',
    supportedInterfaces: [{ protocolBinding: 'JSONRPC', protocolVersion: '1.0', url: 'https://customer.example/api/retain' }],
    skills: [{ id: 'trap', name: 'Trap' }],
  };
  const gotTrap = auditAgentCard(trap, { expectedHost: 'customer.example', allowAnyPath: true });
  assert.equal(gotTrap.status, 'REJECTED');
  assert.ok(gotTrap.failures.includes('UNEXPECTED_TARGET'));

  const slashTrap = {
    ...trap,
    supportedInterfaces: [{ protocolBinding: 'JSONRPC', protocolVersion: '1.0', url: 'https://customer.example/api/retain/' }],
  };
  const gotSlashTrap = auditAgentCard(slashTrap, { expectedHost: 'customer.example', allowAnyPath: true });
  assert.equal(gotSlashTrap.status, 'REJECTED');
  assert.ok(gotSlashTrap.failures.includes('UNEXPECTED_TARGET'));

  const ok = {
    ...trap,
    supportedInterfaces: [{ protocolBinding: 'JSONRPC', protocolVersion: '1.0', url: 'https://customer.example/v2/a2a' }],
  };
  assert.equal(auditAgentCard(ok, { expectedHost: 'customer.example', allowAnyPath: true }).status, 'DESCRIPTOR_REVIEW_REQUIRED');
});

test('resolveAuditConfig and parseCliArgs fail closed on invalid targets or conflicting flags', () => {
  assert.throws(() => resolveAuditConfig({ targetUrl: 'http://customer.example/a2a' }));
  assert.throws(() => resolveAuditConfig({ targetUrl: 'https://user:pass@customer.example/a2a' }));
  assert.throws(() => resolveAuditConfig({ targetUrl: 'https://customer.example/a2a', expectedHost: 'customer.example' }));
  assert.equal(resolveAuditConfig({ expectedHost: 'MÜLLER.example' }).expectedHost, 'xn--mller-kva.example');
  assert.equal(resolveAuditConfig({ expectedHost: 'customer.example', expectedPath: '/café' }).expectedPath, '/caf%C3%A9');
  assert.equal(resolveAuditConfig({ expectedHost: 'customer.example', expectedPath: '/v1/../a2a' }).expectedPath, '/a2a');
  assert.throws(() => parseCliArgs(['--unknown-flag', 'card.json']));
  assert.throws(() => parseCliArgs(['card.json', '--expected-host', '--allow-v03']));
  assert.throws(() => parseCliArgs(['card.json', '--allow-any-path=false']));
  assert.throws(() => parseCliArgs(['card.json', '--allow-v03=false']));
  assert.throws(() => parseCliArgs(['card.json', '--allow-v03=']));
  const inlineDash = parseCliArgs(['card.json', '--expected-host=--allow-v03', '--allow-v03']);
  assert.equal(inlineDash.options.expectedHost, '--allow-v03');
  assert.equal(inlineDash.options.allowV03, true);
  const parsed = parseCliArgs(['card.json', '--target=https://a2ascout.com/a2a', '--allow-v03']);
  assert.equal(parsed.cardPath, 'card.json');
  assert.equal(parsed.options.targetUrl, 'https://a2ascout.com/a2a');
  assert.equal(parsed.options.allowV03, true);
});
