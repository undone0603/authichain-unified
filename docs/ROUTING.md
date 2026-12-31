# Cloudflare routing contract

Last updated 2026-12-31. Complements `docs/NETWORK.md`, `docs/ESTATE.md`, and `docs/ACCESS.md`.

**First:** if `curl -sI https://authichain.com/` 302s to `strainchainexecutiveteam.cloudflareaccess.com`, stop. Workers never see the request. Fix Access per `docs/ACCESS.md`.

## Rule

The authichain-com Worker owns the canonical public identity and protocol discovery paths before any APP_WORKER proxy. Product/application paths may proxy to authichain-edge-router; the public identity endpoints below must not.
A zone wildcard without a live APP_WORKER / APP_ORIGIN binding can swallow application paths such as /onboard, /verify, /dapp, and /api.

Never send customers to `*.vercel.app`.

## Intended globs

### authichain.com

| Pattern                             | Worker                                                                                                                                                                                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/` (landing assets only)           | `authichain-com`                                                                                                                                                                                                                             |
| `/pricing`                          | `authichain-com` (catalogue from `src/lib/plans.ts`; not the Next.js page)                                                                                                                                                                   |
| `/.well-known/did.json`             | `authichain-com` (`tryHandleBotIdentity`; root did:web:authichain.com agent-issuer DID)                                                                                                                                                      |
| `/.well-known/http-message-signatures-directory` | `authichain-com` (`tryHandleBotIdentity`; root issuer + bot Ed25519 HTTP-signature key directory)                                                                                                                        |
| `/.well-known/jwks.json`            | `authichain-com` (`tryHandleProtocolJwks`; canonical attestation + receipt verification JWKS)                                                                                                                                               |
| `/protocol/jwks.json`, `/protocol/issuer.json` | `authichain-com` (`tryHandleProtocolJwks`; same attestation issuer/JWKS contract)                                                                                                                                              |
| `/.well-known/x402.json`            | `authichain-com` (`tryHandleX402` catalog; also mounted on edge-router)                                                                                                                                                                      |
| `/verify*`, `/onboard*`, `/anchor*` | `authichain-edge-router` (or service-bind from landing)                                                                                                                                                                                      |
| `/api/qron-register*`               | `authichain-qron-provenance`                                                                                                                                                                                                                 |
| `/api/generate*`                    | `authichain-edge-router` (credits + proxy to `qron-image-gen`)                                                                                                                                                                               |
| `/api/*` (rest on apex)             | `authichain-edge-router` via landing `APP_WORKER` (not the Next.js app; Vercel is gone)                                                                                                                                                      |
| `api.authichain.com/*`              | `authichain-api-gateway`                                                                                                                                                                                                                     |
| `dashboard.authichain.com/*`        | `authichain-dashboard`                                                                                                                                                                                                                       |
| `claw.authichain.com/*`             | `authichain-openclaw`                                                                                                                                                                                                                        |
| `agentz.authichain.com/*`           | **$0 path:** Cloudflare Tunnel → `127.0.0.1:8000` (`scripts/agentz-tunnel/`). Do **not** attach a Worker route while Tunnel DNS owns the hostname — delete `agentz.authichain.com/*` on `authichain-agentz` or leave that worker undeployed. |
| `claw-gateway.authichain.com/hooks/(wake\|agent)` | Same Cloudflare Tunnel → OpenClaw gateway on `127.0.0.1:18789`, behind Access with a service token. Only the hook paths are routed; the gateway UI and tools stay local. Called by `authichain-openclaw`. |

The identity paths /.well-known/did.json, /.well-known/http-message-signatures-directory, /.well-known/jwks.json, /protocol/jwks.json, and /protocol/issuer.json are intercepted by authichain-com before APP_WORKER. Do not proxy them to the app Worker. /dapp 302s to /dashboard on the landing worker (edge-router also serves /dapp as the console). /dashboard, /dapp, /generate, /onboard, /verify, /login, /authenticate, and remaining /api/* paths reach APP_WORKER (authichain-edge-router). Money + agent routes: `GET /api/checkout/dpp` (303 Stripe), `GET /pricing` (landing HTML from `listedPlans`), `POST /api/stripe/webhook` (**Stripe Dashboard URL** — live account already points here; do not use retired `/api/webhooks/stripe`), `GET /api/generate` (200 health) + `POST /api/generate` (401 without session, then credit deduct + proxy to `qron-image-gen`; not the Next.js route and not `authichain-api-gateway`), `GET /api/x402` + `/api/x402/health` + `GET /api/x402/catalog` + `GET /.well-known/x402.json` + `GET /api/v1/agent-verify` (health/catalog 200 — answered on **landing** before the APP_WORKER proxy and mounted on the edge router), public docs `GET /x402` (200 HTML), unpaid `POST /api/x402` → 402, `POST /api/v1/attestation`. `/dapp*` may stay behind Access. `/verify*` and `/onboard*` must not.

The public identity/protocol endpoints are not dependent on APP_WORKER; they are handled directly by authichain-com. For application paths, do not cut authichain.com/* to a landing worker that cannot proxy until authichain-edge-router is confirmed deployed (CLOUDFLARE_DEPLOY_ENABLED). Prefer specific globs.

### app.* hosts (owner DNS)

`app.authichain.com` 522s when the hostname is orange-clouded to a dead origin (retired Vercel). `/dashboard` is live on `authichain-edge-router` (`app.authichain.com/*`). **`GET /` 302s to `/dashboard`** (edge-router `isAppHostname` + landing `app.authichain.com/` route). Live probe 2026-09-19: 302, not 404. Owner DNS steps:

1. Cloudflare → authichain.com zone → DNS → `app` CNAME to the zone apex or `100::` (Workers-only) **or** leave the existing record
2. Proxy status: **orange cloud** (proxied)
3. Workers → `authichain-edge-router` → Routes must include `app.authichain.com/*`
4. Do **not** point `app` at `*.vercel.app`
5. Confirm: `curl -sI https://app.authichain.com/dashboard` is not 522

`app.govchain.us` and `app.strainchain.io` are not registered in-repo (those zones have no Worker route yet). Owner steps: add a CNAME `app` on each zone, orange-cloud it, then add `[[routes]] pattern = "app.<zone>/*"` to the matching landing worker (or to `authichain-edge-router` if the zone is attached). Until then, CTAs stay on the apex paths (`/onboard`, `/generate`).

### qron.space

| Pattern          | Worker                                                   |
| ---------------- | -------------------------------------------------------- |
| `/`              | `qron-space`                                             |
| `/pricing`       | `qron-space` (same `listedPlans` catalogue)              |
| `/generate*`     | app / edge router                                        |
| `/api/generate*` | app / edge router (same APP_ORIGIN proxy as `/generate`) |

### govchain.us

| Pattern     | Worker        |
| ----------- | ------------- |
| `/`         | `govchain-us` |
| `/onboard*` | app           |

CTAs: `https://govchain.us/onboard` only.

### strainchain.io

| Pattern                                 | Worker                              |
| --------------------------------------- | ----------------------------------- |
| `/`                                     | `strainchain-io`                    |
| `/onboard*`, `/genetics*`, `/passport*` | `APP_ORIGIN=https://authichain.com` |

## Root `worker/` (`wrangler.toml` name = authichain)

Has **no `[[routes]]`**. Treat as library/stub until a hostname is attached. Do not run fake `POST /api/register` hashes in production.

## Probe

```
curl -sI https://authichain.com/verify
curl -sI https://authichain.com/.well-known/jwks.json
curl -sI https://authichain.com/generate
curl -s https://authichain.com/api/generate
curl -s -X POST https://authichain.com/api/generate -H 'content-type: application/json' -d '{"targetUrl":"https://example.com","prompt":"neon"}'
curl -sI https://govchain.us/onboard
curl -sI https://strainchain.io/onboard
```

Fail = `location: …cloudflareaccess.com…`.
Pass = 200 (or app 404). Then read `cf-worker` for which script answered.
