# AgentZ owner delegation registry ingress

**Implementation state:** source-only on the isolated owner-key-revocation branch. The migration is not applied and the Worker route is not deployed. This document is a contract for review and testing, not an authorization to sign or activate a mandate.

## Trust model

The Worker accepts an owner lifecycle event only after all of the following:

1. It performs a fresh, uncached GET of the public GitHub SSH-key inventory for \`undone0603\`.
2. It finds exactly one SSH authentication key with ID \`161710136\`.
3. It recalculates the OpenSSH SHA-256 fingerprint and requires the exact pinned fingerprint:
   \`SHA256:1lFH2QVYsQ0YbAVRHQJLz6DL1pdo6/RlGPaiGyCc8Lg\`.
4. It parses the OpenSSH detached signature, checks its format version, public-key blob, namespace, hash algorithm, Ed25519 algorithm and signature bytes, then verifies the signed canonical payload.
5. It validates the complete event schema, time limits, scope and mandate/revocation binding before the append-only insert.

An unavailable GitHub key source is not interpreted as a revoked key or as an active key: ingress and status return unavailable. A missing, duplicate or changed key record is denied. The status endpoint reports a delegation as revoked when the pinned owner key is no longer present in the current public inventory.

The OpenSSH signature namespaces are purpose-separated:

- Issuance / mandate: \`authichain-owner-delegation-v1\`
- Revocation: \`authichain-owner-revocation-v1\`

The implementation uses the existing OpenSSH \`ssh-keygen -Y sign\` mechanism. It does not create, enroll or rotate owner keys.

## Signed mandate payload

The exact UTF-8 bytes of \`signed_payload\` are signed. The file must be canonical JSON: object keys sorted lexicographically, no whitespace outside strings, safe integer numbers only, and no duplicate keys. Do not parse and reserialize a previously signed file before verification.

Required fields for issuance:

| Field | Required value or constraint |
|---|---|
| \`schema\` | \`authichain.host-runtime-mandate/1\` |
| \`event_type\` | \`owner_delegation.issued\` |
| \`owner_principal\` | \`github:undone0603\` |
| \`owner_key_id\` | \`161710136\` |
| \`owner_key_fingerprint\` | Exact pinned fingerprint above |
| \`delegation_id\` | Unique 8–128 character safe identifier |
| \`delegate_did\` | Validated DID string |
| \`host_id\` | Exact host identifier; never inferred by the registry |
| \`runtime_identity_sha256\` | SHA-256 digest of the independently identified runtime |
| \`scope\` | \`host-runtime-evidence-only\` |
| \`audience\` | \`agentz://execution-boundary/v1\` |
| \`issued_at\`, \`expires_at\` | UTC ISO-8601 timestamps; issuance must be fresh and TTL must not exceed 24 hours |
| \`allowed_actions\` | Exactly \`["collect_host_runtime_evidence"]\` |
| \`prohibited_actions\` | Exactly the prohibited set below |
| \`spend_limit_usd\` | \`0\` |
| \`redelegation_allowed\` | \`false\` |
| \`revocation_reference\` | \`https://authichain.com/api/agentz/delegations/{delegation_id}/status\` |

The prohibited set is exact and ordered:

\`payments\`, \`contracts\`, \`treasury\`, \`production_release\`, \`credential_management\`, \`key_enrollment\`, \`service_restart\`, \`gate_change\`, \`other_hosts_or_artifacts\`, \`subdelegation\`.

The issuance event's \`mandate_sha256\` is the SHA-256 of the exact signed payload bytes. The registry retains the exact signed payload and SSHSIG so an independent verifier can reproduce the digest and signature check.

## Signed revocation payload

A revocation payload uses schema \`authichain.host-runtime-revocation/1\` and event type \`owner_delegation.revoked\`. It repeats the owner/key identity, delegation ID, delegate DID, host ID, runtime digest, scope, audience, original \`issued_at\` and \`expires_at\`, and original \`mandate_sha256\`. It adds a fresh \`effective_at\`, a reason code, and the same delegation-specific revocation reference.

The Worker reads the original issued event and requires every binding field and the mandate digest to match exactly before inserting a revocation event. The database trigger independently compares those same grant bindings. A revocation event cannot create or revoke an unknown delegation.

## Endpoints

- \`POST /api/agentz/delegations/events\`: body contains exactly two fields: \`signed_payload\` (the exact canonical JSON as a string) and \`signature_ssh\` (the complete OpenSSH armored detached signature). Successful verification appends one event; replays/conflicts are rejected.
- \`GET /api/agentz/delegations/{delegation_id}/status\`: reads the durable current-status view and rechecks the pinned GitHub key on every request. Unknown records remain unknown; unavailable sources remain unavailable. Responses are no-store.

For local signing, use the existing private key only on the secure signer that holds it. Example command shape:

\`\`\`bash
ssh-keygen -Y sign \\
  -f "<path-to-existing-gemini-private-key>" \\
  -n authichain-owner-delegation-v1 \\
  host-runtime-mandate.canonical.json
\`\`\`

For a revocation payload, change the namespace to \`authichain-owner-revocation-v1\` and sign the exact revocation payload file. Keep the private key and passphrase on the signer. Do not sign a sample, placeholder, stale, or unreviewed mandate.

## Database trust limitation

The migration grants the Worker’s Supabase \`service_role\` credential permission to insert. PostgreSQL constraints and triggers enforce binding and append-only behavior, but PostgreSQL does not cryptographically verify SSHSIG. A holder of the \`service_role\` credential can bypass Worker signature verification and directly insert forged rows. Therefore:

- The service-role secret is a privileged trust boundary and must remain only in the intended Worker secret store.
- The current migration and route are not independently trusted until the credential’s actual access surface is audited.
- A truly DB-enforced owner signature requires a separate trusted verification primitive or a narrower database-ingress credential design; do not describe the table alone as tamper-proof.
- No migration application, Worker deployment, mandate signing, or AgentZ activation is implied by this source code.

## Acceptance still required

Before this registry is treated as operational authority, independently test the migration on PostgreSQL, inspect effective Supabase grants and triggers, verify the live Worker-only secret boundary, exercise concurrent revoke-vs-effect claims, and reproduce signed event verification from exported evidence. AgentZ remains on HOLD until its separate runtime identity, owner delegation, final-effect enforcement and acceptance gates pass.


## Independence limitation

The configured revocation reference is hosted at `authichain.com` and backed by the same AuthiChain Worker/Supabase stack that ingests the signed mandate. It is durable application storage, but **it is not an independently administered revocation authority**. It does not satisfy the independent-revocation acceptance gate on its own. An external, independently controlled witness/registry or an already-existing owner-controlled immutable public record must be selected and verified before the reference can be represented as independent. Do not use this endpoint as the final mandate's claimed independent authority until that gap is closed.

## Python / Worker authorization alignment (source state)

`agentz/core/host_delegation.py` is now the Python bridge for this Worker contract. It verifies the exact owner-signed canonical payload with OpenSSH SSHSIG against the live pinned owner key, validates the published AgentZ delegate DID, verifies workflow/effect/request scope, requires an injected host/runtime identity provider, checks the Worker status, and requires an independently administered revocation witness.

At the final effect boundary it rechecks the mandate, owner-key state, host/runtime identity, independent witness and Worker status, then signs a one-use claim with the existing AgentZ key at `AGENTZ_KEY_DIR/agentz.ed25519.pem`. The loader refuses any key that does not match AgentZ's already-published `did:key`; it never generates or enrolls a key. The AgentZ host sends the signed claim to the Worker and does not receive or store Supabase service-role credentials.

The runner now requires a preflight-capable authorizer for live execution. A bare callback is insufficient. The host authorizer's `preflight(workflow)` validates the mandate and execution identity before handler dispatch; its callable final-effect hook revalidates immediately before the effect.

The Worker claim route currently returns `INDEPENDENT_REVOCATION_UNAVAILABLE` by design because no independent witness provider has been selected. Thus the Python bridge is fail-closed but cannot authorize a real effect yet. This is intentional.

## Explicit integration blockers (current source state)

This Worker registry contract is not yet wired into AgentZ's Python effect verifier. The existing \`agentz/core/delegation.py\` currently verifies a different grant schema with a base64-encoded raw Ed25519 signature, and \`agentz/core/delegation_state.py\` expects a Supabase REST credential. The new Worker mandate is a canonical host/runtime mandate signed as OpenSSH SSHSIG. Those are not interchangeable. Until a separately reviewed adapter reconciles the exact same mandate bytes, signature format, host/runtime binding, status lookup and atomic claim path, the Worker registry must not be treated as the authority source for AgentZ execution.

In particular:

- Do not place the Supabase \`service_role\` key on the AgentZ host. The Python REST state adapter that accepts that credential is an implementation/test seam, not an approved runtime configuration.
- The runtime must independently measure its current host ID and runtime identity digest and compare them to the signed mandate before authorizing an effect. A signed string that merely *states* a host identity is not proof that the running process is that host.
- The final effect claim needs to use the same verified mandate digest and delegation ID that the Worker registry stores. The claim operation must serialize with owner revocation, and a claim response must be bound to the exact operation and must not be reusable.
- An event inserted directly by a Supabase service-role credential bypasses Worker-side signature verification. The actual service-role secret access surface must be audited before calling the registry independently protected.
- PostgreSQL-engine tests do not demonstrate production Supabase grants, secret custody, Cloudflare routing, or Worker deployment behavior.

These are hard acceptance gates, not implementation details to waive. A passing signature or registry test does not release the runtime HOLD.
