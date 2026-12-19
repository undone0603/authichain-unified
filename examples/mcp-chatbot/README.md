# MCP-connected chatbot reference implementation

A small local web chatbot that discovers tools from a remote MCP server and exposes an operator-selected, read-only subset to an AI model. It is a reusable integration reference for the Freelancer "Connect MCP to AI Chatbot" scope.

## What is included

- Streamable HTTP MCP client using the official TypeScript MCP SDK.
- Runtime tool discovery with JSON Schema passed to the AI SDK.
- AI SDK tool execution routed back to the MCP server.
- Minimal browser chat UI and JSON chat endpoint.
- Explicit tool allowlist. The sample refuses tools unless the operator lists them and the server declares `readOnlyHint: true`.
- Optional bearer-token authentication.
- Localhost-only bind by default.
- Unit tests for the fail-closed tool-selection policy.

## Requirements

- Node.js 22.9 or newer.
- Dependencies already declared by the repository: `ai`, `@ai-sdk/openai`, and `@modelcontextprotocol/sdk`.
- An OpenAI API key. Model-provider usage is billed by the provider; this sample does not include credits or pay for model calls.

## Run against AuthiChain's free MCP endpoint

From the repository root:

```sh
export OPENAI_API_KEY="your-own-provider-key"
node examples/mcp-chatbot/server.mjs
```

Open http://127.0.0.1:3030.

The default endpoint is `https://authichain.com/mcp/free`. The default allowlist is limited to these four free tools:

- `verify_record`
- `dpp_readiness_check`
- `scan_living_qr`
- `verify_attestation`

The example deliberately does not connect to the paid `/mcp` rail by default and does not invoke payment, checkout, write, or destructive tools.

## Connect another MCP server

Set the endpoint and explicitly list the exact read-only tools that the operator has reviewed:

```sh
export OPENAI_API_KEY="your-own-provider-key"
export MCP_SERVER_URL="https://your-mcp-server.example/mcp"
export MCP_ALLOWED_TOOLS="tool_one,tool_two"
export MCP_BEARER_TOKEN="optional-bearer-token"
node examples/mcp-chatbot/server.mjs
```

The server fails closed if an allowlisted tool is missing or is not declared read-only. MCP annotations are server-provided hints, not a security guarantee; inspect and trust the MCP server itself before exposing tools. This reference implementation intentionally has no automatic execution path for write, payment, or destructive tools. A production deployment that needs those tools must add a separate human-approval workflow and server-side authorization.

## Tests

```sh
node --test examples/mcp-chatbot/policy.test.mjs
```

The policy tests do not require network access or provider credentials. A full end-to-end run requires a reachable MCP server and a valid model-provider key.

## Scope and limitations

This is a local reference web chatbot, not a hosted service. It does not provision infrastructure, store user accounts, persist chat history, implement OAuth, or claim compatibility with an unspecified buyer platform. The buyer's actual MCP endpoint, chatbot framework, authentication method, model provider, and required tool actions must be confirmed before adapting or accepting a buyer-specific deployment.

No production endpoint, database, payment rail, or AuthiChain runtime is changed by this example.
