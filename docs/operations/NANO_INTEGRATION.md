# AuthiChain Nano payment integration

Status: **checkout intake implemented on a feature branch; production disabled**.

## Design boundary

AuthiChain uses Nano as a separate payment rail, not as an extension of Base USDC x402. This first slice creates a Nano.to hosted checkout for a fixed, server-owned USD offer and persists the provider's checkout identifiers in AuthiChain D1.

It is receive-only:

- AuthiChain does not generate or retain a Nano seed, private key, wallet password, or signing authority.
- AuthiChain does not create, sign, broadcast, or receive Nano blocks.
- The Nano.to API key is server-side checkout API access only; it is not a wallet key.
- Client input cannot set price, currency, destination, checkout URL, or provider metadata.
- The checkout URL is not proof of payment.
- A successful checkout-creation response leaves the order in `pending_confirmation`. This implementation has no paid state, entitlement grant, service dispatch, or work-start action.

## Routes

### `GET /api/nano/health`

Reports whether required server bindings exist. It never returns the Nano API key or merchant account.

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

The endpoint requires a UUID idempotency key, same-site Origin when present, an IP address for rate limiting, and a maximum of three checkout attempts per hashed client IP per hour. It writes the order before calling Nano.to. An ambiguous provider timeout or malformed provider response moves the order to `reconcile_required`; the same request key is never blindly retried, because the provider may already have created an invoice.

The response returns the hosted `paymentUrl`, checkout ID, offer and USD amount. It does not return the private provider `check` URL.

## Server bindings required to activate

- `NANO_RPC_API_KEY`: Nano.to API key, stored as a Worker secret.
- `NANO_RECEIVE_ADDRESS`: AuthiChain's merchant Nano address.
- `IP_HASH_SALT`: existing server-side salt used for irreversible IP hashing/rate limiting.
- `DB`: existing AuthiChain D1 database.

Apply migration `0003_nano_checkout_orders.sql` to the intended D1 environment before activating the route. This PR does not apply migrations, create a Nano.to account, request an API key, set secrets, or deploy.

## Settlement is deliberately not automated yet

Nano.to's current checkout documentation says to verify with the returned `check` URL or a signed webhook, and to validate checkout ID, amount, destination, metadata, block hash and confirmation before fulfilment. Nano's own integration guide recommends confirmation notifications plus a `block_info` fallback, with idempotency by block hash.

The current published Nano.to docs do not fully specify the webhook header/signature encoding and event schema in the checkout guide. Before marking an order paid, implement and test the actual account's signed webhook or check response, then independently query Nano RPC:

1. Match the checkout ID and AuthiChain request metadata.
2. Match the receiving address and exact amount.
3. Confirm the payment block is a `send` and `confirmed = true`.
4. Confirm the send is receivable by the configured merchant account.
5. Record the event ID and block hash under unique constraints so retries cannot double-credit.
6. Only then permit a separate entitlement/contract acceptance action.

Until that confirmation lane exists and is independently tested, every invoice remains `pending_confirmation` and every paid service remains on HOLD. A redirect, a wallet screenshot, an email notice, an unconfirmed block, or a checkout-created response is insufficient.

## Rollback

Remove the Nano route call/import and `authichain.com/api/nano*` Worker route, then apply a reviewed D1 rollback if the new ledger is no longer needed. No wallet or chain rollback is required because this slice sends no Nano blocks.
