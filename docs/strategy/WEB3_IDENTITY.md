# AuthiChain web3 identity — wallets, chains, tokens, rails

**Date:** 2026-09-21 · **Status:** canonical · **Brand:** AuthiChain (a brand, not a corporation) · **SAM legal entity:** ZACHARY KIETZMAN (sole proprietor).

This is the **source of truth** for AuthiChain on-chain identity. Do not invent addresses, rotate `X402_PAY_TO`, add `$QRON` to x402 `accepts[]`, or treat govchain.us staking numbers as live tokenomics.

Owner-authorized x402 payTo is the owner's Coinbase Smart Wallet `0xC0D2…177f` (distinct from `$QRON` holder EOA `0x5db5…6AA2`). **Never** bind `X402_PAY_TO` to `0xAebf…E437` — that is the `$QRON` ERC-20 contract on Polygon (no code and no key on Base; USDC sent there on Base is stuck).

Economics of the **live agent rail** stay in [`AGENT_TOKENOMICS_x402.md`](./AGENT_TOKENOMICS_x402.md). Human SKUs stay in `src/lib/plans.ts`. Stripe plan-detection IDs stay in `shared/pricing.ts`. Contract bytecode details stay in `contracts/README.md`.

---

## 1. Money rails (do not mix)

| Rail                                             | Buyer                         | Asset / SKU                                             | Chain or processor                  | Recipient                                                           | Source of truth                                                |
| ------------------------------------------------ | ----------------------------- | ------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------- |
| **Stripe** (human checkout)                      | Person with a card            | Passport **$49** · DPP **$299** · QRON packs / credits  | Stripe acct `acct_1SXIyEGqTruSqV8T` | Stripe, not these wallets                                           | `src/lib/plans.ts`                                             |
| **x402** (agent pay)                             | Funded agent wallet           | Circle **USDC**, **$0.05 / call**                       | **Base 8453**                       | Coinbase Smart Wallet `0xC0D2…177f`                                 | `src/lib/x402.ts` + live health                                |
| **L402** (agent pay, Lightning) — **built, off** | Agent with a Lightning wallet | Same USD prices as x402, converted to **sats** per call | **Bitcoin Lightning**               | Lightning backend (not chosen yet); the owner sweeps it to Cash App | [`LIGHTNING_L402.md`](./LIGHTNING_L402.md) + `src/lib/l402.ts` |
| **$QRON** (ERC-20)                               | n/a — **not a payment rail**  | 1,000,000,000 supply, 18 decimals                       | **Polygon 137**                     | Contract `0xAebf…E437`; held almost entirely by `0x5db5…6AA2`       | This file + `contracts/README.md`                              |

A passport or DPP purchase does **not** credit x402 calls. An x402 payment does **not** publish a genetics passport. `$QRON` does **not** settle agent pay. Live operator decision (2026-08-07, still in force): **USDC only** on the paid agent path. Owner decision (2026-11-26): add Lightning (L402) **beside** x402 on the notary, the signal tiers and Dex. It is built and off: until the owner picks a Lightning backend, the live paid agent path is still USDC only. A Lightning payment never credits an x402 call, and an x402 payment never redeems an L402 token.

---

## 2. Canonical wallet map (do not invent addresses)

Checksum as written. Same 20 bytes on every EVM chain; **role is chain-specific**.

