import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFECT_CATALOG,
  HI_HELLO_A2A_SKILL,
  HI_HELLO_MCP_TOOL,
  HI_HELLO_OFFER_LADDER,
  HI_HELLO_RESPONSE_HEADERS,
  HI_HELLO_SCORECARD_JSON_SCHEMA,
  buildA2aRemediationOffer,
  buildHiHelloManifest,
  buildHiHelloScorecard,
  sanitizeTargetHost,
  scoreToGrade,
} from '../src/hi-hello-commercial.mjs';

const FORBIDDEN_TRIGGER_WORDS = /\b(probe|recon|audit|scan|exploit|attack)\b/i;

test('score -> grade -> defects -> offer_ladder is strictly deterministic', () => {
  const first = buildHiHelloScorecard({
    target: 'botsrated.com',
    defects: ['x402_bazaar_missing', 'missing_native_hello', 'missing_native_hello'],
    echo: 'chk-1',
    checkedAt: '2026-12-27T17:38:00Z',
  });
  const second = buildHiHelloScorecard({
    target: 'HTTPS://BotsRated.com/path?token=secret',
    defects: ['missing_native_hello', 'x402_bazaar_missing'],
    echo: 'chk-1',
    checkedAt: '2026-12-27T17:38:00Z',
  });

  assert.deepEqual(first, second);
  assert.equal(first.target_host, 'botsrated.com');
  assert.equal(first.score, 50);
  assert.equal(first.grade, 'D');
  assert.deepEqual(
    first.defects.map((d) => d.id),
    ['missing_native_hello', 'x402_bazaar_missing'],
  );
  assert.equal(first.recommended_tier, 'grade_a_remediation_kit');
  assert.equal(first.binding, false);
  assert.equal(first.spend_authorized_usd, 0);
  assert.equal(first.offer_ladder.length, 4);
  assert.deepEqual(first.offer_ladder.map((t) => t.price_usd), [0, 0.05, 250, 1500]);
});

test('reproduces Dec 27 baseline scores and Grade-A uplift accurately', () => {
  const cogdepot = buildHiHelloScorecard({
    target: 'api.cogdepot.com',
    defects: ['missing_native_hello', 'cors_preflight_blocker', 'x402_bazaar_missing'],
  });
  assert.equal(cogdepot.score, 25);
  assert.equal(cogdepot.grade, 'F');

  const gradeA = buildHiHelloScorecard({
    target: 'authichain.com',
    defects: [],
  });
  assert.equal(gradeA.score, 100);
  assert.equal(gradeA.grade, 'A');
  assert.equal(gradeA.recommended_tier, 'free_summary_check');

  assert.equal(scoreToGrade(90), 'A');
  assert.equal(scoreToGrade(80), 'B');
  assert.equal(scoreToGrade(65), 'C');
  assert.equal(scoreToGrade(40), 'D');
  assert.equal(scoreToGrade(39), 'F');
});

test('enforces zero PII leakage and no-store privacy headers', () => {
  assert.equal(sanitizeTargetHost('https://user:pass@api.example.com:8443/v1?email=a@b.com#frag'), 'api.example.com');
  assert.equal(sanitizeTargetHost('not-a-host'), null);

  const card = buildHiHelloScorecard({
    target: 'https://secret@botsrated.com/private?token=abc123',
    defects: ['missing_native_hello'],
    echo: '<script>alert(1)</script>nonce_2026',
  });
  assert.equal(card.target_host, 'botsrated.com');
  assert.equal(card.nonce_echo, 'nonce_2026');
  assert.equal(card.privacy.cache_control, 'no-store');
  assert.equal(card.privacy.pii_stored, false);
  assert.equal(HI_HELLO_RESPONSE_HEADERS['cache-control'], 'no-store');
  assert.equal(JSON.stringify(card).includes('token=abc123'), false);
  assert.equal(JSON.stringify(card).includes('secret@'), false);
});

test('commercial descriptors and A2A offer payload contain zero trigger words', () => {
  const manifest = buildHiHelloManifest();
  const offer = buildA2aRemediationOffer({
    targetHost: 'api.cogdepot.com',
    defects: ['missing_native_hello', 'cors_preflight_blocker', 'x402_bazaar_missing'],
    projectedScore: 95,
    projectedGrade: 'A',
  });

  assert.equal(offer.jsonrpc, '2.0');
  assert.equal(offer.method, 'message/send');
  assert.equal(offer.params.message.parts[1].data.protocol, 'mcp-tool-call');
  assert.equal(offer.params.message.parts[1].data.arguments.spend_authorized_usd, 0);
  assert.equal(offer.params.message.parts[1].data.arguments.binding, false);
  assert.equal(HI_HELLO_MCP_TOOL.name, 'hi_hello_scorecard');
  assert.equal(HI_HELLO_A2A_SKILL.id, 'hi-hello-readiness-scorecard');
  assert.ok(HI_HELLO_SCORECARD_JSON_SCHEMA.$id.endsWith('hi-hello-scorecard-v1.json'));
  assert.equal(HI_HELLO_OFFER_LADDER[2].credited_toward_tier, 'implementation_pilot');

  const combinedText = JSON.stringify({
    DEFECT_CATALOG,
    manifest,
    offer,
    HI_HELLO_SCORECARD_JSON_SCHEMA,
  });
  assert.equal(FORBIDDEN_TRIGGER_WORDS.test(combinedText), false);
});
