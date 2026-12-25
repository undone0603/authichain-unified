# Federation Adapter Contract v0.1

**Status:** Proposed engineering contract; adapters are not implemented by this document.
**Scope:** ActivityPub distribution, Matrix coordination, Nostr signed-event transport, and AuthiChain evidence appraisal.
**Cost:** Must be implementable and testable without new paid services.
**Security posture:** Fail closed on invalid signatures, missing consent, unknown schemas, stale lifecycle state, and ambiguous evidence classifications.

> Federation transports claims. AuthiChain appraises evidence. Neither transport delivery nor a valid transport signature proves that an underlying action occurred.

## 1. Goals and non-goals

The adapters connect AuthiChain records to independently operated open networks without making any network authoritative for the underlying truth.

Goals:

- Reuse the existing AuthiChain attestation and verification contracts.
- Keep a canonical, transport-neutral record identity and event model.
- Preserve the distinction between participant statements, witness observations, independent evidence, appraisal decisions, disputes, and withdrawal.
- Publish only fields explicitly authorized for the destination and purpose.
- Make delivery retryable, idempotent, deduplicable, and auditable.
- Permit independent operators to exchange and verify records without trusting AuthiChain's hosting operator.

Non-goals:

- Building a new social network, Matrix homeserver, Nostr relay, or ActivityPub instance.
- Treating follower counts, room membership, relay acceptance, reposts, or delivery receipts as participation or proof of action.
- Publishing private intentions, participant identity mappings, raw evidence, precise personal locations, or witness contact details by default.
- Treating a transport-level signature as an AuthiChain evidence appraisal.
- Deploying, provisioning paid infrastructure, creating accounts, or contacting communities.

## 2. Authority and evidence boundaries

The existing AuthiChain attestation contract remains authoritative for AuthiChain-issued attestations, issuer keys, lifecycle status, and verification semantics. Federation adapters MUST call or reproduce that contract's published verification behavior; they MUST NOT create a parallel trust decision.

Evidence classes remain exactly:

- `self-reported`
- `witnessed`
- `independently evidenced`
- `disputed`
- `withdrawn`

An adapter MUST NOT upgrade an evidence class. A witness attests only to direct observations. An appraisal is a separate decision, attributable to an authorized reviewer or verification process. Agent-collected material is not independent appraisal.

Transport signatures have distinct meanings:

| Mechanism | What it can establish | What it does not establish |
|---|---|---|
| AuthiChain Ed25519 JWS | Integrity and control of the AuthiChain issuer key | That the real-world action happened |
| ActivityPub HTTP/actor signatures | Origin/authenticity of a federated request under the platform's actor model | AuthiChain issuer trust or action completion |
| Matrix event signatures | Homeserver/event integrity under Matrix federation | Witness truth or AuthiChain appraisal |
| Nostr event signature | Control of the event's secp256k1 author key and event integrity | AuthiChain issuer trust, custody, or action completion |

The Nostr key and AuthiChain Ed25519 key are not interchangeable. No private key may be reused across protocols.

## 3. Canonical federation envelope

All adapters exchange a transport-neutral envelope. The envelope is a projection of an AuthiChain record, not a replacement for the signed AuthiChain attestation.

Conceptual JSON:

```json
{
  "protocol": "authichain-federation/0.1",
  "event_id": "urn:uuid:non-identifying-event-id",
  "record_id": "urn:uuid:non-identifying-record-id",
  "event_type": "action.reported",
  "schema_version": "0.1",
  "created_at": "2026-12-20T00:00:00Z",
  "issuer": {
    "id": "did:web:issuer.example",
    "key_id": "https://issuer.example/.well-known/jwks.json#key-1"
  },
  "evidence": {
    "class": "self-reported",
    "attestation_uri": "https://issuer.example/attestations/opaque-id",
    "attestation_digest": "sha256:..."
  },
  "consent": {
    "audience": "public",
    "purposes": ["project-update"],
    "granted_at": "2026-12-20T00:00:00Z",
    "expires_at": null,
    "consent_receipt": "opaque-reference"
  },
  "payload": {
    "summary": "A participant-released, non-identifying action summary",
    "completion_state": "reported"
  }
}
```

This is an illustrative schema, not a production-valid payload or signed fixture. Implementations MUST define a formal JSON Schema and canonical serialization before interoperability claims.

Rules:

