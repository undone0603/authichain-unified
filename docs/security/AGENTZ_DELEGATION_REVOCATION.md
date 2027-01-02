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
4. The runner checks owner delegation and revocation before importing a handler
   and before each dispatch/retry. `ExecutionContext.step` and consequence-gate
   commits recheck authority before managed effects.
5. A separate execution-boundary guard currently denies **all handler dispatch
   in every mode**, including dry-run, because handlers can bypass `ExecutionContext`
   with direct Python network, filesystem, subprocess, or database calls. This
   prevents a valid delegation from accidentally activating uncontained code.
6. Any missing, invalid, expired, out-of-scope, revoked, stale, or unavailable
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

## Execution boundary status

The current fail-closed boundary is a safety fence, not yet an operational
capability broker. It prevents handlers from running at all until the broker
exists. The next implementation stage must add a separate OS-isolated worker
with no ambient network access, no inherited API secrets, read-only code/root
filesystem, and a narrowly mounted Unix-domain socket to a broker. The broker
must expose named operations only (never arbitrary shell, URL fetch, Python,
or filesystem access), validate the signed delegation and fresh revocation
state on every operation, bind each operation to workflow scope and payload,
and return signed receipts. The worker must not be able to connect around the
broker. Migrate one low-risk read-only workflow first, then prove network,
filesystem, process, and direct-handler bypass attempts are denied.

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
- The repository identifies Coinbase Smart Wallet `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` as the owner/tax wallet. This is a candidate trust root, not proof of AgentZ delegation. The owner must personally authorize the exact EIP-712 delegation through that wallet. The verifier uses Coinbase Smart Wallet ERC-1271 `SignatureWrapper(ownerIndex, signatureData)` encoding; the wallet applies its own replay-safe hash. Two HTTPS RPC providers must be selected and independently operated.
- The local minimum-sequence floor must be updated atomically by the external
  custodian synchronization process; a static floor is not sufficient for
  ongoing revocation.
- The execution boundary denies every handler in every mode until an isolated
  worker and capability broker are implemented and tested. No handler is
  considered safe merely because it claims to support dry-run.
- On 2026-12-07 the human owner explicitly confirmed personal control of
  Coinbase Smart Wallet `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` on Base
  (8453) and designated it as the permanent AuthiChain owner-signing authority.
  This is a recorded human attestation, not cryptographic proof. A fresh
  non-spending owner-control challenge must still be signed and independently
  verified through ERC-1271 on two distinct Base RPC providers before the
  owner trust root is marked cryptographically verified.
- Independent public Base RPC read verification completed 2026-12-07 against
  `https://mainnet.base.org` and `https://base-rpc.publicnode.com`. Both reported
  chain ID 8453, identical 61-byte deployed proxy code, owner count 3, and the
  same owner-slot contents at indices 0–2. Index 0 is a 64-byte public-key
  owner (WebAuthn/passkey form); indices 1 and 2 are 32-byte ABI-encoded
  Ethereum-address owners. Both returned the Coinbase Smart Wallet EIP-712
  domain: name `Coinbase Smart Wallet`, version `1`, chain ID `8453`, and
  verifying contract equal to the designated wallet. The providers were at
  Base blocks 67504820 and 67504823 respectively. This independently confirms
  contract configuration and read consistency, **not human control of any
  individual owner key**.
- The owner-control proof is a separate, non-operational challenge; it must not
  reuse the operational delegation signature as a grant of workflow authority.
  ERC-1271 verification must include Coinbase's replay-safe hash and the
  correct `SignatureWrapper(ownerIndex, signatureData)`. The owner index and
  signature type must match one of the on-chain owner slots; no index is
  presumed.
- The code in this branch is not deployed, no production keys were created or
  used, and no live operational delegation has been issued. Runtime HOLD remains.

## Intention

Delegation is permission to perform only the named task, not ownership.
Revocation is an independent stop authority, not an advisory signal.
The system must prefer an honest denial over pretending authority exists.
