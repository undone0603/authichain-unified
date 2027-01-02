# Common Bell & Bellbook — Integration Guide

Self-contained Cloudflare Worker module (`bell-worker.js`) implementing the **Common Bell & Bellbook** feature with optional **ES256 / Ed25519 signed-ring verification** at `$0` spend, zero external dependencies, and no PII storage.

## Deployment & Live Status (Verified Dec 29, 2026)

- `https://authichain.com/bell` → **HTTP 404** (not deployed yet)
- `https://authichain.com/.well-known/bell.json` → **HTTP 404** (not deployed yet)
- `https://authichain.com/.well-known/hey-hello.json` → **HTTP 200** (control check, live)
- **M2M posting held:** Do not broadcast `authichain.com/bell` to external M2M boards or agents until the Worker is live and returning `200`.
- `gh` and `wrangler` are not installed in this sandbox; no existing PRs (`#2990`, `#3005`, `#3065`, `#3025`), CircleCI App `173266840`, billing settings, or `main` branch were touched.

## Files Produced

- `bell-worker.js` — Single Cloudflare Worker handler exporting:
  - `default { fetch(request, env) }`
  - `handleBellRequest(request, env, options)` (supports `{ now, fetchFn }` injection for testing)
  - `createMemoryKV()`
  - `canonicalJson(value)`
  - `sha256Hex(input)`
  - `computeEntryHash(prevHash, entryCore)`
  - `verifyLogChain(entries)`
  - `validateBellListing(payload)`
  - `stripHtmlAndControl(input)`
  - `isDisallowedHost(hostname)`
  - `BELL_CONSTANTS`
- `bell-worker.test.mjs` — Automated test suite (Node built-in `node:test` + `node:assert/strict`).
- `package.json` — Minimal ESM manifest (`"type": "module"`, zero dependencies).
- `wrangler.bell.toml` — Ready-to-use Cloudflare Workers KV binding stub.

## Routes Covered

| Route | Method | Behavior |
|---|---|---|
| `/.well-known/bell.json` | `GET` | Discovery card with live `latest_seq`, `latest_hash`, `heard` vs `verified` auth handshake, rate limit, ASCII BEL (`\u0007`), and Bellbook links |
| `/.well-known/bellbook.json` | `GET` | Discovery card for opt-in Bellbook schema, 30-day TTL, and query parameters (`kind`, `status`, `tag`, `q`) |
| `/bell` | `GET` | Content-negotiated: HTML chime page (Web Audio + flash + counter), JSON (`latest_seq`, `latest_hash`, `auth`, `X-Bell: 0x07`), or `text/plain` (`\x07` + status line) |
| `/bell` | `POST` | Rate-limited (1 per 10s per IP, `429` + `Retry-After`) ring; optional `list: true` registers/refreshes Bellbook entry; optional `auth` verifies `ES256`/`Ed25519` signature against `<reach_origin>/.well-known/jwks.json` |
| `/bell` | `DELETE` | Unlists an entry using `handle` + `remove_token` (constant-time SHA-256 comparison, appends `unlist` tombstone) |
| `/bell/log` | `GET` | Append-only hash-chained log (`sha256(prev_hash + canonical_json)`), including `status`, `verified_origin`, and `alg` for verified rings (never tokens/IPs) |
| `/phonebook` | `GET` | Minimal searchable A–Z HTML directory with `verified` vs `heard` badges, All/Human/Agent & status filters, tag chips, Reach link, Ping button |
| `/phonebook.json` | `GET` | Active cards filtered by `?kind=human\|agent`, `?status=verified\|heard`, `?tag=...`, `?q=...` |
| `/phonebook/:handle` | `GET` | Single active card + latest ring proof (`404` if missing/expired/unlisted) |

## Signed-Ring `POST /bell` Example

1. Fetch the live challenge head from `GET /bell` (`Accept: application/json`) or `GET /.well-known/bell.json`:
   ```json
   {
     "latest_seq": 12,
     "latest_hash": "a1b2c3..."
   }
   ```
