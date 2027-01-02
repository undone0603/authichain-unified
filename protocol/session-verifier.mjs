/**
 * Portable, offline verifier for owner-authorized remote-computer sessions.
 *
 * The owner key and revocation-custodian key MUST be provisioned out of band.
 * Keys embedded in the submitted bundle are claims only and are never trust
 * anchors. This module performs no network, device, wallet, or host operations.
 *
 * Node.js built-ins only. See session-verifier.test.mjs for adversarial fixtures.
 */
import { createPublicKey, verify as edVerify } from 'node:crypto';
import { canonicalize } from './verifier.mjs';

const MAX_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_HEARTBEAT_AGE_MS = 60 * 1000;
const MAX_REVOCATION_AGE_MS = 5 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 30 * 1000;

function fail(...reasons) {
  return { verdict: 'not-proven', reasons, checks: {} };
}

function parseTime(value, field) {
  const n = Date.parse(value);
  if (!Number.isFinite(n)) throw new Error(`malformed_${field}`);
  return n;
}

function decodeSignature(value, field) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error(`malformed_${field}`);
  }
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length !== 64 || bytes.toString('base64url') !== value) {
    throw new Error(`malformed_${field}`);
  }
  return bytes;
}

function publicKey(jwk, field) {
  if (!jwk || jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' ||
      typeof jwk.x !== 'string' || 'd' in jwk) {
    throw new Error(`invalid_pinned_${field}_key`);
  }
  const raw = Buffer.from(jwk.x, 'base64url');
  if (raw.length !== 32 || raw.toString('base64url') !== jwk.x) {
    throw new Error(`invalid_pinned_${field}_key`);
  }
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, format: 'jwk' });
}

function verifySignedObject(object, signatureField, jwk, keyField) {
  const { [signatureField]: signature, ...payload } = object;
  const key = publicKey(jwk, keyField);
  return edVerify(null, Buffer.from(canonicalize(payload), 'utf8'), key,
    decodeSignature(signature, signatureField));
}

function sameKey(a, b) {
  return a?.kty === b?.kty && a?.crv === b?.crv && a?.x === b?.x;
}

/**
 * Verify a complete owner-signed session bundle.
 *
 * Required bundle:
 * {
 *   challenge: { challengeId, nonce, audience, issuedAt, expiresAt },
 *   claim: { challengeId, nonce, audience, sessionId, deviceId,
 *     runtimeIdentity, android: { packageName, windowId },
 *     sessionPublicKey, issuedAt, expiresAt, ownerSignature },
 *   heartbeat: { sessionId, sequence, nonce, issuedAt, expiresAt, signature },
 *   revocation: { sessionId, status:"active", sequence, checkedAt,
 *     expiresAt, custodianId, signature }
 * }
 *
 * opts.ownerJwk and opts.revocationJwk are independent, pinned trust anchors.
 * opts.expectedChallenge is the exact challenge previously issued and retained
 * by this verifier; an untrusted bundle cannot mint its own challenge.
 * opts.expectedAudience and opts.expectedAndroidPackage are verifier policy.
 * opts.now is injectable for deterministic tests. Persist and supply
 * opts.replayState MUST contain usedChallengeIds (array),
 * lastAcceptedHeartbeatSequence (integer or null), and
 * lastAcceptedRevocationSequence (integer or null). A stateless offline
 * check cannot enforce replay/high-water state by itself.
 */
