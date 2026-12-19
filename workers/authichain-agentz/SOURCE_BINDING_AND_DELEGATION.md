# AgentZ source binding and live-action delegation

This is a fail-closed runtime contract, not a launch authorization.

## Source identity

- Every API image build must pass `AGENTZ_BUILD_SOURCE_SHA` as the exact 40-character lowercase Git commit SHA.
- The Dockerfile bakes that value into `/app/agentz-build.json` as a root-owned, read-only file.
- The Cloudflare Worker must provide `AGENTZ_SOURCE_SHA`; `containerEnvFromBindings` forwards it into the container.
- FastAPI startup refuses to serve if the runtime value is missing, malformed, or different from the embedded image value.
- The AgentZ Python source tree is root-owned/read-only in the image; only designated runtime state directories remain writable.

## Owner-signed delegation

Live workflow execution is denied unless all of these are configured and valid:

- `AGENTZ_OWNER_PUBLIC_KEY`: base64-encoded raw 32-byte Ed25519 public key pinned by the owner. AgentZ never receives or creates the private key.
- `AGENTZ_DELEGATION_FILE`: mounted JSON envelope with exactly `payload` and `signature` fields. The signature is Ed25519 over UTF-8 canonical JSON (`sort_keys=true`, compact separators, no ASCII escaping).
- Delegation payload has exactly `delegation_id`, `workflow_id`, `source_sha`, `request_id`, `issued_at`, and `expires_at`.
- `AGENTZ_REVOCATION_FILE`: separately owner-signed envelope. Its payload has exactly `revoked_delegation_ids`, `updated_at`, and monotonic `sequence`.
- `AGENTZ_REVOCATION_SEQUENCE`: owner-pinned expected sequence; a valid but stale signed snapshot is rejected.
- `AGENTZ_REPLAY_DIR`: persistent, non-symlink, non-group/world-writable directory for atomic one-shot request claims.

A delegation is limited to one exact workflow, source SHA, and request ID; it is valid for at most one hour. The replay claim is written before context fetchers or handlers run. Reusing the same delegation/request pair is rejected.

## Provisioning and acceptance blockers

No owner public key, delegation, revocation document, replay-store mount, or Cloudflare binding is provisioned by this change. The current Cloudflare Container configuration does not yet demonstrate durable mounting for the delegation files and replay ledger. Do not set a fake key, synthesize owner consent, or start the container to work around that gap. Live execution remains HOLD until an owner-controlled key is pinned, the signed documents and durable storage are provisioned, the exact source SHA is built and forwarded, and independent security review accepts the design.

The local replay ledger is a runtime defense, not independent custody: a compromised runtime with write access to that directory could tamper with its own replay markers. Production acceptance requires that store to be protected by a separately controlled durable service or equivalent boundary. Tests use ephemeral keys only and do not establish owner authorization.

## Direct API actions

The API bearer token remains caller authentication; it is not owner authorization. Direct side-effecting POST handlers require the same signed one-shot grant with an operation-specific `workflow_id` value of `api:<operation>` and the `X-AgentZ-Request-ID` header. Protected operations include product creation, scan/reward, redemption, session-credential injection, browser task/navigation, notary, research, protected/evidence GitHub dispatch, code proposal, draft PR, voice/vision observation, and live architect/governor cycles. Live `/workflows/{workflow_id}/run` continues to enforce the grant at `runner.execute`; the request ID may be supplied in the header or body, but if both are present they must match. Dry-run architect/governor calls do not consume live grants. `/launch/sse/session` is exempt because it only mints a short-lived authenticated read-only EventSource cookie.

Direct API routes currently use the same local file replay prototype. They are not accepted for production until the separate broker/database design in `docs/security/agentz-replay-store/` is implemented and independently tested.

## Durable replay broker (implemented; production HOLD)

Live API mutations and live workflow actions now consume a one-shot claim through the separate HTTPS replay broker. Configure `AGENTZ_REPLAY_BROKER_URL`, `AGENTZ_REPLAY_BROKER_TOKEN`, the pinned `AGENTZ_OWNER_PUBLIC_KEY`, signed delegation/revocation file paths, and the expected revocation sequence only after the broker and its dedicated Postgres store have been independently provisioned. The AgentZ container must never receive `DATABASE_URL`, a Postgres credential, the broker admin credential, or the owner private key. Missing configuration, broker/database errors, or ambiguous timeouts deny the action; there is no local replay fallback. See `docs/security/agentz-replay-store/README.md` and `services/agentz-replay-broker/README.md`. Local Postgres integration tests do not constitute production provisioning or acceptance.
