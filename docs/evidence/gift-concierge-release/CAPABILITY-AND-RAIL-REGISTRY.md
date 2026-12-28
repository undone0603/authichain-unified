# Gift Concierge Capability Inventory & Rail Activation Registry

> **Snapshot:** 2026-12-28 UTC | **Baseline:** `b653b0e2b` (includes merged PRs `#3037` & `#3038`)
> **Honesty Rule:** Code integration ≠ live production activation.

## Rail Activation Registry

| Provider | Capability | Env | Status | Limit | Owner | Failure / Rollback |
|---|---|---|---|---|---|---|
| `authichain_verifier` | Intent policy evaluation & zero-import receipt verification | prod | **`LIVE_VERIFIED`** | `$0` | AuthiChain | Stateless fail-closed (`400`/`405`/`413`) |
| `x402_base_usdc` | Optional agent micropayment settlement (`eip155:8453`) | prod | **`PRODUCTION_CONFIGURED`** | `$0.05` | AuthiChain | `503 stale_tape` fail-closed; `$0.00` settled external revenue |
| `stripe_checkout` | Optional fiat payment links (AuthiChain SKUs only) | prod | **`PRODUCTION_CONFIGURED`** | `$1,000` | AuthiChain | Not bound to live Gift Concierge merchant checkout |
| `sandbox_merchant_adapter` | Simulated `$0` gift checkout | sandbox | **`SANDBOX_VERIFIED`** | `$0` | Gift Concierge | Deterministic mock; `real_money_moved: false` |
| `order_tracking_and_refunds` | Order state machine & refund accounting | sandbox | **`SANDBOX_VERIFIED`** | `$0` | Gift Concierge | No external carrier API bound |
| `live_merchant_checkout` | Real-money gift checkout | prod | **`HELD`** | `$0` | Founder | `LIVE_MERCHANT_CHECKOUT_ENABLED = False` |
| `public_contribution_campaigns` | Public voluntary contribution campaigns | prod | **`HELD`** | `$0` | Founder / Legal | `PUBLIC_CAMPAIGNS_ENABLED = False` pending legal review |

## External Workspace Accessibility (Local CLI)
- **Connected & Verified:** GitHub (`undone0603/authichain-unified`), Cloudflare Workers (`authichain-com`, `authichain-signal`), CircleCI/AppVeyor check rollups via `gh`.
- **Not Connected in Local CLI Session (`INACCESSIBLE`):** Airtable, HubSpot, ClickUp, Notion, Gmail, external merchant APIs, carrier tracking APIs.
