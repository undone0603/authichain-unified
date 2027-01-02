# AuthiChain free MCP tool contracts

## Endpoint and discovery

Use the read-only free endpoint:

- `https://authichain.com/mcp/free`

Run MCP `initialize` and `tools/list` before any tool call. The endpoint is a stateless Streamable HTTP JSON-RPC surface. Record the server name, version, tool names, protocol version, and UTC observation time from the live response. Do not assume the tool list is unchanged.

The current repository implementation exposes exactly four free tools: `verify_attestation`, `verify_record`, `dpp_readiness_check`, and `scan_living_qr`. The free endpoint refuses tools outside that allowlist.

## Tools

### `dpp_readiness_check`

Required:

- `category`: one of the category IDs below.

Optional:

- `sells_in_eu`: boolean; the implementation defaults to `true` if omitted.
- `unique_id`: boolean.
- `supplier_data`: boolean.
- `market_role`: boolean.
- `footprint`: boolean.
- `data_host`: boolean.
- `data_owner`: boolean.

The six boolean answers contribute to a 0–100 questionnaire score. Only user-confirmed answers should be set to `true`. The tool returns a score, readiness band, category/obligation information, gaps, next step, and disclaimer. It is informational, not legal advice, a product audit, or a compliance certification.

Current category IDs:

- `battery_passport`
- `battery_other`
- `textiles`
- `iron_steel`
- `aluminium`
- `tyres`
- `furniture`
- `mattresses`
- `electronics`
- `toys`
- `construction`
- `detergents`
- `other`

The repository's current readiness implementation marks only `battery_passport` with a fixed legal date, `2027-02-18`. Other listed categories are expected/targeted or have no scheduled passport. Re-check current official EU sources and the live tool response before making a time-sensitive legal statement.

### `verify_attestation`

Required:

- `assetId`: exact registry attestation ID or exact seal/product identifier.

Optional:

- `expectedObjectId`: independently observed object ID to compare with the signed subject.

This checks the published attestation's signature, issuer trust, durable status/revocation, expiry, and signed decision. It does not prove that a physical item is genuine or that the observed item matches the record unless the supplied object binding is actually checked and returned.

### `verify_record`

The input schema supports:

- `id`: published record ID. The documented public demonstration ID is `polygon-anchor-1`.
- `record`: a user-supplied signed AuthiChain provenance record as JSON.
- `anchor`: optional anchor JSON, with `recordHash`, `chain` (for example `polygon:137`), and `txHash`.

Use the exact user-supplied record and anchor when available. Do not invent identifiers or substitute the demonstration record for a customer's record. The demonstration is owner-published sample evidence, not independent adoption. The verifier does not inspect a physical product.

### `scan_living_qr`

Required:

- `object_id`: an existing stored presentation ID. The canonical form is `qron:url:` followed by eight hexadecimal characters.

This reads an existing Living QR presentation. It is not a QR generator, passport issuer, payment route, or physical inspection. Report the actual returned decision and signature fields.

## Explicitly excluded

The free endpoint does not expose `verify`, `query_provenance`, `get_pricing`, or `negotiate`. Do not switch to `https://authichain.com/mcp` to reach additional tools. Do not send x402 payment headers, wallet signatures, or checkout requests.

## Source references

- AuthiChain hosted MCP documentation: https://github.com/undone0603/authichain-unified/blob/main/mcp/docs/README.md
- Free endpoint quickstart: https://github.com/undone0603/authichain-unified/blob/main/docs/agent-adoption/QUICKSTART.md
- Free tool allowlist: https://github.com/undone0603/authichain-unified/blob/main/workers/authichain-com/src/mcp-free-routes.ts
- Tool schemas and descriptions: https://github.com/undone0603/authichain-unified/blob/main/workers/authichain-com/src/mcp-routes.ts
- DPP category and question logic: https://github.com/undone0603/authichain-unified/blob/main/src/lib/dpp-readiness.ts
