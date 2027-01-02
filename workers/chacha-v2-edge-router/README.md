# ChaCha v2 standalone Worker (hardened)

This package contains the uploaded ChaCha v2 demo pages plus a standalone Cloudflare Worker for authenticated inbound SMS and Telegram webhooks.

## Important behavior boundaries

- `GET /` serves the browser-only ChaCha simulator.
- `GET /21q.html` serves the separate browser-only Bayesian 21Q oracle.
- `GET /health` reports the Worker is responding.
- `POST /sms` validates `X-Twilio-Signature` before returning TwiML.
- `POST /telegram` validates `X-Telegram-Bot-Api-Secret-Token` before using the bot token to send a reply.
- The webhook Worker provides routing information only. It does **not** verify a physical product, call the AuthiChain paid x402 verification endpoint, or initiate a payment.
- The browser simulator's receipts are explicitly simulated. They are not payment receipts, delivery receipts, or authenticity evidence.
- The Bayesian 21Q code and HTML oracle are included as a separate browser demo. They are not a persistent, server-side 21-question session in the SMS/Telegram Worker.

The static pages reference Tailwind CSS and Chart.js CDNs; the pages are hosted as Worker static assets, but those two libraries are fetched by clients from their public CDNs.

## Local deployment

Use a clean branch in the existing repository and copy this package into `workers/chacha-v2-edge-router`. Do not overwrite an existing directory without reviewing it first.

```bash
cd ~/authichain-unified
# Create the branch only after confirming the working tree is clean.
git status --short
git switch -c feat/chacha-v2-edge-router
mkdir -p workers/chacha-v2-edge-router
# Extract this package's contents into that directory, after review.
cd workers/chacha-v2-edge-router
npx wrangler whoami
```

If `wrangler whoami` does not show the intended Cloudflare account, stop and authenticate locally using Wrangler. Do not paste an API token into chat or commit it to the repository.

Set the three Worker secrets interactively; Wrangler will prompt for each value:

```bash
npx wrangler secret put TWILIO_AUTH_TOKEN
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
```

`TELEGRAM_WEBHOOK_SECRET` must contain 1–256 characters from `A-Z`, `a-z`, `0-9`, `_`, and `-`. Generate a separate random value locally, for example with `openssl rand -hex 32`; use the same value for the Worker secret and the Telegram `setWebhook` request. Do not use the Bot API token as the webhook secret.

Deploy only after the three secrets are present:

```bash
npx wrangler deploy
```

The deployment output includes the `workers.dev` URL. Check the public health and static assets:

```bash
export WORKER_URL='https://chacha-v2-edge-router.<your-subdomain>.workers.dev'
curl -fsS "$WORKER_URL/health"
curl -fsSI "$WORKER_URL/"
curl -fsSI "$WORKER_URL/21q.html"
```

## Configure Twilio

In the Twilio phone-number Messaging configuration, set **A message comes in** to:

`<WORKER_URL>/sms`

Choose **POST**. The Worker validates Twilio's `X-Twilio-Signature` using the locally configured `TWILIO_AUTH_TOKEN`. Do not disable signature validation if a request fails; verify the exact public URL configured in Twilio matches the deployed URL.

## Configure Telegram locally

Keep both values in your local shell only. Use the exact same webhook secret that you stored as `TELEGRAM_WEBHOOK_SECRET` in Wrangler:

```bash
export WORKER_URL='https://chacha-v2-edge-router.<your-subdomain>.workers.dev'
export TELEGRAM_BOT_TOKEN='set-in-your-local-shell'
export TELEGRAM_WEBHOOK_SECRET='same-random-value-used-for-wrangler-secret'
curl -fsS "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  --data-urlencode "url=${WORKER_URL}/telegram" \
  --data-urlencode "secret_token=${TELEGRAM_WEBHOOK_SECRET}" \
  --data-urlencode 'allowed_updates=["message"]'
```

Do not run `setWebhook` until the Worker deployment is healthy and the webhook secret is configured.

## Test the existing AuthiChain endpoint separately

This package intentionally does not call the paid verification endpoint. A request to the x402 POST endpoint can return a payment challenge; do not provide payment proof or authorize a charge through this bot. For basic website/MCP availability, use the public `/mcp` URL as a separate, non-payment check:

```bash
curl -sS -o /dev/null -w 'authichain.com/mcp HTTP %{http_code}\n' https://authichain.com/mcp
```

## Rollback

This Worker uses a dedicated `workers.dev` hostname and does not add a custom-domain route. To roll back, use Wrangler's deployment history for this Worker and roll back to the prior version; do not alter the existing AuthiChain production Workers or routes.