export function verifyOwnerSessionBundle(bundle, opts = {}) {
  const reasons = [];
  const checks = {};
  const now = opts.now === undefined ? Date.now() : new Date(opts.now).getTime();
  if (!Number.isFinite(now)) return fail('invalid_verifier_time');

  try {
    if (!bundle || typeof bundle !== 'object') return fail('bundle_missing');
    const { challenge, claim, heartbeat, revocation } = bundle;
    if (!challenge || !claim || !heartbeat || !revocation) {
      return fail('required_bundle_component_missing');
    }
    if (!opts.ownerJwk) return fail('owner_key_not_independently_pinned');
    if (!opts.revocationJwk) return fail('revocation_custodian_key_not_independently_pinned');
    if (!opts.expectedChallenge || typeof opts.expectedChallenge !== 'object') {
      return fail('verifier_issued_challenge_not_supplied');
    }
    const replayState = opts.replayState;
    if (!replayState || !Array.isArray(replayState.usedChallengeIds) ||
        !(replayState.lastAcceptedHeartbeatSequence === null ||
          Number.isSafeInteger(replayState.lastAcceptedHeartbeatSequence)) ||
        !(replayState.lastAcceptedRevocationSequence === null ||
          Number.isSafeInteger(replayState.lastAcceptedRevocationSequence))) {
      return fail('replay_state_not_provided');
    }
    if (sameKey(opts.ownerJwk, opts.revocationJwk)) {
      return fail('owner_and_revocation_keys_not_independent');
    }

    // Challenge: verifier-issued, short-lived, high-entropy, and audience-bound.
    if (canonicalize(challenge) !== canonicalize(opts.expectedChallenge)) {
      reasons.push('challenge_not_issued_by_this_verifier');
    }
    const nonce = Buffer.from(String(challenge.nonce ?? ''), 'base64url');
    if (nonce.length < 32 || nonce.toString('base64url') !== challenge.nonce) {
      reasons.push('challenge_nonce_invalid');
    }
    const challengeIssued = parseTime(challenge.issuedAt, 'challenge_issuedAt');
    const challengeExpires = parseTime(challenge.expiresAt, 'challenge_expiresAt');
    if (challengeIssued > now + MAX_CLOCK_SKEW_MS) reasons.push('challenge_from_future');
    if (challengeExpires <= now) reasons.push('challenge_expired');
    if (challengeExpires <= challengeIssued ||
        challengeExpires - challengeIssued > MAX_CHALLENGE_TTL_MS) {
      reasons.push('challenge_ttl_invalid');
    }
    if (!challenge.challengeId || !challenge.audience ||
        (opts.expectedAudience && challenge.audience !== opts.expectedAudience)) {
      reasons.push('challenge_audience_or_id_mismatch');
    }
    if (replayState.usedChallengeIds.includes(challenge.challengeId)) {
      reasons.push('challenge_replayed');
    }
    checks.challengeFresh = reasons.length === 0;
    if (reasons.length) return { verdict: 'not-proven', reasons, checks };

    // Owner claim binds the fresh challenge to this exact client, runtime,
    // Android package/window, and an ephemeral session-signing public key.
    const requiredClaim = ['challengeId', 'nonce', 'audience', 'sessionId',
      'deviceId', 'runtimeIdentity', 'android', 'sessionPublicKey',
      'issuedAt', 'expiresAt', 'ownerSignature'];
    for (const field of requiredClaim) {
      if (claim[field] === undefined || claim[field] === null) reasons.push(`claim_missing_${field}`);
    }
    if (claim.challengeId !== challenge.challengeId ||
        claim.nonce !== challenge.nonce ||
        claim.audience !== challenge.audience) reasons.push('claim_challenge_binding_mismatch');
    if (typeof claim.sessionId !== 'string' || claim.sessionId.length < 16) reasons.push('session_id_invalid');
    if (typeof claim.deviceId !== 'string' || claim.deviceId.length < 3) reasons.push('device_id_invalid');
    if (typeof claim.runtimeIdentity !== 'string' || claim.runtimeIdentity.length < 8) reasons.push('runtime_identity_missing');
    if (!claim.android || typeof claim.android.packageName !== 'string' ||
        !/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(claim.android.packageName) ||
        typeof claim.android.windowId !== 'string' || claim.android.windowId.length < 1) {
      reasons.push('android_package_or_window_binding_invalid');
    }
    if (opts.expectedAndroidPackage &&
        claim.android?.packageName !== opts.expectedAndroidPackage) {
      reasons.push('android_package_mismatch');
    }
    const claimIssued = parseTime(claim.issuedAt, 'claim_issuedAt');
    const claimExpires = parseTime(claim.expiresAt, 'claim_expiresAt');
    if (claimIssued > now + MAX_CLOCK_SKEW_MS || claimIssued < challengeIssued - MAX_CLOCK_SKEW_MS) {
      reasons.push('claim_issue_time_invalid');
    }
    if (claimExpires <= now || claimExpires > challengeExpires) reasons.push('claim_expiry_invalid');
    publicKey(claim.sessionPublicKey, 'session');
    checks.ownerSignature = verifySignedObject(claim, 'ownerSignature', opts.ownerJwk, 'owner');
    if (!checks.ownerSignature) reasons.push('owner_signature_invalid');
    if (reasons.length) return { verdict: 'not-proven', reasons, checks };

    // Heartbeat is signed by the session key that the owner authorized.
    if (heartbeat.sessionId !== claim.sessionId) reasons.push('heartbeat_session_mismatch');
    if (!Number.isSafeInteger(heartbeat.sequence) || heartbeat.sequence < 1) reasons.push('heartbeat_sequence_invalid');
    if (Number.isSafeInteger(replayState.lastAcceptedHeartbeatSequence) &&
        heartbeat.sequence <= replayState.lastAcceptedHeartbeatSequence) reasons.push('heartbeat_sequence_replayed');
    if (typeof heartbeat.nonce !== 'string' || heartbeat.nonce.length < 16 ||
        heartbeat.nonce === challenge.nonce) reasons.push('heartbeat_nonce_invalid');
    const heartbeatIssued = parseTime(heartbeat.issuedAt, 'heartbeat_issuedAt');
    const heartbeatExpires = parseTime(heartbeat.expiresAt, 'heartbeat_expiresAt');
    if (heartbeatIssued > now + MAX_CLOCK_SKEW_MS ||
        now - heartbeatIssued > MAX_HEARTBEAT_AGE_MS) reasons.push('heartbeat_stale_or_future');
    if (heartbeatExpires <= now || heartbeatExpires <= heartbeatIssued ||
        heartbeatExpires - heartbeatIssued > MAX_HEARTBEAT_AGE_MS) {
      reasons.push('heartbeat_expiry_invalid');
    }
    checks.heartbeatSignature = verifySignedObject(heartbeat, 'signature', claim.sessionPublicKey, 'session');
    if (!checks.heartbeatSignature) reasons.push('heartbeat_signature_invalid');
    if (reasons.length) return { verdict: 'not-proven', reasons, checks };

    // Revocation status must be signed by a separately pinned custodian key.
    if (revocation.sessionId !== claim.sessionId) reasons.push('revocation_session_mismatch');
    if (revocation.status !== 'active') reasons.push('session_not_active');
    if (!Number.isSafeInteger(revocation.sequence) || revocation.sequence < 1) reasons.push('revocation_sequence_invalid');
    if (Number.isSafeInteger(replayState.lastAcceptedRevocationSequence) &&
        revocation.sequence < replayState.lastAcceptedRevocationSequence) reasons.push('revocation_sequence_rollback');
    const checkedAt = parseTime(revocation.checkedAt, 'revocation_checkedAt');
    const revocationExpires = parseTime(revocation.expiresAt, 'revocation_expiresAt');
    if (checkedAt > now + MAX_CLOCK_SKEW_MS || now - checkedAt > MAX_REVOCATION_AGE_MS) {
      reasons.push('revocation_snapshot_stale_or_future');
    }
    if (revocationExpires <= now || revocationExpires <= checkedAt ||
        revocationExpires - checkedAt > MAX_REVOCATION_AGE_MS) {
      reasons.push('revocation_snapshot_expiry_invalid');
    }
    checks.revocationSignature = verifySignedObject(
      revocation, 'signature', opts.revocationJwk, 'revocation_custodian');
    if (!checks.revocationSignature) reasons.push('revocation_signature_invalid');
    if (reasons.length) return { verdict: 'not-proven', reasons, checks };

    return {
      verdict: 'proven',
      reasons: [],
      checks: {
        ...checks,
        ownerKeyPinnedOutOfBand: true,
        distinctRevocationCustodian: true,
        challengeFresh: true,
        androidPackageBound: true,
        heartbeatFresh: true,
        revocationCurrent: true,
      },
      session: {
        sessionId: claim.sessionId,
        deviceId: claim.deviceId,
        runtimeIdentity: claim.runtimeIdentity,
        androidPackage: claim.android.packageName,
        androidWindowId: claim.android.windowId,
        heartbeatSequence: heartbeat.sequence,
        revocationSequence: revocation.sequence,
      },
    };
  } catch (error) {
    return { verdict: 'not-proven', reasons: [error.message || 'verification_error'], checks };
  }
}
