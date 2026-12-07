# AgentZ owner delegation and independent revocation

Status: isolated implementation proposal; **not active in production**.

## Authority model

1. The owner is the Coinbase Smart Wallet recorded in the root-owned runtime
   trust configuration. It signs EIP-712 `AuthiChain AgentZ Delegation`
   statements. Verification uses ERC-1271 `isValidSignature(bytes32,bytes)`.
   A payment `payTo` EOA is never an owner key.
2. A delegation binds one AgentZ DID, one audience, an explicit list of
   `workflow:<id>` scopes, a nonce, a start time, and an expiry. Its lifetime
   is bounded by the local policy. The agent cannot issue, broaden, or renew it.
3. An organizationally independent revocation custodian signs Ed25519
   snapshots. A root-owned sequence floor prevents stale snapshots from being
   replayed. AgentZ has read-only access and no revocation-administration key.
4. The runner checks authorization before importing a handler, before every
   dispatch/retry, and again through `ExecutionContext.step` immediately
   before managed side effects. The consequence-gate commit path rechecks too.
5. Any missing, invalid, expired, out-of-scope, revoked, stale, or unavailable
   proof denies execution. No fallback to self-identity, environment claims,
   caller-supplied booleans, or AgentZ-generated signatures is allowed.

## Runtime trust mount

Provision only after owner and independent custodian are selected and their
keys/identities are verified. Mount the following files root-owned and
read-only; do not bake keys or trust configuration into the image:

- `/run/agentz/authority/authority.json`: `owner_wallet`, `chain_id` (Base
  8453), `agent_did`, `audience`, two RPC URLs hosted by distinct providers,
  `max_ttl_seconds`, `revocation_custodian_did`,
  `revocation_custodian_public_key` (base64 raw Ed25519 public key), and
  `revocation_max_ttl_seconds`.
- `/run/agentz/authority/delegation.json`: the exact delegation payload and
  the owner's ERC-1271 signature.
- `/run/agentz/revocation/snapshot.json`: custodian-signed revocation snapshot.
- `/run/agentz/revocation/minimum_sequence`: monotonic sequence floor,
  advanced by the independent custody process before each new snapshot is
  accepted. AgentZ must never write this file.

The two RPC hosts are required to agree on chain ID, owner contract presence,
and ERC-1271 signature validity. They are an availability/cross-check measure,
not proof of two independent legal custodians.

## Required adversarial acceptance tests

- Wrong wallet, invalid ERC-1271 signature, wrong chain, unavailable RPC,
  mismatched RPC result, wrong subject/audience, wrong nonce shape.
- Scope escalation, duplicate scope, expired/not-yet-valid grant, excessive
  lifetime, malformed or duplicate JSON keys.
- Revocation by exact delegation ID; invalid custodian signature; stale or
  future-dated snapshot; expiry; wrong custodian; sequence rollback; malformed
  list; missing files and symlink/mutable/non-root-owned mounts.
- Revoke between handler import and dispatch; revoke between managed steps;
  prove no protected action runs after revocation.
- Attempt direct handler side effects that bypass `ExecutionContext`; those
  handlers must be moved behind a capability-enforced executor or remain
  ineligible for live dispatch.

## Current limitations / explicit HOLD criteria

- No independent organization has accepted revocation custody yet. The
  custodian public key and identity must not be invented or self-assigned.
- The exact Coinbase Smart Wallet address and two independently operated RPC
  endpoints must be confirmed in owner-controlled configuration. This
  implementation does not infer the wallet from a payment address.
- The local minimum-sequence floor must be updated atomically by the external
  custodian synchronization process; a static floor is not sufficient for
  ongoing revocation.
- The current runner can recheck at managed `ctx.step` boundaries, but Python
  handlers that perform direct network, filesystem, process, or financial
  effects without that boundary are not yet protected against in-flight
  revocation. They must be denied live execution until moved behind a
  capability-enforced executor.
- The code in this branch is not deployed, no production keys were created or
  used, and no live delegation has been issued. Runtime HOLD remains.

## Intention

Delegation is permission to perform only the named task, not ownership.
Revocation is an independent stop authority, not an advisory signal.
The system must prefer an honest denial over pretending authority exists.
