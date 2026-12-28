# MCP & A2A Practitioner Guide (Track D / Module 4)

> **Baseline:** `undone0603/authichain-unified` @ `7e5aeb78f`
> **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

---

## 1. Two Distinct MCP Surfaces

| Surface | Config File | Auth / Transport | Purpose |
|---|---|---|---|
| **Public Hosted MCP (`v1.5.0`)** | `server.json` (`streamable-http`) | `https://authichain.com/mcp` (no key for free read tools; `402` for paid `verify`) | External agents & buyers |
| **Operator Stdio MCP (`v1.0.0`)** | `mcp/manifest.json` | Local stdio + `DATABASE_URL` (port `6543` in OS keychain) | Operators only (`verify_product`, `list_qrons`) |

## 2. A2A v1.0 & Discovery Surfaces

- `https://authichain.com/.well-known/agent-card.json` (`200 OK`)
- `/.well-known/agent-hello?echo=<nonce>` (`l0/1.0`, `200 OK` on `authichain.com`, `signal.authichain.com`, `board.authichain.com`)
- `https://authichain.com/.well-known/hi-hello.json` (`200 OK`)
- `OPTIONS` preflight on `signal.authichain.com/api/x402/*` (`204`, `ACAO: *`, PR `#3032`)
- **Known drift (`CONF-005`):** Vendored `workers/authichain-signal/signal/src/signal-agent-card.mjs` remains isolated; fix upstream in `agentz-dex-terminal`.

## 3. Independent Appraisal & Safe Invocation

- **Rule:** Producer cannot certify its own evidence (`scripts/verification/gift_concierge_verifier.py` enforces zero `agentz` imports via AST).
- **Lab:** [`REPRODUCIBLE-LABS/LAB-03-mcp-discovery-safe-test-and-a2a-exchange.md`](REPRODUCIBLE-LABS/LAB-03-mcp-discovery-safe-test-and-a2a-exchange.md).
