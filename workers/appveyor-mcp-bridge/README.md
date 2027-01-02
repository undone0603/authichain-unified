# AuthiChain AppVeyor MCP Bridge

A stateless, read-only MCP endpoint for AgentZ to inspect the public AppVeyor project status and retrieve public build-job logs.

## Security boundary

- AppVeyor API credentials are not used, stored, or requested. The bridge makes anonymous GET requests to two fixed public endpoints only.
- AgentZ authenticates to this bridge with one independently generated Cloudflare Worker secret: `MCP_BEARER_TOKEN`.
- The same bearer value is stored as the `APPVEYOR_MCP_TOKEN` secret on the AgentZ MCP edge Worker, which proxies the two tools to this bridge. AgentZ clients continue to authenticate to the AgentZ edge with its existing `AGENTZ_MCP_TOKEN`; do not replace or reuse that credential.
- Only `appveyor_project_status` and `appveyor_build_log` are exposed.
- No build, rerun, cancel, deploy, encryption, secret-management, arbitrary URL, arbitrary method, POST, PUT, PATCH, or DELETE capability is exposed.
- Upstream responses are capped at 64 KiB; requests have a 15-second timeout and reject redirects.
- This bridge has no payment, wallet, signing, or execution authority and does not modify AgentZ existing credentials.

## Configure

Generate one random bearer secret independently (at least 32 random bytes). Add it as the bridge Worker secret `MCP_BEARER_TOKEN` and the identical value as the AgentZ MCP edge Worker secret `APPVEYOR_MCP_TOKEN`. This is one shared bridge credential, not two different secrets. Do not create an `APPVEYOR_API_TOKEN` secret. Keep the existing `AGENTZ_MCP_TOKEN` and dispatch/payment credentials separate and unchanged.

Deploy only the standalone Worker on an already available free Workers allowance. Do not enable Workers Paid, Containers, a paid VM, or alter the parked AgentZ Container Worker. If a free deployment path is not available, leave this bridge undeployed.

## MCP endpoint

- Health: `GET /health`
- MCP: `POST /mcp`
- Authentication: `Authorization: Bearer <MCP_BEARER_TOKEN>`
- Transport: stateless JSON-RPC over Streamable HTTP POST; notifications receive HTTP 202.

## Tools

### `appveyor_project_status`

Reads `GET https://ci.appveyor.com/api/projects/undone0603/authichain-unified` without AppVeyor credentials. Returns a small allowlisted summary of latest build metadata and job IDs/statuses.

### `appveyor_build_log(jobId)`

Reads `GET https://ci.appveyor.com/api/buildjobs/{jobId}/log` without AppVeyor credentials. Job IDs are validated and URL-encoded; logs above 64 KiB are rejected.

Anonymous upstream access must be confirmed against the live public project before deployment. A 401/403 response is reported as a read failure; the bridge does not fall back to credentials or expose alternate capabilities.

## Tests

Run with Node.js 22 or later:

```sh
node --test workers/appveyor-mcp-bridge/test/*.test.mjs
```

Tests mock upstream requests and do not require credentials or make network calls.
