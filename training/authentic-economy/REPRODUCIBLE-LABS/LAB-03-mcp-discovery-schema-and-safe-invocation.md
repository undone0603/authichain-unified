# LAB-03 — MCP Discovery, Tool-Schema Inspection & Safe Invocation (Scenarios #6, #7, #8)

- **Objective:** Discover an MCP server, inspect schemas, distinguish public hosted `/mcp` (`v1.5.0`) from operator stdio `mcp/manifest.json` (`v1.0.0`), and invoke only safe read-only checks.
- **Prerequisites:** `curl.exe` / `curl`. Only target explicitly authorized endpoints.
- **Sources:** `server.json`, `mcp/manifest.json`, `workers/authichain-com/src/mcp-routes.ts`.
- **Setup & Run:** Inspect `server.json` & `mcp/manifest.json`; send read-only `GET https://authichain.com/mcp` and `GET https://authichain.com/api/x402?dry_run=true`; confirm unpaid `GET https://authichain.com/api/x402` returns `402`.
- **Expected Output:** `GET /mcp` → `200`; `?dry_run=true` → `200`; unpaid `/api/x402` → `402`.
- **Negative Cases:** Paid endpoints returning `200` without payment proof or exposing `DATABASE_URL` fail review.
- **Validation:** Record UTC timestamp, HTTP status, headers, response SHA-256, and `independent_verification: false`.
- **Troubleshooting:** Never pass DB credentials to public hosted `/mcp`.
- **Cleanup:** Remove any temp files written outside git.
- **Instructor & Answer Key:** Tool discovery never grants permission to execute mutating tools.
