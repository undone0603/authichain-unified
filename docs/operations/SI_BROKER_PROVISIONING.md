# SI Broker Provisioning and Activation Gates

This branch adds a remote broker implementation candidate. It is intentionally not active by default. Do not deploy or enable live dispatch until every prerequisite below has an attributable, independently checked artifact.

## Existing owner authority

The owner signing key remains local and DPAPI CurrentUser protected:

- Private key: `%LOCALAPPDATA%\AuthiChain\OwnerSigning\owner-ed25519.private.dpapi`
- Public key: `%LOCALAPPDATA%\AuthiChain\OwnerSigning\owner-ed25519.pub`
- Previously verified public-key fingerprint: `SHA256:EtU+0KFzTQ9hL1Sty5tsVcNAFm3I58x5yPquQrlPjHg`

Never upload, print, export, or copy the private key. Never substitute AgentZ's signing key, an SSH key, a Cloudflare token, or a service token for owner authority. Before configuring `SI_OWNER_PUBLIC_KEY_ED25519_B64`, export only the public key and retain the local verification receipt. The Worker pins the previously verified fingerprint in source and checks SHA-256 fingerprints over the raw 32-byte key, Ed25519 SPKI DER, and OpenSSH wire-format blob; if none match, it fails closed. The public key must decode to exactly 32 raw bytes.

## Required independent trust roots

The Worker requires all of the following:

1. `SI_OWNER_PUBLIC_KEY_ED25519_B64`: raw Ed25519 public key, base64 encoded; must match the owner's previously verified fingerprint. The owner key signs both the standing delegation and each one-use task grant.
2. `SI_APPRAISER_ATTESTATION_JWS`: an owner-signed attestation for a separate AuthiChain/AVA appraiser key, with `sub=authichain-appraiser`, `aud=authichain-si-broker`, scope `APPRAISE_SI_ACTION`, a unique `jti`, and bounded `nbf`/`exp`. The broker verifies appraisals with the key in this owner-attested record. It must not be AgentZ's key or the owner key. AVA is not currently established as a deployed independent appraisal service.
3. `SI_BROKER_SIGNING_PRIVATE_KEY_ED25519_B64`: broker-only Ed25519 PKCS#8 private key stored as a Cloudflare Worker secret. Its public key is pinned by AgentZ as `AUTHICHAIN_SI_BROKER_PUBLIC_KEY_ED25519_B64`.
4. `SI_SERVICE_TOKEN`: random service-to-service bearer token stored only as a Cloudflare Worker secret and AgentZ runtime secret.

The authority contract is v2. A reusable standing delegation is a separate owner-signed JWS (`schema_version=authichain-si-standing-delegation/1`) with its own revocable `jti`, exact `operation|target|mode` scope, audience, spend ceiling, `nbf`, and `exp` (maximum 90 days). It is not a replay nonce. Each scheduled task receives a separate owner-signed one-use task grant (`schema_version=2.0.0`) with a unique task ID, `replay_guard.jti`, nonce and `single_use=true`, plus the standing delegation JTI. At dispatch, AgentZ signs a fresh request JWS that binds both grant identities and has its own unique request JTI. The broker atomically consumes both the task-grant JTI and request JTI. Thus a consumed task grant cannot be replayed with a fresh AgentZ request. Revoking the standing delegation JTI stops all future tasks under that delegation. The broker also requires an owner-signed AgentZ attestation whose public key matches AgentZ's published `did:key`, and whose scope lists exact action triples. AgentZ signs only as AgentZ and cannot sign owner envelopes or delegations.

## Database activation

The Worker uses the existing Cloudflare D1 database `authichain-si` (database ID `53609a9e-168e-45a6-b566-d9a2444d5641`). Its observed schema currently contains `si_entitlements`, `si_events`, and `story_claims`; it does not yet contain broker nonce, revocation, or receipt tables.

Review and then apply `migrations/20261222_si_authoritative_broker.sql`. The migration adds:

- unique per-dispatch AgentZ request nonces;
- a revocation registry for tasks, attestations, delegations, approvals, and appraisals;
- action receipts with authorization and completion states.

Do not grant AgentZ direct write access to this D1 database. Only the broker Worker may consume nonces and write authoritative receipts. Revocation administration must be performed by a separate owner-controlled process.

## Activation sequence

1. Verify the owner public key against the known fingerprint without disclosing private material.
2. Establish and independently accept the separate AVA/AuthiChain appraiser signing key and its revocation process.
3. Provision broker signing keys and the service token; retain public-key and configuration evidence only.
4. Apply the reviewed D1 migration and verify unique constraints by concurrent replay tests.
5. Deploy the Worker without a public route; verify service authentication and all fail-closed tests.
6. Issue an owner-signed AgentZ attestation, a bounded standing delegation, and a fresh short-lived zero-spend task grant (schema 2.0.0) for the exact read-only probe scope.
7. Run a controlled read-only dispatch; independently verify broker authorization, D1 nonce consumption, signed completion receipt, and exact result digest.
8. Only after independent acceptance, expand to reversible low-risk actions with $0 spend and explicit target allowlists.
9. Keep external messages, public posts, payments, purchases, contracts, production deployment, credential changes, rights-affecting actions, and irreversible mutations outside standing autonomy; require a separate scoped owner approval and appraisal each time.

## Current state

No D1 migration has been applied. No Worker deployment or route change has been made. No owner public-key bytes, owner-signed appraiser-key attestation, broker signing key, or service token has been provisioned in Cloudflare. The Worker code pins the known owner fingerprint but is not activated. No owner-signed AgentZ attestation or task envelope is available in this branch. Therefore the runtime is not activated, and legacy live AgentZ/LaunchGovernor execution must remain HOLD. This document does not authorize key provisioning, database mutation, deployment, or expanding action scope.