| Address                                      | Canonical name                         | Kind                             | Role                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------- | -------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` | **Coinbase Smart Wallet**              | ERC-4337 smart account           | `$QRON` owner / tax. `GOVCHAIN_SIGNER`. Approved x402 payTo — receives **Base USDC** (`X402_PAY_TO`) once bound via `bind-x402-secrets.yml` and confirmed on `GET /api/x402/health`. Human Coinbase Wallet (org.toshi / WebAuthn) only. **Cannot** sign with `ethers.Wallet`. <!-- pragma: allowlist secret --> |
| `0x5db511706FB6317cd23A7655F67450c5AC6e6AA2` | **`$QRON` holder / legacy anchor EOA** | EOA (EIP-7702-delegated on Base) | Holds nearly all Polygon `$QRON` and serves as legacy anchor EOA. Former x402 payTo; live x402 payTo rotated to Coinbase Smart Wallet. <!-- pragma: allowlist secret -->                                                                                                                                        |
| `0xbad4e580ce467a4b22237ed4ad9746e718ed2b0d` | **NFT deployer EOA**                   | EOA                              | AuthiChainNFT deploy + mint signer. `WALLET_PRIVATE_KEY` / `POLYGON_PRIVATE_KEY`. **Distinct from `0x5db5…`.**                                                                                                                                                                                                  |
| `0x8df0057ffb210444b927511b2d416ad7854fb81e` | **$QRON factory caller**               | EOA                              | Historical Smithii factory caller. Not an ops wallet.                                                                                                                                                                                                                                                           |
| `0xAebfA6b08fb25b59748c93273aB8880e20FfE437` | **$QRON ERC-20**                       | Contract                         | Token contract on Polygon. **Not a wallet. Never a payTo** — `eth_getCode` is empty on Base and nobody holds a key for it there.                                                                                                                                                                                | // pragma: allowlist secret |
| `0x4da4D2675e52374639C9c954f4f653887A9972BE` | **AuthiChainNFT**                      | Contract                         | ERC-721 on **Polygon 137 only**. `getCode` is empty on Base 8453.                                                                                                                                                                                                                                               |
| `0x34370EDA96e0C7e47f46F18e2D3a7298C241E16F` | **AuthiChainProduct (Base)**           | Contract                         | ERC-721 (`ACPT`) deployed on **Base 8453** (`2026-09-19`, block `51529194`, creator `0x5db5…6AA2`, 5 DoD seals minted to `0x5db5…6AA2`). Distinct from Polygon `AuthiChainNFT` (`0x4da4…72BE`) and from the pending `0xbad4…2b0d` GovChain deploy runbook.                                                        |
| `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | **Circle USDC (Base)**                 | Contract                         | x402 `asset`. **Do not rebind.**                                                                                                                                                                                                                                                                                |
| `0x52981cd11973f954d9ea084a784650f65d052235` | **NFT-cluster address**                | Coinbase Smart Wallet (Base; counterfactual on Polygon) | Known AuthiChainNFT recipient cluster (`scripts/ledger/reconstruct-authichain-nft-ledger.ts`). Second `CoinbaseSmartWallet` deployed on Base block `41011705` (holds `0.30 USDC` on Base and `100 $QRON` on Polygon as of 2026-12-30). Not an ops wallet; do not grant it new roles by default.                     |

Named exports that match this table live in `scripts/lib/evm-chains.ts`. `src/lib/x402.ts` re-exports the same bytes as `X402_PUBLISHED_PAY_TO` (`TOKENOMICS_PAY_TO`) and `BASE_USDC_ASSET` (`BASE_USDC`). Public HTML copies them via `workers/authichain-com/src/x402-docs-page.ts` (`X402_PUBLIC`). Values must stay identical. Runtime x402 still reads `X402_PAY_TO` from the Worker binding — do not hardcode a new default that changes 503-vs-402 behavior. Stripe dollar amounts on catalogs come from `src/lib/plans.ts` (`planUsd`).

---

## 3. Separate wallets by rail

Live x402 payTo and Polygon `$QRON` holdings use separate wallets:

- **Base 8453:** Coinbase Smart Wallet `0xC0D2…177f` receives Circle USDC (`X402_PAY_TO`).
- **Polygon 137:** `$QRON` holder EOA `0x5db5…6AA2` holds nearly all `$QRON` (token move below).

Never set `payTo` to the `$QRON` contract `0xAebf…E437`. Do not assume Polygon `$QRON` balance funds Base USDC payments.

---

## 4. Smart Wallet vs EOA vs infrastructure

| Thing                              | Address                                      | What it is                                                                                      | What it is not                                   |
| ---------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Coinbase Smart Wallet              | `0xC0D2…177f`                                | ERC-4337 account; human Coinbase actions; `$QRON` owner/tax; live x402 `payTo`                  | An EOA. `ethers.Wallet` cannot operate it.       |
| `$QRON` holder / legacy anchor EOA | `0x5db5…6AA2`                                | Owner's keyed wallet; holds nearly all Polygon `$QRON`; legacy anchor EOA (former x402 `payTo`) | Not `WALLET_PRIVATE_KEY`. Not live x402 `payTo`. |
| `$QRON` ERC-20                     | `0xAebf…E437`                                | Token contract on Polygon                                                                       | A wallet or x402 `payTo`.                        |
| NFT deployer EOA                   | `0xbad4…2b0d`                                | Deploy + mint signer                                                                            | x402 `payTo`. Not the Smart Wallet.              |
| Pimlico bundler                    | `0x4337015333e7c8a3c5af4ACD2c4aA4bEfb0D663C` | ERC-4337 bundler (infrastructure)                                                               | An AuthiChain owner wallet.                      |
| EntryPoint 0.6.0                   | `0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789` | Canonical ERC-4337 EntryPoint                                                                   | An AuthiChain owner wallet.                      |

Never label the bundler or EntryPoint as “ops”, “owner”, or “treasury”.

---

## 5. Owner-reviewed mixed-wallets transaction

