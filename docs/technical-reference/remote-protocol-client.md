# Generic remote protocol client

AuthiChain's AgentZ CLI exposes one protocol-neutral entry point for the currently supported
remote agent protocols: A2A 1.0 over JSON-RPC and MCP Streamable HTTP.

The façade is deliberately narrow. It dispatches to the existing guarded protocol clients and
does not provide arbitrary URL fetching, generic JSON-RPC, or unrestricted method invocation.

## Operations

### Discover only

A2A takes an HTTPS origin. The client fetches `/.well-known/agent-card.json`, validates the
advertised JSON-RPC interface and records discovery evidence. It does not send a message.

```bash
A2A_ALLOWED_HOSTS=mcp.digitranshq.com \
  python -m agentz.cli remote discover a2a https://mcp.digitranshq.com
```

MCP takes the canonical HTTPS Server Card resource URL. It validates the card, initializes the
session, and lists tools. It does not call a tool.

```bash
MCP_ALLOWED_HOSTS=mcp.digitranshq.com \
  python -m agentz.cli remote discover mcp https://mcp.digitranshq.com/.well-known/mcp/server-card.json
```

Use the exact card URL published by the server; the example URL above is illustrative.

### One explicit invocation

A2A invocation targets one exact skill advertised by the freshly fetched Agent Card. The host
and exact `host:skill` pair must both be allowlisted. The message requires one explicit
confirmation token.

```bash
A2A_ALLOWED_HOSTS=mcp.digitranshq.com \
A2A_SKILL_ALLOWLIST=mcp.digitranshq.com:review_supplier_demo \
  python -m agentz.cli remote invoke a2a https://mcp.digitranshq.com \
  review_supplier_demo \
  --payload '{"message":"compare"}' \
  --invoke --confirmation SEND_ONE_A2A_MESSAGE
```

MCP invocation targets one exact tool returned by the current `tools/list` response. Its host
and exact `host:tool` pair must be allowlisted. A tool is eligible for the no-confirmation
path only when the live tool annotations explicitly state
`readOnlyHint=true` and `destructiveHint=false`; otherwise one invocation confirmation is
required. Arguments are validated against the live input schema.

```bash
MCP_ALLOWED_HOSTS=mcp.digitranshq.com \
MCP_TOOL_ALLOWLIST=mcp.digitranshq.com:review_supplier_demo \
  python -m agentz.cli remote invoke mcp \
  https://mcp.digitranshq.com/.well-known/mcp/server-card.json \
  review_supplier_demo --payload '{"request":"compare"}'
```

For a non-read-only tool, add `--invoke --confirmation CALL_ONE_MCP_TOOL`.

## Evidence and limits

- HTTPS only; redirects are rejected.
- Host allowlists default to empty. DNS answers must be public and are pinned for the
  protocol exchange by the existing guarded transports.
- Timeouts and response-size limits are inherited from the protocol clients.
- JSON-RPC request IDs are correlated with responses.
- Discovery, authorization, invocation, request/response hashes, and commercial-acceptance
  limits are recorded by the existing audit event writer.
- A successful transport or an A2A task/message response is not task completion, independent
  verification, buyer acceptance, a contract, payment settlement, or delivery acceptance.
- Discovery is read-only. Invocation may cause the remote skill/tool's documented behavior;
  use a fictional, side-effect-limited operation for interoperability tests and do not send
  private data or credentials.

## Python API

```python
from agentz.integrations.remote_protocol_client import RemoteProtocolClient

client = RemoteProtocolClient()
discovery = client.discover("a2a", "https://agents.example")
# For MCP use a canonical Server Card resource URL rather than the remote endpoint URL.
```

`RemoteProtocolClient.invoke(protocol, descriptor_url, operation, payload, ...)` is the
single invocation surface. A2A uses `operation=skill_id` and
`payload={"message": "..."}`. MCP uses `operation=tool_name` and
`payload={...tool arguments...}`. The façade never weakens the protocol-specific clients'
authorization, schema validation, confirmation, transport, or evidence rules.

Adding another protocol requires a separately reviewed adapter implementing the discovery and
invocation contract; do not silently treat an unknown protocol as generic HTTP or JSON-RPC.
