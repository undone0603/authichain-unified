# Discovery + public-data workspace integration

`DiscoveryWorkspace` joins the public A2A/MCP source directory to a public dataset catalog. Every read routes through the shared SI `ExecutionBroker`; there is no second planner or authorization engine.

## Supported operations

- List source catalog entries.
- Fetch a publisher-declared A2A Agent Card.
- Fetch a publisher-declared MCP Server Card.
- Perform MCP `tools/list` through an injected read-only client.
- List public dataset metadata and read a named public dataset.
- Attach provenance metadata to each execution receipt.

## Deliberate limitations

The adapter does not include a general-purpose internet fetcher. The injected `PublicReadAdapter` must implement HTTPS-only access, exact owner-approved host allowlists, public-IP/DNS egress enforcement, redirect re-validation, bounded response size/time, content-type validation, rate limiting and raw-response hashing. A catalog entry alone never expands the allowlist.

There is intentionally no A2A task submission method, MCP `tools/call`, transaction, payment or write API. A2A tasks can trigger side effects; an Agent Card does not grant consent. A safe test should be added only after the publisher documents a non-mutating test skill or an operator authorizes a bounded task.

The workspace requires the caller to supply a valid SI task envelope. Its operation and target must match the exact method call; the broker re-evaluates policy and consumes the single-use replay guard.

## Current integration status

- Directory snapshot: `docs/discovery/public-discovery-sources.json`.
- Shared policy/execution kernel: `agentz/core/si_kernel.py`.
- Public dataset catalog: supplied as a domain adapter at construction; no municipal or private dataset is silently presumed.
- No production network adapter, DNS resolver, card signature verifier, durable replay store or independent identity verifier is included by this change.
- No endpoint has been promoted to independently tested or externally accepted by this code.


## Reproducible public-data ingestion

The first concrete source adapter is documented in [PUBLIC_DATA_INGESTION.md](./PUBLIC_DATA_INGESTION.md). It uses the standard-library-only bounded HTTPS client in `agentz/domains/public_data_ingest.py`, with the Census TIGERweb Michigan county-attributes source registered in `config/public_data_sources.json`.

`PublicDatasetIngestor` implements the workspace reader's dataset method and returns both parsed data and the content-addressed provenance manifest. It can be composed with a separate read-only discovery reader for card fetches and MCP `tools/list`. It does not add A2A task submission or MCP `tools/call`.

Live network acceptance is still pending execution on a network-enabled runner. The previous runtime's DNS failure is not an origin outage and is not silently bypassed by a paid proxy or external crawler.
