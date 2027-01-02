import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { canonicalize } from './verifier.mjs';
import { verifyOwnerSessionBundle } from './session-verifier.mjs';

const NOW = Date.parse('2026-12-15T18:00:00.000Z');
const iso = (offset) => new Date(NOW + offset).toISOString();
const b64 = (value) => Buffer.from(value).toString('base64url');

function keyPair() {
  const pair = generateKeyPairSync('ed25519');
  const jwk = pair.publicKey.export({ format: 'jwk' });
  return { privateKey: pair.privateKey, jwk };
}
function signObject(object, privateKey, field) {
  const { [field]: ignored, ...payload } = object;
  return {
    ...payload,
    [field]: sign(null, Buffer.from(canonicalize(payload)), privateKey).toString('base64url'),
  };
}
function fixture() {
  const owner = keyPair();
  const session = keyPair();
  const custodian = keyPair();
  const challenge = {
    challengeId: 'challenge-20261215-00000001',
    nonce: b64(Buffer.alloc(32, 7)),
    audience: 'authichain-session-verifier:v1',
    issuedAt: iso(-10_000),
    expiresAt: iso(240_000),
  };
  const claim = signObject({
    challengeId: challenge.challengeId,
    nonce: challenge.nonce,
    audience: challenge.audience,
    sessionId: 'session-0123456789abcdef',
    deviceId: 'android-device-01',
    runtimeIdentity: 'sha256:' + 'a'.repeat(64),
    android: { packageName: 'com.authichain.remotecomputer', windowId: 'window-42' },
    sessionPublicKey: session.jwk,
    issuedAt: iso(-8_000),
    expiresAt: iso(180_000),
  }, owner.privateKey, 'ownerSignature');
  const heartbeat = signObject({
    sessionId: claim.sessionId,
    sequence: 1,
    nonce: b64(Buffer.alloc(24, 9)),
    issuedAt: iso(-2_000),
    expiresAt: iso(30_000),
  }, session.privateKey, 'signature');
  const revocation = signObject({
    sessionId: claim.sessionId,
    status: 'active',
    sequence: 4,
    checkedAt: iso(-3_000),
    expiresAt: iso(120_000),
    custodianId: 'independent-custody-operator-01',
  }, custodian.privateKey, 'signature');
  return {
    bundle: { challenge, claim, heartbeat, revocation },
    opts: {
      ownerJwk: owner.jwk,
      revocationJwk: custodian.jwk,
      expectedChallenge: challenge,
      expectedAudience: challenge.audience,
      expectedAndroidPackage: 'com.authichain.remotecomputer',
      replayState: { usedChallengeIds: [], lastAcceptedHeartbeatSequence: null, lastAcceptedRevocationSequence: null },
      now: NOW,
    },
    keys: { owner, session, custodian },
  };
}

