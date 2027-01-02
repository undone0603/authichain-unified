# Owner-authorized remote session verification (draft)

**Status: experimental reference verifier. Not deployed, independently accepted, or a production authorization mechanism.**

This protocol is designed to let a verifier check a remote-computer session without trusting the AgentZ process that presents the evidence.

## Trust inputs

The verifier MUST receive two public keys through independent provisioning:

1. The human owner's Ed25519 public JWK, pinned outside the submitted bundle.
2. A distinct revocation custodian's Ed25519 public JWK, also pinned outside the bundle.

A public key included inside the submitted bundle is untrusted input. It MUST NOT establish its own authority. The owner and custodian keys MUST be different. The owner private key must remain with the owner, preferably in a hardware-backed wallet or secure signing device; it must never be uploaded to GitHub or sent to the verifier.

## Evidence bundle

The verifier consumes four signed/issued objects. It also requires the exact challenge object previously generated and retained by that verifier as `expectedChallenge`; the challenge copied into the submitted bundle is compared byte-for-byte after canonicalization. A bundle cannot create its own trustable challenge.

- **Challenge:** a verifier-generated unpredictable nonce (at least 32 bytes), unique challenge ID, audience, issue time, and expiry. The challenge lifetime is at most five minutes.
- **Owner claim:** the owner's signature over the exact canonical claim, binding the challenge ID/nonce/audience to a session ID, device ID, runtime identity, Android package name, Android window identifier, session public key, and bounded validity period.
- **Heartbeat:** a signature by the session key authorized in the owner claim, bound to the same session ID, monotonically increasing sequence, independent nonce, issue time, and short expiry.
- **Revocation snapshot:** a signature by the separately pinned custodian key, bound to the same session ID, active/revoked status, monotonic sequence, check time, and short expiry.

Signatures use Ed25519 over UTF-8 canonical JSON. The module currently reuses the repository's `canonicalize` helper; production conformance to RFC 8785, including number edge cases, must be independently reviewed before deployment.

## Replay and rollback state

A stateless offline verifier cannot know whether a nonce was used before or whether a sequence was previously accepted. The caller MUST durably persist and supply:

- `usedChallengeIds`: previously consumed challenge IDs;
- `lastAcceptedHeartbeatSequence`: the last accepted heartbeat sequence for this session;
- `lastAcceptedRevocationSequence`: the highest accepted revocation sequence.

The verifier requires this replay-state object; omitting it returns `not-proven`. After successful verification, the caller must atomically record the challenge ID and advance both sequence watermarks before accepting the session. The module does not implement durable storage, locking, or rollback-resistant persistence.

The verifier rejects a consumed challenge ID, a heartbeat sequence at or below the saved high-water mark, and a revocation sequence lower than the saved high-water mark. State updates must be atomic with acceptance and protected against rollback. This module does not provide that storage layer.

## Usage

```js
import { verifyOwnerSessionBundle } from './session-verifier.mjs';

const result = verifyOwnerSessionBundle(bundle, {
  ownerJwk: independentlyProvisionedOwnerPublicJwk,
  revocationJwk: independentlyProvisionedCustodianPublicJwk,
  expectedChallenge: challengePreviouslyIssuedAndStoredByThisVerifier,
  expectedAudience: 'authichain-session-verifier:v1',
  expectedAndroidPackage: 'com.authichain.remotecomputer',
  replayState: {
    usedChallengeIds: persistedConsumedChallengeIds,
    lastAcceptedHeartbeatSequence: persistedHeartbeatSequence ?? null,
    lastAcceptedRevocationSequence: persistedRevocationSequence ?? null,
  },
});

if (result.verdict !== 'proven') {
  // Fail closed. Do not activate remote control or represent ownership as proven.
}
```

The module has no network access and does not mint challenges, inspect Android windows, query a revocation service, provision keys, or persist replay state. The verifier operator must independently establish the challenge and key provenance.

## Verdict discipline

The only positive result is `proven`, and it requires every supplied proof to verify against independently pinned keys and expected policy. Every missing, malformed, expired, mismatched, stale, or invalid proof returns `not-proven`.

A positive cryptographic result still does not prove that the displayed Android window is the actual foreground OS window unless an independent Android-side attestation or trusted OS observation binds that window ID to the package. The current `windowId` is a signed claim, not an Android platform attestation.

## Explicit non-goals and open acceptance gates

- No private key generation or signing occurs in this module.
- No wallet, GitHub, Cloudflare, host, Android device, or network connection is accessed.
- No live revocation query is performed; the custodian snapshot is only as trustworthy as its independent provisioning and publication.
- No OS-level package/window attestation is implemented.
- No runtime identity is established by a caller-supplied string alone.
- No deployment, release, production authorization, or HOLD removal is implied.

Before production use, require independent cryptographic review, test vectors interoperable across at least two implementations, a trusted challenge issuer, durable anti-replay storage, independently operated revocation custody, and Android OS-level package/window evidence.