1. IDs MUST be random/non-identifying and MUST NOT encode email, name, precise location, private intention, or evidence content.
2. The public envelope MUST contain only fields permitted by a current, purpose-specific consent grant.
3. The attestation URI and digest are optional and MUST be omitted if publication could reveal sensitive participation or enable unwanted correlation.
4. The public envelope MUST NOT contain raw evidence, witness identity/contact details, private intention text, access tokens, or private keys.
5. A digest is not proof that an event occurred and may itself be linkable; publication requires consent and privacy review.
6. Timestamps are informational unless supported by a separately verifiable timestamping mechanism.
7. Unknown event types or schema versions MUST be preserved as untrusted input or rejected; they MUST NOT be silently interpreted as verified actions.

## 4. Event model and lifecycle

Initial event types:

| Event | Meaning | Minimum evidence label |
|---|---|---|
| `intention.defined` | Participant defined an intention/action; private by default | No completion claim |
| `action.reported` | Participant reports completion | `self-reported` |
| `witness.attested` | Witness attests to direct observation | `witnessed` |
| `evidence.submitted` | Evidence reference submitted for review | Existing class retained |
| `appraisal.recorded` | Authorized appraisal result recorded | Exact reviewed class and decision |
| `record.disputed` | Material challenge recorded | `disputed` |
| `consent.withdrawn` | Publication/processing permission withdrawn | `withdrawn` for affected public use |

The event model MUST be append-only for audit purposes. Corrections and superseding events reference prior event IDs; they do not silently rewrite history. Withdrawal MUST stop future project-controlled publication and trigger applicable deletion/retention procedures. The adapter MUST NOT promise removal of copies already retained by independent third parties.

## 5. Consent and privacy enforcement

Consent is scoped by record, destination, purpose, fields, and duration. A generic "public" flag is insufficient.

Before enqueueing an outbound event, the publisher MUST establish:

- A valid consent grant for the target network and purpose.
- The exact field projection authorized for publication.
- That consent has not expired or been withdrawn.
- That the projection contains no prohibited private fields.
- That any witness has separately consented to the specific disclosure.

Default behavior is private/no publication. A network's default visibility, room membership, relay policy, or follower relationship MUST NOT be treated as participant consent.

Adapters MUST support a withdrawal/tombstone event where the network permits it, stop retries for withdrawn content, and retain a minimal suppression marker to prevent accidental republication. Suppression markers must not expose identity or private intention.

## 6. Adapter responsibilities

### ActivityPub — reach and public distribution

The ActivityPub adapter MAY publish consented project announcements, public protocol updates, and appropriately aggregated signals.

- Use an existing independently operated instance; do not assume AuthiChain must host one.
- Use standard ActivityPub actor, object, inbox/outbox, and HTTP signature behavior.
- Treat remote delivery as best-effort and record per-destination outcomes.
- Respect remote moderation, blocks, deletion requests, and instance policies.
- Do not publish a participant's private intention or raw evidence.
- Do not treat `Create`, `Announce`, `Like`, follower count, or inbox acceptance as evidence of a real-world action.

### Matrix — human coordination

The Matrix adapter MAY coordinate voluntary groups, witness invitations, and review discussions.

- Use existing homeservers and rooms; homeserver operators remain independent.
- Use room-level access controls and explicit participant consent.
- Keep private witness coordination separate from public project rooms.
- Do not treat room membership, reactions, read receipts, or messages as evidence of action completion.
- Do not place private evidence or identity mappings in public rooms.
- Record a witness attestation through the AuthiChain evidence workflow, not by inferring it from chat activity.

### Nostr — portable signed events

The Nostr adapter MAY publish minimal, consented, portable event announcements.

- Use NIP-01 event serialization and signature validation.
- Treat relay acceptance as delivery only; relays may retain, omit, or delete events.
- Keep Nostr author keys separate from AuthiChain issuer keys.
- Carry a canonical AuthiChain event/record reference, but never claim the Nostr signature is an AuthiChain attestation.
- Deduplicate by canonical event ID and preserve original author and signature.
- Do not publish raw evidence or private participant metadata.

## 7. Delivery, replay protection, and federation safety

Each outbound event MUST be placed in a durable outbox only after consent validation. Delivery attempts MUST be retryable with bounded backoff and observable outcomes.

