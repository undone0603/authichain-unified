# Evidence checkpoints: append-only and timestamped

This directory is the durable record of externally observable milestones, public scores, independent verifications and release decisions. It is not a marketing timeline.

## Record model

Create a new checkpoint for each material milestone or periodic score review. Never rewrite an old observation to make it appear current. Correct a mistake by adding a follow-up record that identifies the superseded claim and explains the correction.

Every claim must be classified as one of:

- **Source assertion:** a publisher or vendor says something is true.
- **External observation:** a public endpoint or third-party service returned a value at a recorded time.
- **Self-test:** AuthiChain-controlled code or infrastructure passed its own test.
- **Owner-reported staging test:** a separately implemented verifier was run by the owner against staging bytes; not third-party acceptance.
- **Independent verification:** a separately controlled verifier reproduces a result against identified bytes and records its own operator, environment, method, time and output digest.
- **Buyer acceptance / settlement / fulfillment:** each is a separate commercial event and needs its own buyer-authorized evidence.

Keep the source's event/scoring time separate from the time AuthiChain observed or recorded it. Use RFC 3339 timestamps with UTC and, where useful, the local offset. Preserve source URLs, exact commit or artifact identifiers, SHA-256 values, tool versions, raw response artifacts or redacted extracts, and verification limits.

Do not turn a self-test into independent verification. A valid signature proves control of a key and integrity of signed bytes, not the truth of the claim. A timestamp proves that a digest existed no later than the trusted timestamp; it does not prove content truth, authorship, operator independence, buyer intent or fulfillment.

## OpenTimestamps procedure

For a finalized checkpoint JSON file, use the official OpenTimestamps client on a network-enabled, credential-isolated executor. The file's contents need not be sent to the calendar; the client submits a digest.

~~~bash
ots stamp docs/evidence/checkpoints/<checkpoint>.json
# Preserve the generated detached proof beside the exact file:
# docs/evidence/checkpoints/<checkpoint>.json.ots

# After the calendar's Bitcoin commitment is available:
ots upgrade docs/evidence/checkpoints/<checkpoint>.json.ots
ots verify docs/evidence/checkpoints/<checkpoint>.json
sha256sum docs/evidence/checkpoints/<checkpoint>.json
sha256sum docs/evidence/checkpoints/<checkpoint>.json.ots
~~~

Only mark a checkpoint anchored_and_verified after ots verify succeeds against the exact JSON bytes and the detached .ots proof is committed. Pending calendar responses are **pending**, not Bitcoin-confirmed timestamps. Record the proof SHA-256, calendar/attestation details, Bitcoin block details where available, verification time, client version and verifier identity in a subsequent append-only record.

The existing AgentZ notary code can produce an additional EdDSA-signed notary statement when its published identity key is available. That signature is a separate identity statement and must not be confused with the OpenTimestamps proof. Do not reuse the receipt key as the A2A Agent Card key. Do not put private keys, bearer tokens, customer records or unredacted sensitive source material in this directory.

## Independent verification

Where a local Bitcoin Core verifier is used, retain its exact result and state its limitation: a successful comparison to one configured node does not establish the operator's independence or the node's historical validation provenance. For independent verification, a second operator should verify the artifact and proof in a separately controlled environment, publish its own output digest, and identify the exact inputs.

## Release and publication boundary

Evidence documentation and public score snapshots do not authorize production deployment, key provisioning, external outreach, buyer commitments, settlement, or fulfillment. Preserve explicit approval gates for those actions. A missing proof remains missing; do not fabricate a signature, timestamp, block height, score or acceptance.
