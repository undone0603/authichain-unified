# AuthiChain Connected & Unconnected Wallet Inventory — 2026-12-30

**Observed:** `2026-12-30T14:52–16:00 UTC` · **Status:** read-only on-chain & repo inventory (no signing, transfers, secret inspection, or browser-keystore access) · **Canonical wallet map:** [`docs/strategy/WEB3_IDENTITY.md`](../strategy/WEB3_IDENTITY.md)

This document catalogs every owner/project wallet referenced in `authichain-unified` or linked on-chain across **Base (8453)**, **Polygon (137)**, **Ethereum (1)**, **Optimism (10)**, and **Bitcoin**, alongside their live balances, Coinbase Verifications EAS status, and connection state. It explicitly separates personal/project wallets from third-party exchange hot wallets and protocol infrastructure.

---

## 1. Connected Wallets (Active in Production Bindings / On-Chain Roles)

| Address | Canonical Name / Kind | Connected Where | Live Balances & Verification (2026-12-30) |
| --- | --- | --- | --- |
| `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` | **Primary Coinbase Smart Wallet** — ERC-4337 `CoinbaseSmartWallet` (`0x00000110dCdEdC9581cb5eCB8467282f2926534d`) on Base, Polygon & Optimism | **Live `X402_PAY_TO` (Base USDC)** per `origin/main` PR #3070 (`7f96a7ba6`, `2026-12-29`) across `authichain-com`, `authichain-edge-router`, `strainchain-io`, `govchain-us`, and `authichain-signal` (`signal.authichain.com`); on-chain `$QRON` contract `owner` & `tax_address` (`contracts/deployment-info.json`); candidate AgentZ owner trust root (`agentz/core/delegation.py`, HOLD). Full audit: [`SMART_WALLET_ONCHAIN_AUDIT_2026-12-30.md`](./SMART_WALLET_ONCHAIN_AUDIT_2026-12-30.md) | **Base:** `0.0000018989 ETH`, `0 USDC`, `12,323.1705 REVO` (+ spam dust) · **Polygon:** **`9.586197 POL`**, `0 $QRON` · **EAS:** None *(optional: verify at `coinbase.com/onchain-verify`)* |
| `0x5db511706FB6317cd23A7655F67450c5AC6e6AA2` (`authichain.base.eth`) | **Keyed operational / `$QRON` holder EOA** (`EIP7702Proxy` `0x7702cb554e6bFb442cb743A7dF23154544a7176C` on Base; EOA on Polygon) | Former `X402_PAY_TO` (all active x402 surfaces including `signal.authichain.com` rotated to `0xC0D2…177f` by `2026-12-30`); Base `AuthiChainProduct` NFT deployer/holder (`0x34370EDA96e0C7e47f46F18e2D3a7298C241E16F`, 5 seals); primary Polygon `$QRON` holder; Coinbase Verifications EAS | **Base:** `0.00044678 ETH`, **`0.70 USDC`** · **Polygon:** `0.003202 POL`, **`999,999,892.35 $QRON`** · **EAS (Base):** 3 active badges (`verifiedAccount`, `verifiedCountry: US`, `verifiedCoinbaseOne`) |
| `0xbad4e580ce467a4b22237ed4ad9746e718ed2b0d` | **NFT deployer EOA** (`WALLET_PRIVATE_KEY` / `POLYGON_PRIVATE_KEY`) | Exclusive `DEFAULT_ADMIN_ROLE` / `MINTER_ROLE` / `UPDATER_ROLE` / `PAUSER_ROLE` on Polygon `AuthiChainNFT` (`0x4da4D2675e52374639C9c954f4f653887A9972BE`, 16 NFTs); configured in GitHub Actions for GovChain Base deploy/mint (`docs/operations/base-chain-integration.md`) | **Base:** **`0.002000 ETH`** · **Polygon:** **`39.310246 POL`** · **Ethereum:** `0.0003136 ETH` · **EAS:** None |
| `0x92dd23e0ef520d30ed1fd10b93586e6188934ae7` | **Signal shop house payer EOA** | Hardcoded in `HOUSE_PAYERS` (`workers/authichain-signal/signal/src/x402.mjs`) to exclude house self-pay tests from Signal outside-buyer till | **Base:** **`20.780091 USDC`** *(largest liquid USDC balance)*, `0.00000853 ETH` · **EAS:** None |

---

## 2. Unconnected / Secondary / Historical / Sub-Owner Wallets

