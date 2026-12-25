# authichain-signal

AuthiChain Signal (`https://signal.authichain.com`) on Cloudflare Workers, so the
paid x402 shop runs without the home PC. Until now it was `node src/server.mjs`
from `undone0603/agentz-dex-terminal` on the PC, published through the
`agentz-dex` cloudflared named tunnel (Cloudflare 1033 whenever the PC or the
tunnel was down).

Same URLs, same payTo (`0x5db511706FB6317cd23A7655F67450c5AC6e6AA2`), same Base
USDC asset, same prices, same response bodies and headers. Free tier only.

## How it works

| PC process | Worker |
| --- | --- |
| `node src/server.mjs` (one process, in-memory state) | one SQLite-backed Durable Object `SignalShop` named `signal` runs the same `server.mjs` |
| state files in the working dir: `night-book.json`, `night-book.paid.jsonl`, `night-chain.jsonl`, `night.log` | same files, stored in the Durable Object's SQLite through a synchronous `node:fs` stand-in (`src/runtime/virtual-fs.mjs`, `sql-store.mjs`) |
| PC files read by literal path (`C:\Users\rac\.grok\long-running-background-tasks\{agent-tools-claim,sarnai-claim,402index-claim,agentz-flywheel}.json`) | imported once into the same store under the same literal paths (snapshot) |
| `http.createServer` on 127.0.0.1:3099 behind cloudflared | Fetch `Request` → the same `(req, res)` handler (`src/runtime/http.mjs`); the socket looks like cloudflared's (loopback + `cf-connecting-ip`), so client-IP rate limits and "loopback only" admin routes behave as before (admin routes stay closed: the Host is public) |
| `setInterval(tick, 9 s)`, payer-cover refresh every 60 s | the same callbacks, captured at boot and run from the Durable Object alarm every `SIGNAL_TICK_SECONDS` (60) |
| facilitator settle / settle-loop, Base RPC `eth_getCode` etc. | unchanged `fetch()` calls from the Durable Object (no wall-time limit while the buyer is connected) |
| CDP / PayAI keys from `x402-payer\.env` | Worker secrets |

`signal/` is a vendored copy of `agentz-dex-terminal` (src, tests, README,
server.json; not its PC scripts) at the commit in `signal/VENDORED_FROM.json`,
made by `scripts/vendor-signal.mjs`. `src/*.mjs` is byte-for-byte upstream
except five asserted import lines:

1. `node:fs` → `src/runtime/fs.mjs` (VirtualFs in the Worker, real `node:fs` under Node)
2. `node:http` → `src/runtime/http.mjs` (server.mjs)
3. `HERE` for `terminal.html` → `runtimeSourceDir()` (server.mjs)
4. `keccak-256` → pure-JS Keccak (`src/runtime/keccak.mjs`): Workers' `node:crypto` has no keccak, and pass-proof signatures need it
5. `node:crypto` → `src/runtime/crypto.mjs` (x402.mjs): identical, except `sign()` falls back to pure-JS ECDSA P-256 because Workers cannot sign ES256 with `node:crypto` (CDP JWT when the CDP secret is an EC PEM)

To pick up a newer upstream: `node scripts/vendor-signal.mjs --from <agentz-dex-terminal checkout>`, then run the tests.

## Tests

```bash
cd workers/authichain-signal
node --test test/*.test.mjs  # Worker runtime, Node-vs-Worker parity, money paths, SQLite store
(cd signal && node --test)   # the full upstream suite against the patched vendored src
npx wrangler@4.149.0 deploy --dry-run --minify --outdir /tmp/signal-dist
```

No package.json on purpose: the Worker has no dependencies, so the root
`pnpm-lock.yaml` is untouched.

## Cutover checklist (PC → Worker)

Do it while the PC and its internet still work (before Dec 25). Everything is $0.

