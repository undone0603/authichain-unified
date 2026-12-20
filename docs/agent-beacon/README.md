# Agent Beacon

Agent Beacon is AuthiChain's neutral, federated discovery surface for public A2A agents and MCP servers.

Public entry points:

- Human directory: `https://authichain.com/beacon`
- Machine descriptor: `https://authichain.com/.well-known/agent-beacon.json`
- Discovery sources: `GET /api/beacon/v1/sources`
- Federated A2A community catalog: `GET /api/beacon/v1/a2a/catalog`
- Official MCP Registry search: `GET /api/beacon/v1/mcp?search=<term>&limit=20`
- MCP-native agent discovery: `https://authichain.com/mcp/free` tool `discover_agents`
- Offline A2A card review: `POST /api/beacon/v1/a2a/validate`
- Health: `GET /api/beacon/v1/health`

## Federation model

The Beacon does not claim to be a central authority or the owner of third-party agents. It points to independent sources and keeps their evidence boundaries visible.

| Source                                                   | Role                                   | What a listing establishes                                                           |
| -------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------ |
| Official MCP Registry (registry.modelcontextprotocol.io) | Official MCP metadata registry         | A registry record exists; not endpoint liveness or a successful MCP handshake        |
| A2A Cards Directory (a2acards.com)                       | Third-party community directory        | A community directory entry exists; not official A2A endorsement or ownership        |
| A2A well-known card (/.well-known/agent-card.json)       | Direct per-domain discovery convention | The domain publishes a card; not that its claims are true or its task endpoint works |

A2A does not require one universal central registry. The Beacon therefore federates public sources rather than pretending that one catalog contains every agent.

## Evidence states

The service distinguishes these stages:

1. discovered — a source or user supplied a reference.
2. registry_listed — a registry returned a listing.
3. descriptor_reviewed — a card received a limited structural review.
4. endpoint_reachable — a separate observation has reached the declared endpoint.
5. protocol_handshake_passed — a protocol-specific request and correlated response succeeded.
6. capabilities_checked — a bounded advertised capability was tested.
7. independently_reproduced — a separate operator reproduced the result.
8. operator_consent_recorded — the operator's permitted scope was recorded.

These stages are not interchangeable. The current release implements MCP registry listing and offline A2A descriptor review. It does **not** assert endpoint reachability, A2A task acceptance, MCP tools/list success for discovered targets, independent reproduction, or operator consent.

## MCP-native discovery

Agents that speak MCP can call the free read-only tool `discover_agents` on `https://authichain.com/mcp/free`. It searches only the fixed official MCP Registry origin and returns the A2A community catalog location and its evidence limitations. The optional search query must contain at least three characters; the result limit is enforced server-side from 1 to 20. It does not contact listed endpoints, call their MCP tools, or send A2A tasks. The tool is available on the free-only MCP surface; the paid/legacy MCP tool inventory is unchanged.

## API behavior

### MCP search

GET /api/beacon/v1/mcp

Parameters:

- search — optional registry search string; when supplied, at least three characters are required.
- limit — optional integer from 1 to 50; default 20.
- cursor — optional opaque registry cursor, passed through without modification.

The Worker makes a single GET request to the fixed official registry origin. It never follows redirects, accepts arbitrary upstream URLs, or calls any listed server. Returned records are wrapped with endpointReachability = not_tested and protocolHandshake = not_tested.

#### A2A community catalog

GET /api/beacon/v1/a2a/catalog retrieves the fixed, publicly published A2A Cards JSON index from https://a2acards.com/registry/index.json. The response is passed through as untrusted catalog data and wrapped with officialA2aRegistry = false, endpointReachability = not_tested, and a2aTaskHandshake = not_tested. The route refuses redirects, caps the upstream body at 2 MiB, and never fetches any card or task endpoint contained in the returned catalog. The A2A Cards Directory is a community source, not an official protocol registry.

## A2A descriptor review

POST /api/beacon/v1/a2a/validate

Request example:

    {
      "card": {
        "name": "Example Agent",
        "description": "Read-only example",
        "version": "1.0.0",
        "capabilities": { "streaming": false, "pushNotifications": false },
        "defaultInputModes": ["text/plain"],
        "defaultOutputModes": ["text/plain"],
        "supportedInterfaces": [
          {
            "url": "https://agent.example.org/a2a",
            "protocolBinding": "JSONRPC",
            "protocolVersion": "1.0"
          }
        ],
        "skills": [{ "id": "read-status", "name": "Read status" }]
      }
    }

The review is offline, limited to minimum structural fields, and capped at 64 KiB. It does not fetch a URL, validate the full official A2A schema, verify a card signature, authenticate an operator, test reachability, or send SendMessage. Even a structurally complete card returns DESCRIPTOR_REVIEW_REQUIRED with a2aTaskAccepted = false and externalIntegrationCounted = false.

## Safety boundaries

- No arbitrary URL fetch or server-side SSRF proxy.
- No automatic A2A task invocation.
- No MCP tools/call to discovered servers.
- No credentials, user accounts, payment headers, or wallet use.
- No persistent registration database or user tracking.
- No rating, ranking, certification, or partner endorsement.
- Directory records and card content are untrusted input; render them as escaped text.

## Reproduction

From the repository root (Node 22+ and installed dependencies):

    pnpm exec vitest run workers/authichain-com/src/agent-beacon-routes.test.ts

The tests mock the official MCP Registry and cover bounded queries, failure handling, safe HTML rendering, source semantics, offline A2A review, payload limits, and the no-task/no-probe boundaries.

## Release boundary

The page and APIs are served by the existing authichain-com Worker. This feature adds no database migration, binding, secret, payment rail, or new infrastructure. Production visibility is not claimed until the protected release workflow deploys the Worker and a separate live smoke captures the actual routes.