| Address | Kind | Role & Source | Live Balances & Status (2026-12-30) |
| --- | --- | --- | --- |
| `0x52981cd11973f954d9ea084a784650f65d052235` | **Second Coinbase Smart Wallet** (deployed on Base at block `41011705` via `CoinbaseSmartWalletFactory` `0xBA5ED110eFDBa3D005bfC882d75358ACBbB85842`; counterfactual on Polygon) | `NFT_CLUSTER_KNOWN` (`docs/strategy/WEB3_IDENTITY.md`, `scripts/lib/evm-chains.ts`). Received Polygon `AuthiChainNFT` mints, `100 $QRON`, and `0.30 USDC` from `0xC0D2…177f` on Base (`2026-09-20`). Not wired into ops. | **Base:** **`0.30 USDC`**, `0 ETH` · **Polygon:** **`100 $QRON`**, `0 POL` · **EAS:** None |
| `0xC9514F6A3fe5394C9f3ce3D0AfeA532DCa712f65` | EOA | Local x402 test buyer wallet created `2026-11-22` (key outside repo) to purchase PayAI credits and settle $0.01 self-test (`docs/agentz/integration-progress.md`). Not wired into production. | **Base:** **`0.74 USDC`**, `0 ETH` · **EAS:** None |
| `0x8df0057ffb210444b927511b2d416ad7854fb81e` | EOA | Historical `$QRON` Smithii factory caller (`2026-01-20`, `contracts/deployment-info.json`). Not an ops wallet. | **Polygon:** `0.080847 POL` · **Base:** `0` · **EAS:** None |
| `0x77dc5a38ecf65e3366061a9458dc19fed61d4a19` | EOA (sub-owner key) | **Owner Slot 2** of primary Coinbase Smart Wallet `0xC0D2…177f` (Slot 0 is WebAuthn passkey `0x20c0e613…aef1bc1`; Slot 1 is Coinbase `SpendPermissionManager`). | `0` across Base / Polygon / Ethereum |
| `0x0aeb7db92da91bc745d68f4083ded194b36ade8f` & `0x5a19ab724bf9c0d7a1945a7b30e538c3b039130a` | EOAs (sub-owner keys) | **Owner Slots 0 & 1** of second Coinbase Smart Wallet `0x5298…2235` (`AddOwner` logs `419` & `420` at Base block `41011705`). | Unconnected directly; control `0x5298…2235` |
| `bc1p4h65dehptlyr5wufw8d9zgga47jfak85hx5zymms4q4atllm2xcsm9vz4m` | Bitcoin Taproot (`P2TR`) | Owner-confirmed Taproot address for deferred Bitcoin Ordinals phase (`docs/superpowers/specs/2026-08-01-certify-blockchain-verified-qr-design.md`). | **Bitcoin (mempool.space):** `0 BTC`, `0` txs (unfunded, unconnected) |
| Lightning (`L402`) / Cash App sweep | Bitcoin Lightning | Built in `worker-app`, off/unconnected until a Lightning backend and `L402_ROOT_KEY` are configured (`docs/strategy/LIGHTNING_L402.md`). | Inactive |

---

## 3. Excluded Addresses (Third-Party Exchange Hot Wallets, Infrastructure & Contracts)

Recorded here so automated or manual audits do not confuse exchange/protocol infrastructure with owner wallets:

- **Exchange / Custodial Hot Wallets:**
  - `0xbf2f1213f47e76f1c1d9b7a536f2cb8b347d59b4` (`HotWallet`, ~429.7 ETH / $3.64M USDC, 784k+ Base txs) & relayer `0x3dd42e54a48c109643bbb8b230392a2c0abaa6aa` — Coinbase Exchange hot wallet (`2026-11-22` 1 USDC withdrawal to `authichain.base.eth`).
  - `0x739120AdE7ED878FcA5bbDB806263a8258FE2360` (~1,097 ETH / $2.55M USDC, 800k+ Base txs) — Exchange hot wallet (`2026-04-09` 10 USDC transfer to `0xC0D2…177f`).
  - `0x0780cf08b9a5504a828e666ff38f90e49653560f` (`TREASURY_FUNDER` in `workers/first-dollar-desk/src/index.js`, ~47.3 ETH / $526.9k USDC, 178k+ Base txs) — Exchange/funder hot wallet excluded from outside buyers.
- **Protocol / Relayer / External Infrastructure:**
  - `0xE209E0047731Aa494289E1Af9a0d03DA19c5EF08` — Relay Protocol Solver (`Relay: Solver`, deployed `0xC0D2…177f` on Base block `50760345`).
  - `0xf85210b21cc50302f477ba56686d2019dc9b67ad` — Coinbase `SpendPermissionManager` contract (Owner Slot 1 of `0xC0D2…177f`).
  - `0x4337015333e7c8a3c5af4ACD2c4aA4bEfb0D663C` (Pimlico ERC-4337 bundler), `0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789` (EntryPoint 0.6.0), `0xc6699d2aada6c36dfea5c248dd70f9cb0235cb63` (PayAI facilitator signer), `0xd34ea7278e6bd48defe656bbe263aef11101469c` (external high-volume Signal payer, 446k+ Base txs), `0xff88c61203b2dd0720bddfacab4c571c9f17274e` (`INDEX_FAUCET` exclusion entry, 0 balance/txs).
