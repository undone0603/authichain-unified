# AuthiChain Local Verification Bridge (`authichain-local-bridge.mjs`)

A zero-dependency, strictly read-only local verification adapter built with pure Node 22 built-ins (`node:crypto`, `node:fs`, `node:http`, `node:path`, `node:readline`).

This utility runs entirely on your local Windows machine. It binds only to `127.0.0.1` and never exposes your computer to external networks or cloud sessions.

## Guardrails

- **Localhost only:** `--serve` binds strictly to `127.0.0.1` (default port `4099`), never `0.0.0.0`.
- **Read-only only:** HTTP routes accept strictly `GET` requests. No file writes, no shell execution, no wallet actions, no outbound email, and no git commits or pushes.
- **Sensitive file protection:** Blocks reading `.env` files, private keys (`*.pem`, `*.key`, `id_rsa`, `id_ed25519`, `*.p12`, `*.pfx`), credential files, and symbolic links.
- **Fixed dry-run endpoint:** Remote check performs only `GET https://authichain.com/api/x402?dry_run=true` and verifies `charged: false`.

## Requirements

- Node.js 22+ (uses built-in modules and global `fetch`)
- Place `authichain-local-bridge.mjs` in `C:\Users\rac\authichain-unified`

## 1. CLI Check Mode (`--check`, default)

Verifies both local snapshot files:

- `bet-2026-12-26-masterailabs.json` (`663` bytes, SHA-256 `3d687fae2bfa6e04c1b455e1c520542bc9516288a9654c54ca0887fa217e774a`)
- `bet-2026-12-26-masterailabs.json.ots` (`191` bytes, SHA-256 `fa4305fe5ad8384a7f8e998fadb5c9fd5cf7496c82782b68cbf86350fd7ad8ff`)

And checks `GET https://authichain.com/api/x402?dry_run=true` (`charged: false`).

```powershell
cd C:\Users\rac\authichain-unified
node .\authichain-local-bridge.mjs --check
```

Verify local files only (skip the live network request):

```powershell
cd C:\Users\rac\authichain-unified
node .\authichain-local-bridge.mjs --check --skip-network
```

Verify a custom file with an expected SHA-256 digest:

```powershell
cd C:\Users\rac\authichain-unified
node .\authichain-local-bridge.mjs --check --file .\bet-2026-12-26-masterailabs.json --expected-sha256 3d687fae2bfa6e04c1b455e1c520542bc9516288a9654c54ca0887fa217e774a
```

## 2. Localhost HTTP Adapter Mode (`--serve`)

Starts a read-only `GET` server bound to `127.0.0.1:4099`:

```powershell
cd C:\Users\rac\authichain-unified
node .\authichain-local-bridge.mjs --serve --port 4099
```

Available routes:

- `GET http://127.0.0.1:4099/health`
- `GET http://127.0.0.1:4099/verify/bet`
- `GET http://127.0.0.1:4099/verify/x402-dry-run`
- `GET http://127.0.0.1:4099/verify/all`

Quick verification from a second PowerShell window:

```powershell
cd C:\Users\rac\authichain-unified
Invoke-RestMethod http://127.0.0.1:4099/health
Invoke-RestMethod http://127.0.0.1:4099/verify/all
```

Non-`GET` requests return `405 Method Not Allowed`.

## 3. Stdio MCP Adapter Mode (`--mcp`)

Runs a minimal JSON-RPC 2.0 MCP server over `stdin`/`stdout` implementing `initialize`, `ping`, `tools/list`, and `tools/call`.

Exposed read-only tools:

- `verify_local_snapshot`: verifies the default snapshot pair or a single relative file inside `--base-dir`.
- `check_x402_dry_run`: runs `GET https://authichain.com/api/x402?dry_run=true` and checks `charged === false`.

Manual quick test in PowerShell:

```powershell
cd C:\Users\rac\authichain-unified
'{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node .\authichain-local-bridge.mjs --mcp --base-dir C:\Users\rac\authichain-unified
```

### MCP Client Config Snippet (Claude Desktop / Cursor)

```json
{
  "mcpServers": {
    "authichain-local-bridge": {
      "command": "node",
      "args": [
        "C:\\Users\\rac\\authichain-unified\\authichain-local-bridge.mjs",
        "--mcp",
        "--base-dir",
        "C:\\Users\\rac\\authichain-unified"
      ]
    }
  }
}
```

Note: Because this is a local stdio MCP server, only local MCP clients running on your own PC can invoke it. It does not expose your PC to any remote or cloud session.
