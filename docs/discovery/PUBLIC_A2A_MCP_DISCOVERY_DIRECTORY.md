# AuthiChain Public A2A / MCP Discovery Directory

**Status:** research directory and discovery playbook; not a certification registry.  
**Snapshot date:** 2026-12-22  
**Repository:** `undone0603/authichain-unified`

This directory indexes public discovery surfaces and candidate resources for A2A agents, MCP servers, and federated agentic-resource catalogs. It separates what a publisher declares from what a crawler observes and what AuthiChain independently verifies.

## What makes this directory distinct

1. **Evidence classes, not a single green check.** Each record separates source publication, endpoint reachability, schema validity, domain ownership, transport handshake, capability listing, and task-level behavior.
2. **Federated discovery.** It includes protocol-native well-known paths, registries, AI Catalog / ARD finders, source/package registries, and public domain hints.
3. **Negative evidence is scoped.** A missing path means only that this exact path was not observed at this time. It does not prove that the organization has no agent or private endpoint.
4. **No implied trust.** A valid Agent Card or MCP Server Card is publisher-supplied metadata. It is not proof of identity, safe behavior, independent acceptance, or permission to invoke.
5. **Safe by default.** Discovery and metadata fetches are read-only. Do not send tool calls, task messages, payments, or state-changing requests as part of indexing.

## Directory data

The initial source catalog is in [`public-discovery-sources.json`](./public-discovery-sources.json). It lists public registries, finders, and protocol paths with source URLs, expected purpose, and evidence status. It is deliberately a directory of discovery sources—not a fabricated list of thousands of supposedly live agents.

## Discovery matrix

| Surface | Type | What to retrieve | Evidence meaning |
|---|---|---|---|
| `https://{domain}/.well-known/agent-card.json` | A2A standard | Agent Card JSON | Published A2A identity/capabilities; validate schema, interfaces, auth and signatures |
| `https://{domain}/.well-known/ai-catalog.json` | AI Catalog / MCP Server Card | Catalog entries; MCP Server Card references | Domain-published inventory; resolve referenced cards separately |
| `https://{domain}/.well-known/ard.json` | ARD | Federated discovery manifest | Search/referral endpoints and resource catalog |
| `https://{domain}/.well-known/mcp/server-card.json` | MCP Server Card extension | Remote MCP endpoint metadata | Out-of-band MCP connection details; not tool inventory |
| Official MCP Registry | MCP metadata registry | `server.json` records and remote/package locators | Publisher registry metadata; runtime endpoint still needs separate verification |
| Public ARD finders | Federated | `POST /search`, `GET /agents`, referrals | Search results are leads; resolve and validate each referenced resource |
| Public source/package registries | Indirect | README, package metadata, manifests, release artifacts | Candidate server source/install instructions; not proof a remote server is online |
| DNS TXT / HTTP Link / headers | Experimental or heuristic | Protocol hints and links | Leads only unless standardized and independently validated |

The A2A well-known Agent Card path is specified by A2A. MCP Registry metadata and MCP Server Cards serve different jobs: registry metadata helps clients find packages or remote servers; Server Cards describe remote connectivity; live MCP operations reveal the session-specific tool/resource/prompt surface. ARD and AI Catalog add federated discovery above these protocol-specific records.

## Public discovery sources (seed set)