1. **Secrets** (from `workers/authichain-signal`, signed in with `npx wrangler login` or `CLOUDFLARE_API_TOKEN`):
   ```
   npx wrangler secret put SIGNAL_ADMIN_TOKEN      # 32+ random chars; keep it for steps 4 and rollback
   npx wrangler secret put CDP_API_KEY_ID          # from C:\Users\rac\.grok\long-running-background-tasks\x402-payer\.env
   npx wrangler secret put CDP_API_KEY_SECRET      # same file
   npx wrangler secret put PAYAI_API_KEY_ID        # only if that .env has it
   npx wrangler secret put PAYAI_API_KEY_SECRET    # only if that .env has it
   ```
   `wrangler secret put` on a Worker that does not exist yet creates it (no route, no traffic). If the PC sets `X402_FACILITATOR_URL` or `BASE_RPC_URL` anywhere, set the same value as a secret too; the live health card advertises xpay, which means it ran with the default.
2. **Free-tier resources:** none to create by hand. The Durable Object namespace (`SignalShop`, SQLite) is created by the `v1` migration on the first deploy. No KV or D1 is used.
3. **Stop the PC server** (end the `node ... src\server.mjs` process and disable the `AuthiChain cloudflared agentz-dex` / start-signal-stack scheduled tasks so the watchdog does not restart it). Leave the tunnel config and DNS alone.
4. **Deploy:** `npx wrangler deploy --minify --keep-vars` in `workers/authichain-signal` (or dispatch *Deploy Workers* with `worker=authichain-signal` once this is on main, if the self-hosted runner is up). From this moment the route `signal.authichain.com/*` answers from the Worker: `503 signal_migrating, charged:false, Retry-After: 120` until step 5.
5. **Copy the state** (PowerShell on the PC, from this repo):
   ```
   $env:SIGNAL_ADMIN_TOKEN = '<the token from step 1>'
   node workers\authichain-signal\scripts\signal-state.mjs push --dir <agentz-dex-terminal folder where night-book.json lives>
   ```
   It uploads the four state files plus the four claim files in 512 KB parts, commits, and prints the PC chain count next to the Worker's `/api/verify` count (Worker = PC + 1 BOOT receipt). Exit code 1 means the chain did not verify: roll back.
