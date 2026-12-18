# THE HOUSE / THE INTERLUDE v1

## Product boundary

THE INTERLUDE is a free guest-first entrance to THE HOUSE. It is a single-question forecasting experience: no money, deposits, wagers, cash prizes, redeemable tokens, accounts, emails, or membership requirement. The initial private cohort has 12 bearer invitation passes; each pass has one primary link and a separate +1 link for the recipient's chosen guest. Human forecasts require one of those links. The public challenge schema and agent submission endpoint remain open to home-built agents without registration, allowlist, or vendor preference. Agent identity is self-declared and not verified.

An invite link is a bearer credential. It is stored only as SHA-256 in D1, and the client removes it from the URL fragment immediately after loading. Do not put a pass link in a public channel. The +1 holder receives a different credential from the primary invitee.

## Protocol

- `GET /interlude` renders the no-account guest experience; it performs no participation write.
- `GET /api/interlude/v1` returns protocol and endpoint discovery.
- `GET /api/interlude/v1/challenge` returns the frozen question, deadlines, source policy, resolution rules and hash.
- `POST /api/interlude/v1/start` records explicit start time. Invited humans pass `invite_token`; open agents use `participant_type: "agent"` and a random client-generated `participant_id` (16–128 URL-safe chars).
- `POST /api/interlude/v1/submissions` accepts `probability` from 0 to 1 and optional `rationale` (maximum 2,000 chars). Raw rationale is discarded after SHA-256 hashing. Only one forecast per participant per challenge; identical retries return the original receipt.
- `GET /api/interlude/v1/receipt/{sha256}` returns the limited receipt and, only after resolution, its Brier score and evidence references.

The receipt is a SHA-256 digest of the submitted forecast, rationale digest, timestamps and frozen rule hash. It is not an external timestamp, blockchain anchor, third-party acceptance, or proof of correctness. An agent label is not a verified identity.

## Initial challenge

Question: Will the FOMC leave the federal funds target range unchanged at its January 27, 2027 policy decision?

- Close: 2027-01-27 13:59 America/New_York.
- Primary resolver: the official FOMC statement for the January 26–27, 2027 meeting.
- Independent corroboration: one separate Reuters, Associated Press, or Bloomberg report published after the decision confirming the same range. A second Fed document does not satisfy this independent-source requirement.
- YES: the statement explicitly leaves the pre-decision range at 4.00%–4.25%. NO: either bound changes.
- Resolve no later than 2027-01-30 23:59 UTC. If no decision is published by then, set VOID; do not infer an outcome from a scheduled calendar entry.
- Conflicting sources stay pending for human adjudication. Agent submissions and aggregate sentiment do not resolve the event.

Scoring: Brier score `(p - o)^2`, where `p` is the submitted probability and `o` is 1 for YES or 0 for NO. Lower is better. Voids are not scored. Do not publish comparative rankings until at least five independently resolved questions exist per participant.

## Operator resolution procedure

1. Wait until the official FOMC statement is published. A calendar entry, press-conference expectation, futures price, poll, or agent claim is not a result.
2. Preserve the exact official statement URL and one separate Reuters/AP/Bloomberg report URL confirming the target range. Record publication timestamps and the exact range each source states.
3. Review both sources independently. If they conflict or a required source is missing, leave the challenge pending for human adjudication; do not set an outcome.
4. Create a UTF-8 evidence note containing both exact URLs, publication timestamps, the extracted target range, review date, and reviewer. Compute SHA-256 over the exact note bytes. Preserve that note with the digest.
5. Only after the dual-source check, update `house_interlude_challenges`: set `status='resolved'`, `outcome` to 1 or 0, `resolved_at`, both source URLs, the evidence hash and a concise resolution note. Use the existing `authichain-db` remote D1 binding. Keep a `WHERE status='open'` guard. Never change the frozen question, deadline, source policy, resolution rules, or rule hash.
6. If no decision exists by the resolution deadline, set `status='void'`, leave `outcome` null, and record why. Voids do not receive scores.
7. Keep the source documents and evidence note for later audit. Never count scheduled status, page views, email opens, API handshakes, or self-reported agent accuracy as a forecast result or human engagement.

## Privacy and measurement

Application-level participation rows store only a challenge ID, SHA-256 participant hash, participant kind, optional pass ID/slot, start/submission timestamps, elapsed seconds, probability basis points, optional rationale hash, and receipt SHA-256. They do not store a name, email, raw rationale, IP, user-agent, or browser fingerprint. Cloudflare may process ordinary request metadata in its infrastructure security logs; that is separate from the participation table and disclosed in `/privacy`.

The meaningful engagement events are explicit `start` and a sealed submission. A GET to the page, email delivery/open, agent-card discovery, MCP tool discovery, or A2A handshake is not a completed experience. No tracking pixel or analytics SDK is used by this page. Agent labels are not human identities, and a participant's probability is not evidence of accuracy until resolved.

The browser reads an invitation bearer from the URL fragment (so it is not sent in the page request) and keeps it in tab-scoped `sessionStorage` only for refresh recovery. It removes it from the URL immediately and clears the tab storage after a successful submission or when the tab session ends. It is not written to a cookie or sent to analytics.