- **AuthiChain Contracts (not wallets):** `$QRON` (`0xAebfA6b08fb25b59748c93273aB8880e20FfE437`, Polygon), `AuthiChainNFT` (`0x4da4D2675e52374639C9c954f4f653887A9972BE`, Polygon), `AuthiChainProduct` (`0x34370EDA96e0C7e47f46F18e2D3a7298C241E16F`, Base), debunked Airtable mock (`0xc3143254997d48fdc9983d618fb2e10067673eb5`).

---

## 4. Liquid Self-Custodial Totals & Scope Limits

- **Observed liquid totals across self-custodial wallets above:**
  - **Base USDC:** `22.520091 USDC` (`20.780091` in `0x92dd…4ae7`, `0.74` in `0xC951…2f65`, `0.70` in `0x5db5…6AA2`, `0.30` in `0x5298…2235`)
  - **Base ETH:** `0.002457 ETH` (`0.002000` in `0xbad4…2b0d`, `0.000447` in `0x5db5…6AA2`, `0.0000085` in `0x92dd…4ae7`, `0.0000019` in `0xC0D2…177f`)
  - **Polygon POL:** `48.9805 POL` (`39.3102` in `0xbad4…2b0d`, `9.5862` in `0xC0D2…177f`, `0.0808` in `0x8df0…b81e`, `0.0032` in `0x5db5…6AA2`)
  - **Polygon `$QRON`:** `999,999,992.35 $QRON` (`999,999,892.35` in `0x5db5…6AA2` + `100` in `0x5298…2235`)
  - **Ethereum ETH:** `0.0003136 ETH` (`0xbad4…2b0d`)
  - **Bitcoin:** `0 BTC`
- **Scope limitation:** This inventory covers wallets recorded in `authichain-unified` and linked via public on-chain data without accessing private keys, `.env` secrets, or browser/hardware keystores. Any standalone wallet that has never been referenced in the repository or transacted with these addresses is outside this scope.

---

## 5. Live Production `X402_PAY_TO` Cutover Status (PR #3070 — Verified `2026-12-30T16:00 UTC`)

On `2026-12-29`, **PR #3070** (`7f96a7ba6` on `origin/main`, HEAD `ad30bdbfd08cbf828c1934aacdb487f9c0097636`) rotated canonical Base `X402_PAY_TO` / `APPROVED_PAY_TO` to **`0xC0D26735fd9e868eacc60400ef3171Fa4161177f`** (owner-confirmed Option B on `2026-12-30`). Following `authichain-signal` Worker deployment `c6fa364b-3f88-4b81-a9bc-a796e121ce9e` (`2026-12-30T15:52 UTC`) and local PC rollback sync (`undone0603/agentz-dex-terminal` PR #35, `bf444e1`), every active x402 surface is aligned:

| Live Endpoint | HTTP | Live `payTo` | `origin/main` PR #3070 Target | Status |
| --- | --- | --- | --- | --- |
| `https://authichain.com/api/x402/health` (`authichain-com`) | `200` (`ready`, `trustless`) | `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` | `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` | **ALIGNED** |
| `https://authichain.govchain.us/api/x402/health` (`authichain-edge-router`) | `200` (`ready`, `trustless`) | `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` | `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` | **ALIGNED** |
| `https://strainchain.io/api/x402/health` (`strainchain-io`) | `200` (`ready`, `trustless`) | `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` | `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` | **ALIGNED** |
| `https://govchain.us/api/x402/health` (`govchain-us`) | `200` (`ready`, `trustless`) | `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` | `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` | **ALIGNED** |
| `https://signal.authichain.com/api/x402/health`, `/.well-known/x402`, `/offer`, `/llms.txt`, `/api/x402/discovery`, `/api/x402/signal` (`authichain-signal`) | `200` / `402` | `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` | `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` | **ALIGNED** *(deployed `2026-12-30T15:52 UTC`, version `c6fa364b`; local PC rollback origin synced at `bf444e1`)* |
| `https://qron.space/api/x402/health` (`qron-space`) | `404` | *(not mounted)* | `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` | **404** |

### Remaining manual owner items

1. **Optional Coinbase Verifications EAS:** Attest `0xC0D2…177f` via `https://www.coinbase.com/onchain-verify` (WebAuthn passkey) if you want the active `payTo` wallet to carry the same Coinbase Verifications badges currently on `0x5db5…6AA2`.
2. **Optional manual USDC consolidation:** `20.78 USDC` in `0x92dd…4ae7`, `0.74 USDC` in `0xC951…2f65`, `0.70 USDC` in `0x5db5…6AA2`, and `0.30 USDC` in `0x5298…2235` remain untouched until you decide whether to consolidate manually.
3. **Rebase older branches:** Local feature branches predating `7f96a7ba6` (such as `feat/agentz-authichain-interop`) still reference `0x5db5…6AA2` in older copies of `WEB3_IDENTITY.md` and `bind-x402-secrets.yml`.