describe('verifyOwnerSessionBundle', () => {
  it('proves only a complete bundle with independently pinned, distinct keys', () => {
    const f = fixture();
    const result = verifyOwnerSessionBundle(f.bundle, f.opts);
    expect(result.verdict).toBe('proven');
    expect(result.reasons).toEqual([]);
    expect(result.checks.ownerSignature).toBe(true);
    expect(result.checks.heartbeatSignature).toBe(true);
    expect(result.checks.revocationSignature).toBe(true);
    expect(result.session.androidPackage).toBe('com.authichain.remotecomputer');
    expect(result.session.heartbeatSequence).toBe(1);
  });

  it('fails closed when no independently provisioned owner key is supplied', () => {
    const f = fixture();
    const { ownerJwk, ...opts } = f.opts;
    expect(verifyOwnerSessionBundle(f.bundle, opts).reasons)
      .toContain('owner_key_not_independently_pinned');
  });

  it('fails closed when owner and custodian keys are the same', () => {
    const f = fixture();
    f.opts.revocationJwk = f.opts.ownerJwk;
    expect(verifyOwnerSessionBundle(f.bundle, f.opts).reasons)
      .toContain('owner_and_revocation_keys_not_independent');
  });

  it('rejects a claim whose Android package differs from verifier policy', () => {
    const f = fixture();
    const result = verifyOwnerSessionBundle(f.bundle, {
      ...f.opts, expectedAndroidPackage: 'com.android.chrome',
    });
    expect(result.verdict).toBe('not-proven');
    expect(result.reasons).toContain('android_package_mismatch');
  });

  it('rejects a claim modified after the owner signature', () => {
    const f = fixture();
    f.bundle.claim.android.packageName = 'com.android.chrome';
    expect(verifyOwnerSessionBundle(f.bundle, f.opts).reasons)
      .toContain('owner_signature_invalid');
  });

  it('rejects a stale heartbeat', () => {
    const f = fixture();
    f.bundle.heartbeat.issuedAt = iso(-120_000);
    f.bundle.heartbeat.expiresAt = iso(-60_000);
    // The mutation also invalidates the signature; both conditions fail closed.
    const result = verifyOwnerSessionBundle(f.bundle, f.opts);
    expect(result.verdict).toBe('not-proven');
    expect(result.reasons).toContain('heartbeat_stale_or_future');
  });

  it('rejects replayed heartbeat sequence zero', () => {
    const f = fixture();
    const changed = { ...f.bundle.heartbeat, sequence: 0 };
    f.bundle.heartbeat = signObject(changed, f.keys.session.privateKey, 'signature');
    expect(verifyOwnerSessionBundle(f.bundle, f.opts).reasons)
      .toContain('heartbeat_sequence_invalid');
  });

  it('rejects revoked sessions', () => {
    const f = fixture();
    const changed = { ...f.bundle.revocation, status: 'revoked' };
    f.bundle.revocation = signObject(changed, f.keys.custodian.privateKey, 'signature');
    expect(verifyOwnerSessionBundle(f.bundle, f.opts).reasons)
      .toContain('session_not_active');
  });

  it('rejects a stale revocation snapshot', () => {
    const f = fixture();
    const changed = { ...f.bundle.revocation, checkedAt: iso(-600_000), expiresAt: iso(-300_000) };
    f.bundle.revocation = signObject(changed, f.keys.custodian.privateKey, 'signature');
    expect(verifyOwnerSessionBundle(f.bundle, f.opts).reasons)
      .toContain('revocation_snapshot_stale_or_future');
  });

  it('rejects a challenge replayed after expiry', () => {
    const f = fixture();
    f.opts.now = Date.parse(f.bundle.challenge.expiresAt);
    expect(verifyOwnerSessionBundle(f.bundle, f.opts).reasons)
      .toContain('challenge_expired');
  });

  it('rejects a challenge that was not retained as verifier-issued state', () => {
    const f = fixture();
    f.opts.expectedChallenge = { ...f.bundle.challenge, nonce: b64(Buffer.alloc(32, 8)) };
    expect(verifyOwnerSessionBundle(f.bundle, f.opts).reasons)
      .toContain('challenge_not_issued_by_this_verifier');
  });

  it('fails closed when the verifier-issued challenge record is unavailable', () => {
    const f = fixture();
    delete f.opts.expectedChallenge;
    expect(verifyOwnerSessionBundle(f.bundle, f.opts).reasons)
      .toContain('verifier_issued_challenge_not_supplied');
  });

  it('fails closed when durable replay state is omitted', () => {
    const f = fixture();
    delete f.opts.replayState;
    expect(verifyOwnerSessionBundle(f.bundle, f.opts).reasons)
      .toContain('replay_state_not_provided');
  });

  it('rejects a previously consumed verifier challenge ID', () => {
    const f = fixture();
    f.opts.replayState.usedChallengeIds = [f.bundle.challenge.challengeId];
    expect(verifyOwnerSessionBundle(f.bundle, f.opts).reasons)
      .toContain('challenge_replayed');
  });

  it('rejects a heartbeat sequence at or below the persisted high-water mark', () => {
    const f = fixture();
    f.opts.replayState.lastAcceptedHeartbeatSequence = 1;
    expect(verifyOwnerSessionBundle(f.bundle, f.opts).reasons)
      .toContain('heartbeat_sequence_replayed');
  });

  it('rejects rollback of the independent revocation sequence', () => {
    const f = fixture();
    f.opts.replayState.lastAcceptedRevocationSequence = 5;
    expect(verifyOwnerSessionBundle(f.bundle, f.opts).reasons)
      .toContain('revocation_sequence_rollback');
  });

  it('rejects missing independent revocation evidence', () => {
    const f = fixture();
    delete f.bundle.revocation;
    expect(verifyOwnerSessionBundle(f.bundle, f.opts).reasons)
      .toContain('required_bundle_component_missing');
  });
});
