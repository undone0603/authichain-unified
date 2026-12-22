# Reproducible public-data network access and ingestion

## Initial source

The first bounded dataset is the U.S. Census Bureau TIGERweb States and Counties service, County layer, queried for Michigan (\`STATE='26'\`). The request retrieves only \`NAME\`, \`STATE\`, \`COUNTY\`, and \`GEOID\` attributes; it does not request polygon geometry.

Source:
- Service directory: https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer
- Layer query endpoint: https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query
- Census TIGERweb documentation: https://www.census.gov/data/developers/data-sets/TIGERweb-map-service.html

The source catalog is \`config/public_data_sources.json\`. Its \`allowed_hosts\` field is an explicit egress allowlist; a newly discovered URL never expands that allowlist automatically.

## Run

From the repository root, using Python 3.10+ and the standard library only:

\`\`\`bash
python scripts/ingest_public_data.py --dataset census_michigan_counties
\`\`\`

Optional bounds:

\`\`\`bash
python scripts/ingest_public_data.py \\
  --dataset census_michigan_counties \\
  --timeout 20 \\
  --max-bytes 5000000 \\
  --output data/public_ingest
\`\`\`

Expected artifacts:
- \`data/public_ingest/census_michigan_counties/<sha256>.json\`: exact response bytes, content-addressed.
- \`data/public_ingest/census_michigan_counties/latest.manifest.json\`: source, license/attribution, timestamp, HTTP status, content type, byte count, resolved IP, TLS hostname, SHA-256, record count, and limitations.

The same response bytes produce the same snapshot filename. A later changed response produces a different immutable snapshot; the latest manifest points to the latest successful retrieval. The program never deletes prior snapshots.

## Network and fetch controls

- HTTPS only; exact host allowlist; port 443 only.
- Resolve the hostname and reject the result if any returned address is not globally routable.
- Pin the TCP connection to a validated resolved IP while retaining TLS SNI and certificate hostname verification.
- Reject redirects. Review a redirect target and add its exact host to the source specification only after confirming it is the publisher's intended origin.
- Send a JSON-only GET; do not follow links or execute content.
- Enforce socket timeout, response byte cap, content-type check, JSON parse, and expected top-level shape.
- Persist exact raw bytes and a SHA-256 manifest using atomic file replacement.

This is a bounded public-data fetcher, not a universal crawler. DNS/IP policy at the host or runner firewall remains an additional defense-in-depth control.

## Workspace integration

Instantiate \`PublicDatasetIngestor(config_path, output_dir, discovery_reader=...)\` and pass it as the \`reader\` to \`DiscoveryWorkspace\`. Its \`read_dataset(dataset_id)\` method returns both the parsed dataset and the ingestion manifest. A separate discovery reader must be supplied for A2A card GETs and MCP \`tools/list\`; the ingestion adapter does not implement A2A task submission or MCP \`tools/call\`.

The existing SI execution broker remains the authorization boundary for workspace reads. The ingestor itself only performs the bounded GET and local snapshot writes after the workspace has authorized the operation.

## Reproducibility and acceptance

A source code change or authored unit test is not proof that the runtime can reach the public internet. A reproducible live acceptance run must capture:
1. runner identity and operating-system/Python version;
2. DNS answers and the pinned public IP;
3. TLS verification success for the source hostname;
4. HTTP status, content type, response byte count and SHA-256;
5. parsed feature count and a small non-sensitive sample;
6. exact command, timestamp, stdout/stderr, exit status and artifact paths;
7. a second run demonstrating content-addressed idempotency when the source bytes are unchanged.

The prior ChatGPT execution environment could not resolve public DNS. A network-enabled machine or runner must execute the command above. The repository change does not claim that live ingestion has succeeded until that execution receipt exists.

## Scope and limitations

- County-level administrative attributes only. Not parcel, title, ownership, zoning, valuation, building, flood, environmental, or legal due-diligence data.
- Source attribution is retained. Confirm applicable source terms before redistributing derivative datasets.
- The service's current layer may change. Record the observed service metadata/vintage separately before making time-series or boundary-change claims.
- A successful HTTPS fetch proves that the client received those bytes from the TLS-authenticated hostname at that time. It does not independently prove the data publisher's legal identity, data accuracy, or external acceptance by a buyer.
