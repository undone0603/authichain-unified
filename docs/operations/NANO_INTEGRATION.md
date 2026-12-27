# AuthiChain Nano payment integration

Status: **checkout intake and independent settlement reconciliation implemented on a feature branch; production disabled**.

## Design boundary

AuthiChain uses Nano as a separate payment rail, not as an extension of Base USDC x402. The implementation creates a Nano.to hosted USD checkout for a fixed server-owned offer, persists the invoice in AuthiChain D1, and exposes a separate server-side reconciliation endpoint.

It is receive-only:

- AuthiChain does not generate or retain a Nano seed, private key, wallet password, or signing authority.
- AuthiChain does not create, sign, broadcast, or receive Nano blocks.
- The Nano.to API key is server-side checkout/status API access only; it is not a wallet key.
- Client input cannot set price, currency, destination, checkout URL, or provider metadata.
- A checkout URL, redirect, email, or provider status alone is not settlement proof.
- A successful reconciliation writes a unique settlement evidence row only. It does not grant an entitlement, accept a scope, dispatch paid work, or enable fulfilment.

## Routes

### `GET /api/nano/health`

Reports whether the checkout creation bindings exist. It never returns the API key or receiving address. Settlement verification is not a live production capability until the provider account is configured and checkout response fields are validated.

### `POST /api/nano/checkout`

Body:

```json
{
  "requestId": "f7e7c1b6-2b14-4e3b-93b0-7bd13c9c2ad0",
  "offerId": "mcp-a2a-pilot"
}
```

Supported server-owned offers:

| offerId | USD amount |
|---|---:|
| `mcp-a2a-pilot` | $250.00 |
| `itad-one-case-pilot` | $250.00 |

The endpoint requires a UUID idempotency key, same-site Origin when present, an IP address for rate limiting, and a maximum of three checkout attempts per hashed client IP per hour. Reconciliation is limited to ten requests per hashed client IP per hour. Both limits reuse the existing X402_FREE_IP_SALT secret. It writes the order before calling Nano.to. An ambiguous provider timeout or malformed provider response moves the order to `reconcile_required`; the same request key is never blindly retried, because the provider may already have created an invoice.

The checkout opts into Nano.to's `payment_monitor` contract and returns the provider-created `browser` URL, checkout ID and `check` URL. The private check URL is persisted server-side and not returned to the browser.

### `POST /api/nano/reconcile`

Body:

```json
{
  "requestId": "f7e7c1b6-2b14-4e3b-93b0-7bd13c9c2ad0"
}
```

The endpoint:

1. Loads the original order, checkout ID, provider check URL, fixed USD amount and receiving address from D1.
2. Fetches the provider's returned check URL over HTTPS. It requires the checkout ID, a non-pending payment state, block hash and raw Nano amount. The official `@nano/wallet` monitor documents the check result as a block hash plus `amount_raw`; optional echoed address, USD quote and metadata fields are checked when present. The original server-side order and checkout-creation response remain the authority for the expected fiat amount and merchant address. Unknown or missing block-proof fields fail closed.
3. Fetches the candidate block hash independently through Nano `block_info`.
4. Requires a confirmed Nano state send, the expected merchant destination, matching sender account fields and exact raw amount.
5. Inserts a durable proof row with unique constraints on request ID, checkout ID and block hash. Replays return the existing proof and do not insert a second row.

The status parser follows the public `@nano/wallet` SDK behavior: a returned block is considered confirmed unless the response state is `detected` or expired. It supports the documented SDK response shape with a top-level `block` hash and `amount_raw`. The complete provider check-response contract is not documented in the public Checkout guide, so a real AuthiChain test checkout is still required before production acceptance.

A successful record means that the provider's checkout state and the Nano mainnet confirmed send block match the original invoice. It does not mean the Nano receiving account has processed a separate receive block or that the payment is spendable. No receive operation or wallet signature is performed.

## Server bindings required to activate checkout

- `NANO_RPC_API_KEY`: Nano.to API key, stored as a Worker secret.
- `NANO_RECEIVE_ADDRESS`: AuthiChain merchant Nano address.
- `DB`: existing AuthiChain D1 database.
- `X402_FREE_IP_SALT`: existing Worker secret reused for hashed checkout rate limits.

The current production Worker already has `DB` and `X402_FREE_IP_SALT`. The Nano API key and merchant Nano address are not currently configured. The existing Base/USDC EVM pay-to address is not a Nano address and must not be substituted.

Apply migrations `0003_nano_checkout_orders.sql` and `0004_nano_settlements.sql` to the intended D1 environment before enabling the route. This PR does not apply migrations, create a Nano account, request an API key, set secrets, or deploy.

## Settlement and fulfilment gates

Nano.to documents using the returned `check` URL or a signed webhook, and independently matching checkout ID, amount, destination, metadata, block hash and confirmation. Nano's RPC `block_info` provides the block confirmation state and details used for independent verification.

This branch implements the check-URL path plus independent `block_info`. It does not wire a webhook because the exact webhook signature header is not fully specified in the published checkout guide; do not guess a header or accept an unsigned callback.

Paid fulfilment remains disabled. Even after a settlement proof exists, a separate fulfilment gate must still require the user's written scope acceptance, agreed acceptance criteria and confirmed payment. No checkout route may start work automatically.

## Production test sequence

1. Confirm the actual AuthiChain merchant Nano address from the owner's existing wallet. Never derive it from the Base EVM wallet.
2. Configure `NANO_RECEIVE_ADDRESS` as a Worker variable and `NANO_RPC_API_KEY` as a Worker secret without pasting either secret into source control or chat.
3. Apply the two D1 migrations, then deploy the reviewed Worker change.
4. Create one explicitly authorized low-value test checkout on that merchant address. Use the provider's USD/Nano quote exactly; no AuthiChain wallet funds are spent.
5. Pay it with a separate test Nano wallet/faucet balance, not the merchant wallet.
6. Check the provider status and independently verify the exact block hash using `block_info`. Confirm D1 stores one settlement row; replay the reconciliation and confirm no second row appears.
7. Verify the payment is not fulfilled automatically. Only a separately accepted commercial scope may proceed after settlement.

## Current production blocker

Cloudflare production currently has no `NANO_RECEIVE_ADDRESS` and no `NANO_RPC_API_KEY` on the `authichain-com` Worker. No existing Nano address was found in the repository or relevant Worker bindings. Therefore a real checkout cannot yet be created or settled. Do not substitute an invented address, Base address, or test fixture. Production deployment, secret configuration, migration application and paid fulfilment remain blocked.

## Rollback

Remove the Nano route imports/calls and `authichain.com/api/nano*` Worker route, then apply a reviewed D1 rollback if the new ledgers are no longer needed. No wallet or chain rollback is required because this integration sends no Nano blocks.