| Source | Discovery role | Public surface | Current classification |
|---|---|---|---|
| [Official MCP Registry](https://registry.modelcontextprotocol.io/) | Canonical MCP metadata catalog | Registry UI / API; `server.json` | Official registry; preview status disclosed by its docs |
| [A2A Cards Directory](https://a2acards.com/directory/) | A2A Agent Card index and validator | Directory and static JSON catalog | Independent index; use as a lead source, not authority |
| [Hugging Face Discover](https://agenticresourcediscovery.org/ref_implementations/) | Search across Skills, ML apps, MCP servers and ARD resources | `https://huggingface-hf-discover.hf.space/search`, `/mcp` | Public endpoints documented by ARD reference page |
| [GitHub Agent Finder](https://agentfinder.github.com/api/v1) | Search agentic resources, tools and MCP servers | `POST /api/v1/search`, MCP `/api/v1/mcp` | Public endpoints documented by ARD reference page |
| [Cisco AI Catalog / AGNTCY Directory](https://ai-catalog.outshift.io/) | Domain catalog and trust manifests | `/.well-known/ard.json`, catalog query endpoints | Public manifest and query examples documented by ARD reference page |
| [Ora Directory](https://ora.directory/) | Product/agent-readiness and agentic-resource discovery | `https://ora.ai/api/ard`; MCP `https://ora.ai/api/mcp` | Public API surface documented by ARD reference page |
| [Desvela ARD Registry](https://registry.desvela.dev/) | Cross-web index and domain preflight | `POST /search`, `GET /agents`, MCP `/mcp` | Public endpoints documented by ARD reference page |
| [Nevermined Agent Services Catalog](https://nevermined.app/) | Agent/service catalog with payment metadata | `https://api.live.nevermined.app/.well-known/ard.json` | Public manifest documented by ARD reference page; payment terms are not authorization |
| [Agent Name Service (ANS)](https://github.com/agentnameservice/ans) | Registration + transparency-log-backed discovery | Self-hosted registry/finder | Reference implementation; not treated as a public shared finder |

## Conventional discovery workflow

1. Normalize the publisher's HTTPS origin; preserve the exact host and port.
2. Fetch `/.well-known/agent-card.json` for A2A.
3. Fetch `/.well-known/ai-catalog.json` and `/.well-known/ard.json` for catalog/federated discovery.
4. Fetch `/.well-known/mcp/server-card.json` when the publisher implements the MCP Server Card extension.
5. Check the Official MCP Registry by publisher namespace, domain, package name, and server name.
6. Parse advertised endpoints; do not assume `/mcp`, `/a2a`, or `/api/mcp` unless published by the owner or discovered in a validated manifest.
7. For A2A, validate Agent Card schema and inspect `supportedInterfaces`, protocol version, skills, security schemes, and signature metadata.
8. For MCP, establish a protocol handshake only against an explicitly public endpoint and then read `initialize` and `tools/list` (plus resources/prompts where appropriate). Do not invoke tools during directory discovery.
9. Record the response status, timestamp, content hash, redirects, TLS/host, and exact test method.

## Unconventional but public discovery workflow

These methods find resources that a simple well-known-path sweep misses:

- **ARD federation:** start at a publisher's ARD/AI Catalog manifest, follow its registry/search endpoints and referrals, and preserve the originating catalog as provenance.
- **AI Catalog:** inspect typed entries for A2A Agent Cards and MCP Server Cards; fetch referenced cards rather than assuming a generic protocol endpoint.
- **Finder services:** query documented ARD finders such as GitHub Agent Finder, Hugging Face Discover, Ora, and Desvela. Treat every result as a candidate until its publisher endpoint is checked.
- **DNS and web metadata:** inspect public DNS TXT records, HTTP Link headers, and HTML metadata only as hints. The `_agent` / `_mcp` DNS proposals are drafts, not a universally deployed A2A/MCP standard.
- **Repository/package discovery:** search public GitHub repositories, npm, PyPI, and container registries for MCP manifests, A2A Agent Card fixtures, deployment URLs, and package names. Record the source repository and release/commit; source code is not evidence of a running deployment.
- **Documentation and site maps:** inspect public `llms.txt`, `agents.md`, OpenAPI documents, public API docs, sitemaps and developer portals for explicitly documented agent endpoints. These are heuristics, not protocol conformance.
- **Cross-reference:** compare a publisher's domain manifest with registry metadata, source repository ownership, DNS control evidence, and signed card/trust manifests. Preserve disagreements instead of silently merging identities.

## Evidence and status vocabulary

Use independent fields; never collapse them into one “verified” boolean.

- `source_listed`: record appears in a named public catalog.
- `publisher_declared`: endpoint is linked from a publisher-controlled page/manifest.
- `fetch_observed`: exact public URL fetched successfully at a recorded time.
- `schema_valid`: payload validates against a pinned protocol/schema version.
- `domain_control_verified`: publisher/domain binding has independently verifiable proof.
- `signature_valid`: cryptographic signature verifies against a separately trusted key.
- `transport_handshake_passed`: protocol handshake succeeded without invoking a business tool.
- `capability_list_observed`: tools/skills/resources were listed; no behavior claim.
- `behavior_independently_tested`: bounded, authorized test with preserved inputs/outputs.
- `external_acceptance`: an attributable external party accepted the result.

Allowed aggregate labels: `UNVERIFIED_LEAD`, `PUBLISHED`, `REACHABLE`, `SCHEMA_VALID`, `IDENTITY_BOUND`, `HANDSHAKE_ONLY`, `CAPABILITIES_OBSERVED`, `INDEPENDENTLY_TESTED`, `EXTERNALLY_ACCEPTED`, `STALE`, `NOT_FOUND_AT_CHECK`, `HOLD`.

## Security and privacy rules

- Only public URLs, public registries and published documentation.
- Never enumerate private address space, guess credentials, bypass authentication, or probe undocumented sensitive routes.
- Do not treat a 401/403 as a vulnerability or a negative endpoint finding; it means authentication/access is required.
- No tool invocation, A2A task submission, purchase, token transfer, webhook registration, or write operation in discovery mode.
- Respect rate limits, robots/terms, and source attribution.
- Do not store secrets, tokens, private Agent Cards, personal data, or inferred personal endpoints.
- Keep publisher identity, endpoint host, and catalog source as separate fields.

## Important distinctions

- **A2A Agent Card**: agent identity, skills, supported interfaces and authentication declarations.
- **MCP Registry `server.json`**: distribution metadata for an MCP server, including remote URLs and/or package installation details.
- **MCP Server Card**: remote connectivity metadata for a known publisher domain; it intentionally does not replace runtime `tools/list`.
- **AI Catalog / ARD**: federated inventories and search/referral mechanisms spanning MCP servers, A2A agents, skills and other resources.
- **A directory listing is not an endorsement.** AuthiChain should independently appraise evidence before using or recommending a resource.

## Primary references

- A2A Agent Card and discovery: https://a2a-protocol.org/v1.0.1/specification/
- Official MCP Registry: https://modelcontextprotocol.io/registry/about
- MCP Server Card discovery flow: https://github.com/modelcontextprotocol/ext-server-card/blob/main/docs/discovery.md
- ARD v1.0 specification: https://agenticresourcediscovery.org/spec/
- ARD reference implementations and live endpoint examples: https://agenticresourcediscovery.org/ref_implementations/
- ARD 1.0 release notes: https://agenticresourcediscovery.org/updates/2026/12/17/ard-10-released/
- Experimental DNS discovery draft: https://datatracker.ietf.org/doc/draft-morrison-mcp-dns-discovery/00/

## Next engineering step

Implement a scheduled, rate-limited collector that ingests these public catalogs and domain manifests into append-only observations. Each observation should carry the raw response hash, source URL, fetched-at timestamp, redirect chain, schema version, and verifier version. Do not connect collector results directly to execution authorization.


## Live public spot checks (2026-12-22)

These are narrow GET observations through the available public web retrieval client—not a full crawler or protocol conformance run.

- **A2A Cards Directory:** the public directory page was fetched and reported 387 public Agent Cards. The count is volatile. Individual card endpoints, the linked JSON catalog, endpoint ownership and A2A handshakes were not checked.
- **Ora ARD manifest:** `https://ora.ai/.well-known/ard.json` was fetched successfully. Its manifest advertises two MCP Server Card URLs, an A2A Agent Card URL, an ARD registry, and an OpenAPI document. The referenced cards were not fetched, and no MCP/A2A handshake or tool call was performed.
- **Nevermined ARD manifest:** `https://api.live.nevermined.app/.well-known/ard.json` was fetched successfully and declares ARD v1.0. It contains many heterogeneous agent/service entries. Some entries expose price/settlement metadata; no paid endpoint was invoked. A media-type label alone is not accepted as proof of an A2A card or working A2A transport.
- **Cisco AI Catalog manifest:** the retrieval client could not access the URL during this check. This is not a finding that the endpoint is offline or absent.

The machine-readable observations are appended to `public-discovery-sources.json`. Each is timestamped and records what was *not* tested. Do not promote a manifest reference to `REACHABLE`, `SCHEMA_VALID`, `IDENTITY_BOUND`, or `HANDSHAKE_ONLY` without the corresponding evidence.


## Follow-up liveness and capability sweep attempt (2026-12-22)

A bounded GET sweep was attempted against the ten explicit public URLs listed in the machine-readable observation `obs-runtime-egress-check-2026-12-22`. The execution container could not resolve the target hostnames (`curl` exit 6; HTTP status `000`) and the public web retrieval client could not retrieve the raw JSON/card URLs. This is an **environment-level network limitation**, not an endpoint-down finding. No target has been marked offline.

Consequently:
- No raw A2A Agent Card or MCP Server Card body was obtained in this sweep.
- No schema validation, MCP `initialize`, or `tools/list` handshake was possible.
- No A2A task was submitted.
- No independent DNS/TLS/domain-control or signed trust-manifest verification was completed.
- The earlier Ora and Nevermined manifest observations remain public-web fetch observations only; their referenced cards are not yet independently verified.

The next sweep requires an approved network-enabled runner with outbound HTTPS/DNS, pinned rate limits, redirect and DNS/IP revalidation, and response capture. It must not use metered services or paid credits without explicit cost approval.
