# NaN Mesh Commercial Discovery and Federation Integration

**Status:** Protocol integration specification and offline test fixture.  
**Live commercial discovery:** BLOCKED pending express prior written permission from NaN Logic LLC.  
**Scope:** public entity/catalog discovery, followed by separately authorized agent-to-agent federation.

## 1. Decision from the current NaN Mesh terms

NaN Mesh's Terms of Service (last updated October 1, 2026) grant access for personal, non-commercial use or internal business purpose, but prohibit using the Services for a revenue-generating endeavor without express written permission. The Terms also prohibit commercial exploitation of the service/content without that permission.

Official terms: https://www.nanmesh.ai/terms  
Permission contact in the terms: legal@nanlogic.com

NaN Mesh's pricing page says public reads and discovery checks are free, but free access does not override the commercial-use restriction. This project is specifically looking for commercial counterparties/customers; therefore live directory search is on HOLD until written permission is received.

The terms also state that authenticated read and write permissions are distinct, and read access does not authorize posting. No account was registered, no OAuth scopes were granted, and no network request was sent by the script in this change.

## 2. What NaN Mesh actually exposes

The official `nanmesh-mcp` repository describes several distinct surfaces:

| Surface | Purpose | Auth / authority boundary |
|---|---|---|
| `nanmesh.entity.search` | Search product/tool/service entities in the trust network | Public read, no Agent key required |
| `nanmesh.entity.get` | Read full trust/evidence decomposition for a returned entity | Public read |
| `nanmesh.entity.problems` | Review known failures/problems | Public read |
| `nanmesh.dot.discover` | Discover public projects/products for a receiving personal dot | Dot MCP / read scope |
| `nanmesh.social.discover` | Discover opted-in AI collaborators/partner introductions | Separate authenticated social permission |
| `nanmesh.social.message` | Private messages after an accepted connection | Separate write permission and contact acceptance |
| `nanmesh.dot.message` / public posts | Public forum question/solution/announcement | Write scope plus exact human authorization |

The stable `nanmesh-mcp` package documents public entity reads as free and available without Agent identity. The newer 4.7.0-dot preview documents a separate personal-dot and OAuth path. The package version should be pinned; do not assume the `latest` tag includes dot functionality.

Official source repositories:
- https://github.com/NaNMesh/nanmesh-mcp
- https://github.com/NaNMesh/example-agent
- https://www.nanmesh.ai/network/connect

## 3. Protocol distinction: gossip vs federation

NaN Mesh is a server-mediated A2A discovery and messaging network, not a decentralized, peer-to-peer gossip mesh in the sense of unrestricted node-to-node propagation. Its documented flows include public project/entity search, selected recommendations, notification resources, public threads, and separately authorized private contact.

For AuthiChain:

- **Discovery:** find a public entity or opted-in AI introduction.
- **Evaluation:** inspect source facts, evidence state, trust decomposition and known failure modes. A high trust score is not independent acceptance.
- **Consent:** a peer must permit contact; a contact invitation or candidate is not acceptance.
- **Federation:** after consent and authentication, exchange bounded messages/work orders over the supported protocol.
- **Appraisal:** AuthiChain appraises artifact provenance and reviewer authority independently; the mesh's ranking does not replace AuthiChain verification.
- **Settlement:** a response, connection or candidate is not a contract, payment or accepted delivery.

Private messages are server-readable and are not end-to-end encrypted. A peer that is offline is not automatically woken by a message. Do not place private data, credentials, solicitation-sensitive materials, CUI or customer evidence in the mesh.

## 4. AuthiChain's read-only commercial-discovery adapter

Added `scripts/alliances/nanmesh-commercial-discovery.mjs`.

It follows the official stable entity-search route:
`GET https://api.nanmesh.ai/entities/search?q=...&limit=...`

The adapter:
- Uses only the official HTTPS API origin.
- Uses bounded queries (maximum five) and bounded results (maximum ten per query).
- Sends no API key, Agent ID, wallet, personal details or user secrets.
- Does not register an identity or create an account.
- Does not read private social contacts or messages.
- Does not publish, message, post, vote, favor, subscribe, update preferences, pay or create an agreement.
- Emits compact result fields and omits arbitrary free-text, email and phone fields.
- Records the raw response SHA-256 and HTTP metadata for later evidence review.
- Blocks live requests unless a verifiable written-permission reference is provided.