6. **Smoke:** `curl -i https://signal.authichain.com/api/x402/signal` (402, `x-payment-amount: 10000`, payTo above), `/api/x402/discovery`, `/api/x402/pass`, `/api/x402/token-verdict?token=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, `/openapi.json`, `/.well-known/x402`, `/.well-known/agent.json`, `/llms.txt`, `/offer`, `/.well-known/402index-verify.txt`, `/api/verify`. Right after the import the paid routes may answer 503 `stale_tape` (charged:false) until a scan clears a signal; see *Stale tape after a fresh start* below for how long that can take.
7. Watch `npx wrangler tail authichain-signal` for a few alarms (look for `exceededCpu`, see below).

**DNS:** nothing changes. The Worker route is more specific than the proxied `signal` CNAME to the tunnel, so the route wins. The tunnel and its CNAME stay as the fallback.

## Rollback (Worker → PC tunnel)

1. Pull the Worker's state so no payment booked on the Worker is lost (replay protection lives in it):
   `node workers\authichain-signal\scripts\signal-state.mjs pull --dir <agentz-dex-terminal folder>` (existing files are kept as `*.pre-pull-<time>.bak`).
2. Remove the route: dashboard → Workers & Pages → authichain-signal → Settings → Domains & Routes → delete `signal.authichain.com/*` (or `npx wrangler delete --name authichain-signal`, which also deletes the stored state, so pull first).
3. Start the PC stack again (`scripts\start-signal-stack.ps1` / re-enable the scheduled tasks). The tunnel CNAME serves as soon as cloudflared connects.

A Worker-only rollback (bad new version, state fine): `npx wrangler rollback --name authichain-signal`.

## Free tier: what fits and what does not

Measured with the in-process harness (same V8 as workerd) on a 3,000-receipt chain (live has 2,981):

| Work | CPU | Free tier |
| --- | --- | --- |
| Front Worker (forwards to the Durable Object) | < 1 ms | fits 10 ms |
| Quote / catalog / card requests once booted | 0.6 to 5 ms | fits 10 ms |
| Boot (module eval + book + verify whole chain) | ~60 ms + ~20 ms per 1,000 receipts | over 10 ms; once per isolate start |
| `/api/verify` (re-hashes the chain) | ~45 ms at 3,000 receipts | over 10 ms |
| Alarm scan (DexScreener + Gecko + RPC parse) | ~40 to 70 ms | over 10 ms, every minute |

Cloudflare's docs disagree about which CPU limit applies to a SQLite Durable Object on Workers Free (the Durable Objects limits page says 30 s per invocation, the Workers page says 10 ms; open docs issue cloudflare/cloudflare-docs#35901). Each isolate also has documented "built-in flexibility" for infrequent overruns. If the Durable Object gets 30 s, everything fits. If it gets 10 ms:

- Quotes, settlement and paid answers still work once the object has booted (boot is infrequent).
- The per-minute scan may be cut off with `exceededCpu`. Then the tape goes stale and the existing stale-tape guard pauses sales (`503`, `charged:false`): no buyer is charged for stale data, but nothing sells.
- Honest workarounds, cheapest first: raise `SIGNAL_TICK_SECONDS` (for example 300) so overruns are infrequent; or Workers Paid ($5/month, 30 s CPU), which needs your OK under "no payments until revenue". There is no free host that keeps both the scan and the PC off.

Other free limits, with this design: ~1,440 alarms/day + traffic against 100k Durable Object requests/day (the 100k Workers requests/day is shared by every Worker on the account); ~19k store writes/day (~40k SQLite rows with indexes) against 100k; duration well under 13k GB-s/day because the object can hibernate between alarms; storage grows ~1 MB/day of receipts at a 60 s scan against 5 GB.

## Boot: once per isolate

`server.mjs` is an ES module, so an isolate can evaluate it, and boot the server, only once. A Durable Object *instance* can be constructed more than once in one isolate (workerd resets the object after an uncaught exception, or re-creates it after eviction). `bootSignalAppOnce` in `src/runtime/signal-app.mjs` keeps the boot promise at module scope: every instance and request in the isolate gets the same app, each new instance only rebinds the app to its own `ctx.storage`, and only a rejected boot clears the cache so the next request or alarm can retry. Before this, the second instance threw `Signal server already booted in this isolate` and served 503 until the isolate died (deploy of 2026-12-23, version 7b99ba27). Tests: `test/boot-once.test.mjs`, `test/worker-do-boot.test.mjs`.

## Stale tape after a fresh start

The paid routes (`/api/x402/signal`, `/token-verdict`, `/discovery`, `/pass`) refuse to charge while the tape is stale (`tapeStatus()` in `signal/src/server.mjs`, `tapeFreshness()` in `signal/src/x402.mjs`). The tape is fresh only when **both** hold:

1. the scanner has finished a poll in this isolate (`state.scannerPolledAt`, in memory only; until then the cause is `scanner_booting`), and
2. there is a signal younger than `STALE_TAPE_HOURS` (24): a live WATCH (`latestAlphaSignal`) or the last Base-RPC-cleared candidate (`lastClear`). Both are saved in `night-book.json`.

A commit with `?fresh=start-with-empty-history` starts with neither, so the paid routes answer `503 stale_tape`, cause `no_signal`, `Retry-After: 900`, nothing charged. That is the guard working, not a bug: it is what the 2026-12-23 smoke saw at 22:34 UTC. An import of the PC's `night-book.json` carries `lastClear` over, so it does not hit this unless the PC's last clear is older than 24 h.

How long until it clears, with `SIGNAL_TICK_SECONDS=300`:

- **Scan 1 runs at boot** (the commit): the server's listen callback calls `tick()` once directly. It ends `scanner_booting` within seconds. It clears `no_signal` only if that poll finds a candidate that passes the scanner screens (among them: not a major, liquidity and volume-spike limits in `CONFIG`, and a safe Base RPC bytecode check; 1 to 4 RPC checks per scan).
- **After that, one scan per alarm**: the commit arms the alarm for commit + 300 s, and every alarm runs the captured 9 s scanner loop once and re-arms for another 300 s. So the second chance is about 5 min after the commit, then every 5 min (12 scans an hour, against about 400 an hour on the PC at 9 s, or 60 an hour at the 60 s default).
- **There is no fixed upper bound.** The earliest is the boot scan (seconds); otherwise it is the first 5-minute scan whose candidates clear, which depends on the market and on Base RPC answering (an RPC `retry` clears nothing). Buyers who read the 503 are told to come back in 900 s, i.e. after about three scans.
- Once one signal has cleared, the tape stays fresh for 24 h after it, across restarts (the book keeps it). A new isolate shows `scanner_booting` only for the seconds its own boot scan takes.

To check without paying: a plain `GET /api/x402/signal` returns the free `stale_tape` body while sales are paused, and a 402 once the tape is fresh. Do not bypass this with `STALE_TAPE_HOURS=0`: that turns the guard off and sells a tape with no signal.

## Track record (signed, publicly scored)

`src/track-record.mjs`, outside the vendored server (`signal/src` is untouched).

- **Receipts.** Every successful paid answer (status 200 with `PAYMENT-RESPONSE`) from `/api/x402/signal` and `/api/x402/token-verdict` is appended to an append-only, hash-chained log in the Durable Object's SQLite (`track_log`; outcomes in `track_outcomes`, `INSERT OR IGNORE` only, never updated or deleted). The receipt `{v, seq, call_id, issued_at, route, inputs, result, prev_hash, hash, signature}` is returned in response headers only (`X-Signal-Receipt`: base64url JSON, `X-Signal-Receipt-Hash`, `X-Signal-Receipt-Url`); body, status, prices and the server's headers are unchanged (the verdict body has an `additionalProperties: false` schema). Payer and transaction hash are not in the public receipt.
- **Hash and signature.** `hash` = SHA-256 of the canonical JSON (keys sorted, no whitespace) of `{v, seq, call_id, issued_at, route, inputs, result, prev_hash}`; the first `prev_hash` is 64 zeros. `signature.sig` = Ed25519 (base64url) over the 64 ASCII hex characters of `hash`, key by `kid` at `/.well-known/jwks.json`. Without the `SIGNAL_RECEIPT_PRIVATE_JWK` secret, receipts are still logged and chained, `signature` is null, and `/track-record` says so.
- **Scoring (cron `*/15 * * * *`).** Up to 20 outcomes and one DexScreener request (≤ 30 tokens) per run. Rule v1 (text in `SCORING_RULE`, also served on `/track-record`): signal = rank-1 token with a Base address, hit when move > 0; token verdict = PASS only, hit when move > -50%; baseline = DexScreener price read right after the answer (≤ 10 min, else not scored); horizons 1h / 24h / 7d with 30 min / 2 h / 12 h grace (later = `missed_window`, not scored); no price at the horizon = miss.
- **Free endpoints:** `GET /track-record` (summary), `GET /track-record/log?cursor=<last seq>&limit=<1..100>`, `GET /.well-known/jwks.json`. Linked as optional, unpaid info from the agent card, `/.well-known/x402` and `llms.txt`.
- **Owner setup:** `node scripts/receipt-key.mjs > receipt-key.jwk`, `npx wrangler secret put SIGNAL_RECEIPT_PRIVATE_JWK < receipt-key.jwk`, delete the file, deploy. Rotating the key adds a new `kid`; old receipts keep verifying only while the old public key stays published.

Paper signal, not financial advice; no order is placed.

## What does not move

- LM Studio (`127.0.0.1:1234`) is unreachable from Cloudflare; the scanner already treats that as "ok", same as when LM Studio is closed on the PC.
- PC-side helpers stay on the PC and stop when it does: `x402-listing-keep`, `x402-rail-pin`, `probe-heartbeat`, `daily-briefing` (SMTP), and whatever rewrites the four claim files. The claim files are imported once as a snapshot; re-run `push` is not possible after commit, so update them with `reopen` + redeploy + `push` if they change.
- The loopback-only admin routes (`/api/toggle`, `/api/x402/public-url`, `/api/x402/catalog-status`, payer-cover on health) stay closed, as they were through the tunnel.