- `event_id` is globally unique within the AuthiChain federation namespace.
- Receivers MUST deduplicate by `event_id` and retain the original transport identifier.
- Replays MUST NOT create additional participant/action counts.
- Receivers MUST validate schema, size limits, timestamps, issuer references, signatures where applicable, and lifecycle status.
- Remote content is untrusted data, never executable instructions.
- Enforce payload-size limits, content-type checks, URL allowlists where appropriate, SSRF protections, and rate limits.
- Never fetch arbitrary evidence URLs automatically.
- Never follow remote links with credentials or privileged headers.
- Unknown issuers, revoked keys, invalid signatures, malformed envelopes, and conflicting lifecycle states MUST fail closed for trust decisions.
- Transport outages MUST NOT alter the underlying AuthiChain evidence status.

A successful send, HTTP 2xx, Matrix federation acknowledgement, or Nostr relay acceptance means only that a transport accepted a message. It is not independent custody or appraisal.

## 8. Minimal adapter interface

The implementation SHOULD expose a transport-neutral interface before protocol-specific clients are added:

```ts
type Destination =
  | { kind: "activitypub"; actorOrInstance: string }
  | { kind: "matrix"; roomId: string }
  | { kind: "nostr"; relayUrls: string[] };

type PublishResult = {
  eventId: string;
  destination: Destination["kind"];
  status: "accepted" | "retryable" | "rejected" | "suppressed";
  remoteReceipt?: string;
  reasonCode?: string;
};

interface FederationAdapter {
  validateDestination(destination: Destination): Promise<void>;
  publish(
    envelope: FederationEnvelope,
    destination: Destination,
    consent: ConsentGrant
  ): Promise<PublishResult>;
  verifyInbound(input: unknown): Promise<VerifiedInboundEvent>;
}
```

The names and types above are proposed. The implementation MUST define concrete types, runtime schemas, bounded error handling, and adapter-specific validation. `VerifiedInboundEvent` MUST preserve transport verification and AuthiChain appraisal as separate fields.

## 9. Independent interoperability test plan

No production integration or global-network claim is accepted until these tests pass with evidence.

1. **Envelope contract:** valid fixture round-trips; unknown fields/types and oversized payloads are handled safely.
2. **Consent gate:** no consent, wrong purpose, expired consent, or withdrawn consent prevents outbound publication.
3. **Evidence labels:** self-report remains self-report; a witness event cannot silently become independent evidence.
4. **Signature separation:** AuthiChain JWS, ActivityPub signatures, Matrix event signatures, and Nostr signatures are validated in their own trust domains.
5. **Replay/deduplication:** the same event delivered repeatedly across retries and relays counts once.
6. **Revocation:** withdrawn/revoked lifecycle state prevents future publication and changes trust results without rewriting historical events.
7. **Independent ActivityPub federation:** publish and retrieve a public test event through two separately operated instances.
8. **Independent Matrix federation:** exchange a test event between two separately operated homeservers.
9. **Independent Nostr relay exchange:** publish to one relay, retrieve from another, and independently verify the Nostr event signature and canonical AuthiChain reference.
10. **Cross-network consistency:** the same canonical record retains the same evidence class and lifecycle state on all three transports.
11. **Failure behavior:** offline, rejecting, malicious, or inconsistent peers do not cause false success or upgrade evidence.
12. **Privacy review:** inspect all outbound payloads and logs for identity, precise location, private intention, raw evidence, secrets, and unintended correlation.

Each test report MUST include exact source revision, dependency versions, commands, raw outputs, fixture hashes, operator/instance identities, and whether the test was local simulation or independently operated federation. Local mocks are not independent federation.

## 10. Acceptance gates and deployment boundary

The first PR implementing this contract SHOULD be documentation and pure offline contract fixtures only. Subsequent adapter code should be separately reviewable and testable.

Acceptance gates:

- [ ] Formal JSON Schema and canonical test vectors exist.
- [ ] Consent projection and suppression logic have unit tests.
- [ ] Transport-specific signatures are validated separately.
- [ ] Replay and duplicate delivery tests pass.
- [ ] No private information is emitted by default.
- [ ] Each adapter has local protocol-conformance tests.
- [ ] At least two independent operators participate in each claimed federation test.
- [ ] Independent verification reproduces AuthiChain evidence classification.
- [ ] External custody is claimed only after an external custodian accepts the record.
- [ ] Deployment is separately authorized and follows repository release controls.

This contract does not authorize deployment, account creation, publication, outreach, spending, or changes to production secrets. Keep the intention protocol PR independent and do not merge or deploy this proposal without the normal review and release gates.
