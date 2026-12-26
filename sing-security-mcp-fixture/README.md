# Synthetic MCP evidence fixture (review package)

A self-contained package for an independent, pro-bono review of AuthiChain's proposed **Interoperability Assurance Methodology v1.0.0**, applied to one synthetic Model Context Protocol (MCP) server.

- No dependencies: Node.js standard library only, no `npm install`.
- No network, no secrets, no personal data, no production systems.
- Deterministic: the same source on the pinned Node version produces a byte-identical manifest.

| File | Purpose |
| --- | --- |
| `fixture/server.mjs` | The synthetic MCP server (stdio). |
| `capture.mjs` | Runs the fixed request script and writes the evidence manifest. |
| `lib/canonical.mjs` | Canonical JSON and SHA-256 helpers. |
| `preflight.mjs` | Offline structure and scope check. |
| `test/determinism.test.mjs` | Captures twice and checks the hashes match; checks the variants. |
| `evidence/manifest.json` | The published manifest (canonical JSON, no trailing newline). |
| `evidence/manifest.sha256` | Its expected SHA-256. |
| `METHOD.md` | What the capture records and how statuses are assigned. |
| `LIMITATIONS.md` | Stated limits of the method and package. |
| `CLAIMS-MAP.md` | Claims C1 to C4 mapped to evidence. |
| `REPRODUCE.md` | Exact commands and expected output. |

This is not a security audit, certification, endorsement, or guarantee of any security outcome. The methodology is proposed, not a standard.
