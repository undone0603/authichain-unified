# AuthiChain AppVeyor MCP Bridge

A narrowly scoped, stateless MCP endpoint for AgentZ to verify AppVeyor token configuration and run the AppVeyor account-encryption probe.

## Security boundary

- The AppVeyor API token is a Cloudflare Worker secret named `APPVEYOR_API_TOKEN`.
- AgentZ authenticates to this bridge with a separate Worker secret named `MCP_BEARER_TOKEN`.
- Neither secret is returned by any tool.
- The bridge exposes only two tools: `appveyor_token_status` and `appveyor_encrypt_probe`.
- The probe sends a random non-sensitive marker to the fixed AppVeyor URL and returns only HTTP status, response byte count and SHA-256. It never returns or logs the upstream body.
- No arbitrary URL, arbitrary HTTP method, token update, project mutation or secret-persistence tool is exposed.
- The worker has no payment integration and does not change AuthiChain's core product behavior.

## Configure and deploy

Use a trusted Cloudflare account and a free Workers plan. Do not commit secret values or pass them through GitHub Actions logs/artifacts.

```sh
cd workers/appveyor-mcp-bridge
npx wrangler secret put MCP_BEARER_TOKEN
npx wrangler secret put APPVEYOR_API_TOKEN
npx wrangler deploy
```

The MCP bearer value must be generated independently from the AppVeyor API token. Store it only in the AgentZ runtime's protected secret store. Store the AppVeyor token as a Worker secret, not in GitHub repository variables, source, workflow YAML or logs.

## MCP endpoint

- Health: `GET /health`
- MCP: `POST /mcp`
- Authentication: `Authorization: Bearer <MCP_BEARER_TOKEN>`
- Transport: stateless JSON-RPC over Streamable HTTP POST; notifications receive HTTP 202.

AgentZ configuration should use the deployed Worker URL ending in `/mcp`, transport `streamable-http`, and the separately provisioned MCP bearer secret. Do not configure a public route without bearer authentication.

## Tools

### `appveyor_token_status`

Returns only `APPVEYOR_TOKEN_CONFIGURED=true|false`.

### `appveyor_encrypt_probe`

Calls `POST https://ci.appveyor.com/api/account/encrypt` with a random marker. A pass requires HTTP 200 and a non-empty response no larger than 16 KiB. The tool returns status, byte count and SHA-256; it never returns the encrypted payload.

A successful probe establishes that this endpoint responded successfully for this account. It does **not** establish that an AppVeyor project variable was updated or persisted.

## Tests

Run with Node.js 22 or later:

```sh
node --test workers/appveyor-mcp-bridge/test/*.test.mjs
```

Tests mock the upstream AppVeyor request; they do not require credentials or make network calls.