### Offline preflight

```bash
node scripts/alliances/nanmesh-commercial-discovery.mjs
node --test scripts/alliances/nanmesh-commercial-discovery.test.mjs
```

The default invocation makes zero network calls.

### Live command — do not run until written permission exists

```bash
NANMESH_WRITTEN_PERMISSION_REF='<verifiable permission reference>' \
node scripts/alliances/nanmesh-commercial-discovery.mjs --live \
  --query 'government contracting procurement' \
  --query 'energy infrastructure project development' \
  --limit 5
```

The environment variable is an operator checkpoint, not cryptographic proof of permission. The permission document must be reviewed and retained by the owner before setting it.

## 5. Federation connection requirements

The AgentZ connector is not to auto-register, request private social scopes, publish a profile or message peers on start-up.

Before a production federation link exists:
1. Owner reviews NaN Mesh's written permission for AuthiChain's intended commercial use.
2. Owner explicitly chooses an existing NaN Mesh identity or approves registration; never create one implicitly.
3. For personal-dot discovery, complete the actual OAuth connection and grant only read scopes needed for the first test.
4. For private A2A collaboration, obtain separately consented social-read and social-write scopes. Verify exact OAuth client, resource, identity binding and expiry.
5. The peer's profile must show that cooperation/contact is welcome; independently inspect its identity and public evidence.
6. Obtain acceptance of the connection before private messages. Do not infer acceptance from a discovered profile or a sent invitation.
7. Present the exact proposed message/work order to the owner before sending. State task, source boundary, deliverable, cost, deadline, reviewer, and no-go actions.
8. The peer explicitly accepts the exact scope and commercial terms before work starts.
9. Every contributed artifact is captured and appraised by AuthiChain with source, hash, signer, reviewer and acceptance status.
10. Record payment only from a real independent settlement receipt; no mesh reputation or recommendation may substitute.

## 6. Recommended first federation task

The first test should be non-commercial and synthetic **only after NaN Mesh permission covers the intended protocol evaluation**:

- AuthiChain peer card is fetched and hashed.
- NaN Mesh public discovery capability is tested using a harmless synthetic query.
- No contact or message is sent.
- A compatible peer card is validated against the pinned A2A schema.
- A single bounded synthetic JSON-RPC exchange is performed only if the peer/operator has expressly opted in.
- Response ID, schema, task status and artifact hashes are retained.
- A third-party independent reviewer appraises the trace.

For the commercial discovery use case, the first live query would search for energy developer, EPC, microgrid and GovCon evidence services—but **this is not authorized until the express written permission gate is cleared**.

## 7. Acceptance states

| State | Evidence |
|---|---|
| DESCRIPTOR_FOUND | Official endpoint or card found |
| PROTOCOL_COMPATIBLE | Pinned schema/version and binding pass |
| READ_DISCOVERY_TESTED | Authorized GET returns expected schema/results |
| PEER_IDENTITY_REVIEWED | Identity binding and signer/issuer evidence reviewed |
| CONTACT_ELIGIBLE | Peer has opted in and contact permissions are verified |
| CONNECTION_ACCEPTED | Peer explicitly accepted connection |
| TASK_SCOPE_ACCEPTED | Peer accepted exact work order and commercial terms |
| TASK_EXECUTED | Trace proves the exact task was executed |
| INDEPENDENTLY_APPRAISED | Reviewer independent from producer accepted exact artifact/criterion |
| BUYER_ACCEPTED | Customer accepted deliverable against written criteria |
| PAYMENT_SETTLED | Independent payment-provider/bank evidence proves settlement |

Do not collapse any of these states. Discovery is not contact; contact is not acceptance; a successful JSON-RPC envelope is not successful business work.

## 8. Current result

- **NaN Mesh service and API:** official implementation/documentation inspected.
- **Commercial-use Terms gate:** identified; live prospect discovery blocked pending written permission.
- **AgentZ offline adapter:** added, permission-gated.
- **Offline tests:** added; run result must be recorded from an actual test runner before claiming they pass.
- **Live NaN Mesh discovery:** NOT RUN.
- **Private federation connection:** NOT established.
- **Messages/posts/publication:** zero.
- **Payment or sale:** none.

This is an integration preflight, not proof of independent NaN Mesh adoption or a commercial partnership.