Owner review (2026-09-21) of [Polygonscan `0x3f841e1b…201a`](https://polygonscan.com/tx/0x3f841e1bd16ffad4431a91540c6d93c81f02dba26a04fc4d86b0816a8cbf201a) (5 Feb 2026):

1. **Outer tx** is ERC-4337: Pimlico bundler `0x4337…663C` → EntryPoint 0.6.0 `0x5FF1…2789`.
2. **Actual token move:** Coinbase Smart Wallet `0xC0D2…177f` transferred **999,999,992.35 `$QRON`** to the `$QRON` holder EOA `0x5db5…6AA2` (formerly the live x402 payTo).
3. Calldata shows **org.toshi / WebAuthn** (Coinbase Wallet). That is why `ethers.Wallet` cannot sign as `0xC0D2…`.
4. Total `$QRON` supply is **1,000,000,000** (18 decimals) at `0xAebf…E437`. After this transfer, `0x5db5…` holds nearly all of it.

Use this tx when someone asks “which wallet is ops?” — it shows Smart Wallet, the `$QRON` holder EOA (formerly x402 payTo), bundler, and EntryPoint in one place.

---

## 6. `$QRON` is not live tokenomics

- Contract exists on Polygon. Supply is **1B**, not 100M.
- **Not** the x402 payment rail. Do not add it to `accepts[]`.
- **govchain.us staking theater** (`src/app/governance/page.tsx`, `src/app/api/governance/route.ts` — “100,000,000 circulating”, “42,000,000 circulating”, “18,500,000 staked”) is **not live**. Do not quote those figures as tokenomics. Do not thaw `gov-mint` to make them real.
- QRON **Living QR packs / credits** on Stripe are a product brand (`qron.space`), not token payments.

---

## 7. Do not mix — checklist

1. Use these names: **`0xC0D2…177f` = Coinbase Smart Wallet** (live `X402_PAY_TO`, `$QRON` owner/tax); **`0x5db5…6AA2` = `$QRON` holder / legacy anchor EOA** (former x402 `payTo`); **`0xAebf…E437` = `$QRON` ERC-20 contract** (never a wallet or payTo); **`0xbad4…` = NFT deployer**.
2. Live Base USDC (`X402_PAY_TO`) lands on `0xC0D2…177f`. Never put `0xAebf…E437` on catalog/health.
3. Coinbase Smart Wallet ≠ any EOA. Do not put its key in `WALLET_PRIVATE_KEY` (there isn’t one for `ethers.Wallet`).
4. `$QRON` ≠ x402. Live agent pay is **Base USDC $0.05 only** until the Lightning backend is live. L402 (Lightning) is a separate rail with its own replay keys (`l402:ph:`), never mixed with x402 settlement or its spend ledger.
5. Stripe (Passport $49 / DPP $299 / QRON packs) is a **third** money path and does not use these wallets.
6. Pimlico bundler / EntryPoint are **infrastructure**, not owner wallets.
7. govchain.us staking UI is **theater**, not circulating supply.

**Forbidden:** invent Stripe prices; bind `X402_PAY_TO` to anything other than the Coinbase Smart Wallet `0xC0D2…177f` (in particular the `$QRON` contract `0xAebf…E437`); rebind `X402_USDC_ASSET` / `X402_FACILITATOR_URL`; enable Workers Paid; thaw live `gov-mint`; deploy new contracts from this document.

---

## 8. Related documents

| Doc                                           | Role after this file                                                                                                                                                                                                                               |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **This file**                                 | Canonical wallets / chains / tokens / rails.                                                                                                                                                                                                       |
| `docs/strategy/AGENT_TOKENOMICS_x402.md`      | Live x402 economics + paid-vs-free audit. Defers identity here.                                                                                                                                                                                    |
| `docs/operations/base-chain-integration.md`   | Base AuthiChainNFT deploy runbook. Signer = **NFT deployer EOA**.                                                                                                                                                                                  |
| `docs/operations/WALLET_INVENTORY_2026-12-30.md` | Point-in-time connected & unconnected wallet inventory across Base, Polygon, Ethereum, Optimism, and Bitcoin, plus live x402 cutover verification.                                                                                              |
| `docs/operations/SMART_WALLET_ONCHAIN_AUDIT_2026-12-30.md` | On-chain bytecode, Base block `50760345` deployment trace, spam/airdrop classification, and `POL`/`REVO` reconciliation for `0xC0D2…177f`.                                                                                                |
| `docs/operations/PUBLIC_LOOP_FREEZE.md`       | Freeze / item 5. Same deployer name.                                                                                                                                                                                                               |
| `contracts/README.md` / `packages/contracts/` | Bytecode, deploy txs, roles. Pointers here for wallet names.                                                                                                                                                                                       |
| `src/lib/plans.ts`                            | Anything that **charges a human**.                                                                                                                                                                                                                 |
| `src/lib/x402.ts`                             | Anything that **charges an agent**.                                                                                                                                                                                                                |
| `src/lib/authentic-economy.ts`                | Speculative `$QRON` fee_flow / staking-discount math. **Not** settlement. Consumes `TOKENOMICS_PAY_TO` / `QRON_HOLDER_EOA` / `QRON_ERC20` from `scripts/lib/evm-chains.ts` and `X402_PUBLISHED_PAY_TO` / `BASE_USDC_ASSET` from `src/lib/x402.ts`. |

Code comments that still say “ops EOA” should be read as whichever row in §2 the address matches — then renamed when that file is touched.
