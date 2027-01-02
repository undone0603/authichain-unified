# ReqBin-REST MCP Plugin (`agentz-reqbin-rest-mcp`)

Zero-dependency REST/HTTP and MCP JSON-RPC 2.0 probe plugin for `undone0603/authichain-unified`, runnable both as a **Cloudflare Worker** and a **local Node.js MCP server** (`stdio` or HTTP).

## Tools
- **`http_request`** — Execute `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, or `OPTIONS` requests with custom headers, query params, JSON/raw body, and timeout/size caps.
- **`mcp_probe`** — Run the existing diagnostic GET discovery and JSON-RPC probe against an MCP endpoint.
- **`remote_mcp_call`** — Generic Streamable HTTP client: initialize, list tools, and invoke one advertised read-only tool. Requires the endpoint hostname in `REQBIN_ALLOWLIST`; redirects and non-read-only calls are refused.
- **`authichain_negotiate`** — Callable AuthiChain commercial quote action against the fixed `https://authichain.com/mcp` endpoint. It calls only `negotiate` with `mode=quote_only`, `currency=USD`, and a supported service. It verifies `binding=false`, `accepted=false`, `payment_authorized=false`, `settled=false`, and `side_effects=false`.
- **`batch_health_check`** — Probe up to 10 URLs in parallel and return HTTP status codes and latencies.

## Remote MCP usage

For a generic remote server, add its exact hostname to `REQBIN_ALLOWLIST` before calling `remote_mcp_call`. Example:

```json
{
  "endpoint": "https://peer.example/mcp",
  "mode": "full"
}
```

To invoke a remote tool, first inspect its advertised schema with `mode=tools/list`, then call it by name. The client requires the remote tool to advertise `readOnlyHint=true` and `destructiveHint=false`. Tool annotations are not a substitute for independent authorization; use a separate, explicit approval flow for any write or payment-bearing action.

Call AuthiChain's existing non-binding negotiation action:

```json
{
  "service": "verify_record",
  "max_budget_usd": 0
}
```

The local `authichain_negotiate` tool pins the remote endpoint and always supplies `mode=quote_only` and `currency=USD`. A quote is not buyer interest, contract acceptance, payment authorization, settlement, or fulfillment.

## Security Defaults
- `https:` only (`ALLOW_INSECURE_HTTP=true` to allow `http:` locally).
- Private/loopback/metadata IPs (`127.0.0.0/8`, `10.0.0.0/8`, `169.254.0.0/16`, `localhost`, etc.) are blocked unless explicitly listed in `REQBIN_ALLOWLIST`.
- Sensitive headers (`Authorization`, `X-API-Key`, `X-Internal-Secret`, `Cookie`, `Set-Cookie`) are redacted in tool responses.
- Optional bearer auth via `REQBIN_BEARER_TOKEN`.

## Install & Test in `authichain-unified`

```bash
cd /mnt/c/Users/rac/authichain-unified
mkdir -p agentz/reqbin-rest-mcp
# Extract reqbin-rest-mcp.zip into agentz/reqbin-rest-mcp/
node --test agentz/reqbin-rest-mcp/test/reqbin-rest.test.mjs
```

## Deploy as Cloudflare Worker

```bash
cd /mnt/c/Users/rac/authichain-unified
npx wrangler secret put REQBIN_BEARER_TOKEN -c agentz/reqbin-rest-mcp/wrangler.toml
npx wrangler deploy -c agentz/reqbin-rest-mcp/wrangler.toml
```

## Run Locally (`stdio` or HTTP)

```bash
cd /mnt/c/Users/rac/authichain-unified
node agentz/reqbin-rest-mcp/local-server.mjs --stdio
# Or HTTP on http://127.0.0.1:8788/mcp:
node agentz/reqbin-rest-mcp/local-server.mjs
```
