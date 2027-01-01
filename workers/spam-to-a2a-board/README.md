# Spam-to-A2A Board Intake & Triage

Commercial Cloudflare Worker package for **Spam-to-A2A Board Intake & Triage** (building on `spam-to-a2a-board-draft`, reference `d9c1e18f-83f1-451a-a571-2fbf8b4a5ca0`, and reusing discovery conventions from PR `#3021` at `2164c2b27`).

## Offer Ladder

| Tier | Price | Mode / Rail | Turnaround |
| --- | --- | --- | --- |
| Dry-Run Demo & Sandbox | `$0` | `POST /ingest?dry_run=true` (`dry_run: true`, zero storage writes) | Instant |
| Automated Classification & Board-Draft Call | `$0.05` | Base USDC `x402` v2 (`POST /a2a`) | Instant |
| Single-Inbox Setup & Verification Review | `$250` | Fixed scope (credited toward pilot) | 3 business days |
| Commercial Multi-Inbox / Custom Board Pilot | `$1,500` | Custom deployment pilot | Scoped |

## Discovery & Contract Endpoints

- `GET /.well-known/agent-card.json` (alias `/.well-known/agent.json`) — A2A v1.0 Agent Card
- `GET` / `OPTIONS` / `HEAD /.well-known/agent-hello` — L0 Hello (`l0/1.0`, sanitized `?echo=`, `Cache-Control: no-store`, `Access-Control-Allow-Origin: *`)
- `GET /.well-known/x402` (alias `/.well-known/x402.json`) — x402 v2 catalog with `extensions.bazaar.discoverable: true`
- `GET /llms.txt` (alias `/.well-known/llms.txt`) — Machine-readable summary for LLM/A2A callers
- `GET /openapi.json` — OpenAPI 3.1 schema
- `GET /offer` — Structured JSON offer ladder
- `GET /health` — Service status, runtime hold flag, and queue counts
- `POST /ingest` — Direct intake (`?dry_run=true` for zero-mutation preview)
- `POST /a2a` — A2A JSON-RPC 2.0 `message/send`

## Safety & Privacy Controls

- `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` on API and discovery responses.
- Automatic redaction of private email headers (`Received`, `DKIM-Signature`, `Authentication-Results`, `Return-Path`, `X-Originating-IP`, `Message-ID`), tokens, secrets, email addresses, phones, and IPs.
- Per-client sliding-window rate limiting (`30 req / 60 s`) and `32 KiB` payload cap.
- `AGENTZ_RUNTIME_HOLD = true`, `external_calls: false`, `auto_reply: false`.

## Local Tests

```bash
cd workers/spam-to-a2a-board
npm test
```
