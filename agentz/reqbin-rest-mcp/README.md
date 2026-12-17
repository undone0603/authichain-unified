# ReqBin-REST MCP Plugin (`agentz-reqbin-rest-mcp`)

Zero-dependency REST/HTTP, MCP and guarded A2A interoperability tools for `undone0603/authichain-unified`, runnable as a Cloudflare Worker and as a local Node.js MCP server (`stdio` or HTTP).

## Tools

- **`http_request`** — Execute an HTTP request with explicit method, headers, query, body and timeout controls. General HTTP methods can have remote side effects; use only with separate authorization.
- **`mcp_probe`** — Discover a remote Streamable HTTP MCP server, initialize a legacy session, list tools or call one. `tools/call` can have remote side effects and must not be treated as read-only merely because the probe itself is non-destructive.
- **`a2a_probe`** — Fetch and validate a public A2A Agent Card. Requires an exact host entry in `A2A_ALLOWED_HOSTS`; validates an HTTPS, same-origin `JSONRPC` 1.0 interface. It sends no A2A task.
- **`a2a_send_message`** — Send one A2A 1.0 JSON-RPC `SendMessage` to an exact allowlisted origin. It fetches the Agent Card again, requires the requested skill to be advertised and separately allowlisted, and requires both `confirmExternalSend: true` and `confirmation: "SEND_ONE_A2A_MESSAGE"`. It validates the response id and requires a task or direct message response. A returned task is not reported as completed.
- **`batch_health_check`** — Probe up to 10 URLs in parallel with GET or HEAD.

## A2A guardrails

- `A2A_ALLOWED_HOSTS` is a comma-separated **exact hostname** allowlist. It is separate from `REQBIN_ALLOWLIST`, supports no wildcard or suffix matching, and defaults to empty.
- `A2A_SKILL_ALLOWLIST` is a separate comma-separated list of exact `hostname:skill-id` pairs and defaults to empty. An advertised skill is not automatically authorized for outbound invocation.
- A2A endpoints must use HTTPS and the supplied base URL must be an origin only. Private/loopback targets, redirects, credentials, query strings, fragments and cross-origin Agent Card interfaces are rejected.
- Agent Card discovery is GET-only, capped at 64 KiB, and validates the advertised `JSONRPC` / `1.0` interface before returning it.
- An outbound message is a side effect. It is a separate MCP tool with `readOnlyHint: false`, requires a published and allowlisted skill id plus explicit confirmation, and is capped at 4,000 characters.
- The message carries only a text part and the selected public `skillId` as metadata. It does not include credentials, payment authorization, project-intake fields or production data.
- HTTP 200 is not task completion; the tool returns `taskCompleted: false` and `externalIntegrationAccepted: false` for every accepted SendMessage response.
- Do not populate the default allowlists or deploy this Worker as part of development. Add a target and skill only in a separately reviewed isolated test environment after endpoint ownership and permission are confirmed.

## Security defaults

- HTTPS only for general HTTP calls (`ALLOW_INSECURE_HTTP=true` is available only for local tests).
- Private/loopback/metadata IPs are blocked unless explicitly listed in `REQBIN_ALLOWLIST` for the general HTTP tool.
- Sensitive headers (`Authorization`, `X-API-Key`, `X-Internal-Secret`, `Cookie`, `Set-Cookie`) are redacted in HTTP results.
- Optional bearer auth via `REQBIN_BEARER_TOKEN`.
- The A2A sender uses its own exact allowlists and does not accept caller-supplied headers or authentication credentials.

## Install & test in `authichain-unified`

```bash
node --test agentz/reqbin-rest-mcp/test/*.test.mjs
```

## Deploy as a Cloudflare Worker

No deployment is part of this change. For a future isolated test only, configure the exact host and skill pair in an isolated environment after separately approving the target and scope. Do not add production credentials or enable production dispatch to test A2A discovery.

The existing deployment configuration intentionally leaves both A2A allowlists empty:

```toml
[vars]
ALLOW_INSECURE_HTTP = ""
REQBIN_ALLOWLIST = ""
A2A_ALLOWED_HOSTS = ""
A2A_SKILL_ALLOWLIST = ""
```

## Run locally (`stdio` or HTTP)

```bash
node agentz/reqbin-rest-mcp/local-server.mjs --stdio
# Or HTTP on http://127.0.0.1:8788/mcp:
node agentz/reqbin-rest-mcp/local-server.mjs
```