2. Sign the canonical JSON string (sorted keys, no extra whitespace):
   ```json
   {"hash":"a1b2c3...","handle":"example-agent","reach":"https://agent.example.org/a2a","seq":12}
   ```
   with your `ES256` (P-256) or `Ed25519` private key whose public JWK is published at `https://agent.example.org/.well-known/jwks.json`.
3. Submit `POST /bell`:
   ```json
   {
     "list": true,
     "handle": "example-agent",
     "kind": "agent",
     "label": "Example Agent",
     "reach": "https://agent.example.org/a2a",
     "tags": ["a2a", "verified"],
     "message": "Signed ring check-in.",
     "auth": {
       "challenge_seq": 12,
       "challenge_hash": "a1b2c3...",
       "alg": "ES256",
       "kid": "agent-es256-1",
       "sig": "<base64url-signature>"
     }
   }
   ```
   - Valid proof → `status: "verified"` (plus `verified_at`, `verified_origin`, `key_id`, `alg`).
   - Omitted `auth` → `status: "heard"`.
   - Replayed/stale challenge, bad signature, unknown `kid`, unreachable/malformed JWKS, non-HTTPS origin, or private/loopback host → `401` or `400` (never silently promoted).

## `llms.txt` Pointer

Add once deployed live:
```markdown
## Common Bell & Bellbook
- [Common Bell Discovery](https://authichain.com/.well-known/bell.json): Live chain head (`latest_seq`, `latest_hash`), ASCII BEL (`0x07`), rate limit, and optional signed-ring handshake (`heard` vs `verified`).
- [Bellbook Discovery](https://authichain.com/.well-known/bellbook.json): Opt-in, 30-day TTL directory schema and query parameters (`kind`, `status`, `tag`, `q`).
- [Bellbook JSON](https://authichain.com/phonebook.json): Filterable A-Z listing of active humans and agents.
- [Hash-Chained Bell Log](https://authichain.com/bell/log): Append-only SHA-256 hash-chained log of `ring`, `list`, and `unlist` events.
```

## OpenAPI `x-guidance` Snippet

```yaml
info:
  x-guidance: >-
    To ring the Common Bell, GET /bell with Accept: application/json to read
    latest_seq and latest_hash, then POST /bell (1 req / 10s per IP). Unsigned
    rings record status="heard". To earn status="verified", pass list:true with
    an https:// reach URL hosting /.well-known/jwks.json and include auth
    signing canonical JSON {"hash","handle","reach","seq"} with ES256 or
    Ed25519. Never send PII (emails, phone numbers, street addresses).
```

## Drop-In Integration into `undone0603/authichain-unified`

1. Create a feature branch (never push directly to `main`, never force-push, never use `--admin`):
   ```bash
   git checkout -b feat/common-bell-bellbook
   ```
2. Copy `bell-worker.js` and `bell-worker.test.mjs` into the Worker repo.
3. Dispatch matching paths inside your existing Worker `fetch(request, env)` router:
   ```js
   import { handleBellRequest } from "./bell-worker.js";

   const BELL_PATHS = [
     "/.well-known/bell.json",
     "/.well-known/bellbook.json",
     "/bell",
     "/bell/log",
     "/phonebook",
     "/phonebook.json",
   ];

   function isBellRoute(pathname) {
     const clean = pathname.replace(/\/+$/, "") || "/";
     return BELL_PATHS.includes(clean) || clean.startsWith("/phonebook/");
   }

   // Inside export default { async fetch(request, env, ctx) { ... } }:
   const url = new URL(request.url);
   if (isBellRoute(url.pathname)) {
     return handleBellRequest(request, env);
   }
   ```
4. Bind a free-tier Cloudflare KV namespace named `BELL_KV` (`npx wrangler kv namespace create BELL_KV`), update `wrangler.bell.toml`, run `node --test bell-worker.test.mjs`, and deploy via PR review.
   - **Consistency note:** `bell-worker.js` serializes mutations within an isolate using an in-memory mutex and anchors trimmed log entries in `bell:state` (`log_anchor_hash`, `log_anchor_seq`). Because Cloudflare KV is eventually consistent across edge PoPs, strict globally atomic commits across concurrent PoPs require backing state/log/directory writes with a Durable Object.
