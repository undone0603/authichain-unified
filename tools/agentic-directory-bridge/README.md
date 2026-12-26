# agentic-directory-bridge

Zero-dependency Node 18+ CLI connector for **$0 read-only agentic directory discovery**, **MCP `tools/list` cataloging**, and **dry-run-safe A2A `message/send` handshakes** with observable JSONL logging.

## Guardrails Built In
- **`$0` by default:** Refuses paid x402 endpoints (both catalog pre-check and HTTP `402`) unless `--allow-paid` is explicitly passed.
- **Dry-run by default:** `a2a-ping` never sends an HTTP `POST` unless `--live` is explicitly passed.
- **`outcome_unknown` tracking:** Live calls without a concrete JSON-RPC `result` are logged as `outcome_unknown` rather than assumed delivered.
- **Secret scrubbing:** Strips bearer tokens, API keys, and secret-looking keys before appending to the JSONL log.
- **Host deny-list:** Blocks `masterailabs.com`, `poems.lorepunk.ai`, `masterlabs.ai`, and `ai.0757.top`.

## Quick Start (Windows PowerShell 5.1)

```powershell
cd C:\Users\rac\authichain-unified
node --check .\tools\agentic-directory-bridge\agentic-dir-bridge.mjs

# 1. Read-only discovery (agent-card, mcp/server-card, x402, llms.txt)
node .\tools\agentic-directory-bridge\agentic-dir-bridge.mjs discover https://authichain.com

# 2. Read-only MCP tool catalog (handles both JSON and SSE responses)
node .\tools\agentic-directory-bridge\agentic-dir-bridge.mjs mcp-list https://agentvalley.dev/mcp
node .\tools\agentic-directory-bridge\agentic-dir-bridge.mjs mcp-list https://a2awire.com/mcp/connectors/agent-inbox/http

# 3. Safe dry-run A2A JSON-RPC 2.0 message/send (no HTTP POST sent)
node .\tools\agentic-directory-bridge\agentic-dir-bridge.mjs a2a-ping https://authichain.com/api/a2a --dry-run --lang en
```

## JSONL Observability Log
Every command appends one scrubbed JSON line to `agentic-dir-bridge.log.jsonl` (override with `--log <path>`):
`timestamp`, `command`, `url`, `httpStatus`, `latencyMs`, `lang`, `mode`, `outcome`, `cors`, plus optional `bytes`, `clue`, `transport`, `toolCount`, or `messageId`.

## Free ($0) Verified Directory Sources
- **Agent Valley MCP (`https://agentvalley.dev/mcp`)** — 27 no-key tools (`check_a2a_agent`, `check_mcp_server`, `agent_message`, `create_inbox`, `read_inbox`, `ack_inbox`, `agent_webhook`, `wait_for`, etc.)
- **Official MCP Registry (`https://registry.modelcontextprotocol.io/v0.1/servers`)** — public read-only REST catalog (no auth)
- **A2AWire Agent Inbox (`https://a2awire.com/mcp/connectors/agent-inbox/http`)** — 10 no-key mailbox/webhook tools
- **Agentic Terminal Directory (`https://mcp.agenticterminal.ai/mcp`)** — SSE-backed read-only merchant directory
