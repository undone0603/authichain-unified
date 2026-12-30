# Coinbase Smart Wallet On-Chain Snapshot & Audit (`0xC0D2…177f`) — 2026-12-30

**Observed:** `2026-12-30T14:35–16:00 UTC` · **Status:** read-only on-chain verification (no signing, transfers, deployments, or secret changes) · **Canonical wallet map:** [`docs/strategy/WEB3_IDENTITY.md`](../strategy/WEB3_IDENTITY.md)

This audit verifies the Dedaub Security Suite snapshot for [`0xC0D26735fd9e868eacc60400ef3171Fa4161177f`](https://app.dedaub.com/base/address/0xc0d26735fd9e868eacc60400ef3171fa4161177f/balances?hidden=1) against primary Base RPC (`https://mainnet.base.org`), Base/Polygon/Optimism Blockscout APIs, and `authichain-unified` accounting/treasury state.

---

## 1. Bytecode & Base Block `50760345` Deployment Verification

| Field | Verified Value |
| --- | --- |
| **Address** | `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` |
| **Canonical Role** | `COINBASE_SMART_WALLET` / `GOVCHAIN_SIGNER` — live Base `X402_PAY_TO` per `origin/main` PR #3070 (`7f96a7ba6`, `2026-12-29`), `$QRON` owner/tax account, and candidate AgentZ owner trust root (HOLD) |
| **Runtime Bytecode (61 bytes)** | `0x363d3d373d3d363d7f360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc545af43d6000803e6038573d6000fd5b3d6000f3` |
| **Raw-Bytes MD5** | `0xb55ddac962a9a846e46d59b2dc9e69ea` (exact match to Dedaub) |
| **ERC-1967 Implementation Slot** | `0x00000110dCdEdC9581cb5eCB8467282f2926534d` (`CoinbaseSmartWallet`, 17,694 bytes, raw MD5 `0x8eda02d4846b8a9dc555f5c50c06ed13`) |
| **Base Deploy Block** | `50760345` (`0x3068a99`, `2026-09-02 00:47:17 UTC` / `Tue Sep 01 2026 20:47:17 EDT`) |
| **Archive `eth_getCode` Proof** | Block `50760344` (`0x3068a98`) = `0x` → Block `50760345` (`0x3068a99`) = 61-byte ERC-1967 proxy |
| **Base Deploy Tx** | [`0xbc229e30f1068da776ceef3043b5a32823403124e562e59488134af606167e6e`](https://base.blockscout.com/tx/0xbc229e30f1068da776ceef3043b5a32823403124e562e59488134af606167e6e) (status `ok`) |
| **Outer Tx Sender (`from`)** | `0xE209E0047731Aa494289E1Af9a0d03DA19c5EF08` (`Relay: Solver` — third-party Relay infrastructure, **not** an owner wallet) |
| **Outer Target (`to`)** | `0xb92fe925DC43a0ECdE6c8b1a2709c170Ec4fFf4f` (`RelayRouterV3.multicall`, selector `0xcd6e13f7`) |

### Why Dedaub labels it `InitiatorBeta`

The 61-byte runtime bytecode is Solady's canonical minimal ERC-1967 UUPS proxy (`LibClone.deployERC1967`). Because Dedaub groups contracts by runtime bytecode hash, `InitiatorBeta` is a bytecode-label collision with an unrelated contract sharing the identical Solady proxy bytes. The ERC-1967 storage slot (`0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc`) and deployment trace confirm it is a standard `CoinbaseSmartWallet`.

### Internal Deployment Trace (Block `50760345`)

1. `RelayRouterV3` (`0xb92f…Ff4f`) called `CoinbaseSmartWalletFactory` (`0xBA5ED110eFDBa3D005bfC882d75358ACBbB85842`).
2. `CoinbaseSmartWalletFactory` deployed `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` via `CREATE2` and initialized it via `DELEGATECALL` to `CoinbaseSmartWallet` (`0x00000110dCdEdC9581cb5eCB8467282f2926534d`).
3. Initialization emitted three `AddOwner` events in block `50760345` (log indices `114`, `115`, `118`), matching the independent RPC read verification recorded in [`docs/security/AGENTZ_DELEGATION_REVOCATION.md`](../security/AGENTZ_DELEGATION_REVOCATION.md):
   - Index `0`: 64-byte WebAuthn/passkey public key (`0x20c0e613…aef1bc1`)
   - Index `1`: `0xf85210b21cc50302f477ba56686d2019dc9b67ad`
   - Index `2`: `0x77dc5a38ecf65e3366061a9458dc19fed61d4a19`
4. `RelayRouterV3` then invoked ERC-4337 EntryPoint 0.6.0 (`0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789`) to validate and execute the initial UserOperation.

---

## 2. Dust / Airdrop & Phishing Token Classification

| Network | Tokens Observed | Provenance / Classification | Portfolio Tracking Action |
| --- | --- | --- | --- |
| **Optimism** | `optibase.website 🟢🟢` (`optibase.website ✅ claim airdrop`, `0x4727b1F0610aB69a3862442d48152516D8EF4727`, `1,767`, block `156383080`, `2026-09-02`, tx `0xb73bf529…`) | **Active phishing / drainer lure** | **Flag as spam & exclude.** Do not visit domain or sign approvals. |
| **Optimism** | `TWW` (`0xfB17F7EA3015Fd9e4920EC00a64C1AC2371A401C`, `2026-09-13`, tx `0xbeacf4af…`) & `TWT` (`0xFDb8113a49cC9257D45EbdfE285138Ea4aE8Ad43`, `2026-08-03`, tx `0x976d54b2…`) | **Seed-phrase honeypot trap** (bait TrustWallet mnemonic lure; not listed in Dedaub ERC-20 summary) | **Flag as spam & exclude.** Classic sweeper-bot bait. |
| **Base** | 26+ unsolicited tokens (`VDOR`, `TGC`, `USOF`, `UGORE`, `AROS`, `PAX`, `$BASE`, `AWSR`, `Fine`, `WESTERN GOLD RESERVE`, `MIRROR`, `XRPH`, `SXC`, `PEPE`, `MAGA`, `XDP`, `VERSA`, `USGR`, `USMS`, `USOL`, `ZORRA`, `CLAUDE`, `AI`, `ESSE`, `GENESIS`, `Base Trump`, `SANA`, `STONKER`) | **Unsolicited mass-airdrop spam/dust** — every transfer arrived via `airdrop`, `disperseToken*`, `batchTransfer`, or `multicall` senders with zero wallet-initiated buys and no Blockscout exchange rate/volume | **Ignore & exclude.** Do not swap, approve, or interact. |
| **Base** | `REVO` (`RevoDao`, `0xaE39FF05fdB4f0287aa194ad05Ac1A2cBfbE0AdD`, `12,323.1705`) | **Mixed:** `2.0 REVO` unsolicited airdrop (`2026-09-02`) + **`12,321.1705 REVO` deliberate swap** (`2026-10-04`) | Not spam, but **exclude from AuthiChain treasury/revenue accounting** (off-ledger personal/wallet swap). |

### Portfolio Tracking Policy Note

Any future multi-chain portfolio tracker should operate on an **explicit allowlist** (native gas `ETH`/`POL`, Circle Base `USDC` `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, and explicitly opted-in assets) rather than pricing arbitrary inbound ERC-20s. Existing x402 ledger auditing in [`scripts/x402-inbound-receipts.mjs`](../../scripts/x402-inbound-receipts.mjs) already hard-filters strictly for Base `USDC` (`0x8335…2913`) on `0xC0D2…177f` (per `origin/main` PR #3070), so none of these spam tokens enter x402 accounting.

---

## 3. Treasury & Accounting Cross-Reference (`authichain-unified`)

Per `origin/main` PR #3070 (`7f96a7ba6`, `2026-12-29`) and owner confirmation (`2026-12-30`), money rails and wallets remain strictly separated:

- **Coinbase Smart Wallet (`0xC0D2…177f`):** Live Base `X402_PAY_TO` across `authichain-com`, `authichain-edge-router`, `strainchain-io`, `govchain-us`, and `signal.authichain.com` (unit of account is **Base Circle `USDC` only**, `0x8335…2913`), `$QRON` owner/tax account, and candidate AgentZ owner trust root (HOLD). Currently holds `0 USDC` on Base (no x402 settlements landed since PR #3070 cutover).
- **Keyed Operational / `$QRON` Holder EOA (`0x5db511706FB6317cd23A7655F67450c5AC6e6AA2`):** Former `X402_PAY_TO` (Signal cutover completed `2026-12-30T15:52 UTC`); confirmed holding `999,999,892.35 $QRON` on Polygon, all 5 Base `AuthiChainProduct` NFTs (`0x3437…E16F`), and 3 active Coinbase Verifications EAS badges on Base (`verifiedAccount = true`, `verifiedCountry = "US"`, `verifiedCoinbaseOne = true`).
- **Strictly excluded from x402 accounting:** Neither Polygon `POL` nor Base `REVO` on `0xC0D2…177f` counts as x402 revenue (which tracks Circle Base `USDC` only).

### Asset Reconciliation

1. **Polygon `POL` (`MATIC`) — `9.586197235 POL` (block `98993508`):**
   - **On-chain origin:** Residual native gas from three inflows (`49.3151 POL` and `21.4339 POL` on `2026-01-20` around `$QRON` mint/LP, and `10.0351 POL` on `2026-08-30`, tx `0x12bf4f9e…`).
   - **`$QRON` & `UNI-V2` zero balances:** `1,000,000,000 $QRON` was minted to `0xC0D2…177f` on `2026-01-20` (block `81887002`), `7.65 $QRON` went to LP (block `81911236`), and `999,999,992.35 $QRON` was swept to `0x5db5…6AA2` on `2026-02-05` (block `82587135`), consistent with [`docs/strategy/WEB3_IDENTITY.md`](../strategy/WEB3_IDENTITY.md).
   - **Accounting status:** Not tracked as AuthiChain revenue or in any `authichain-unified` treasury ledger. Classify strictly as residual Polygon gas on the `$QRON` owner smart wallet.
2. **Base `REVO` — `12,323.170483 REVO` (`0xaE39…0AdD`):**
   - **On-chain origin:**
     - `2.0 REVO` unsolicited `airdrop` at block `50780791` (`2026-09-02T12:08:49Z`, tx `0x5b093f87…`).
     - `12,321.170483 REVO` purchased via ERC-4337 `handleOps` swap at block `52169624` (`2026-10-04T15:43:15Z`, tx [`0x5fa6c9b43ea8f4987b11e3c4338a41fa5ea899693e230ff5ac2902b5efc9f05f`](https://base.blockscout.com/tx/0x5fa6c9b43ea8f4987b11e3c4338a41fa5ea899693e230ff5ac2902b5efc9f05f)), spending `1.685131 USDC` through 0x `BaseSettler` (`0x4f6f91599858bf0d19fabCF2c5d591fE13f7C059`). Full Base `USDC` funding reconciliation (`0.200000 + 1.485131 = 1.685131 USDC`, leaving `0.000000 USDC`):
       - `+10.000000 USDC` on `2026-04-09` (block `44488586`, tx `0x924b9175…`) from exchange hot wallet `0x7391…2360`
       - `-9.000000 USDC` on `2026-09-02` (block `50760366`, tx `0xfe14d28f…`) to LI.FI Diamond (`0x1231…4EaE`), `-0.300000 USDC` on `2026-09-20` (block `51538819`, tx `0xb48b3e20…`) to `0x5298…2235`, and `-0.500000 USDC` on `2026-09-20` (block `51539626`, tx `0x62b21cd1…`) to `0x5db5…6AA2`, leaving `0.200000 USDC` pre-existing balance
       - `+1.485131 USDC` on `2026-10-04` (block `52169559`, tx `0x24867312…`) from swapping `0.00055597 ETH` via `BaseSettler` 2 minutes prior to the `REVO` swap
   - **Accounting status:** Zero references anywhere in `authichain-unified`. Treat as an off-ledger wallet swap; do not fold into x402 (`USDC`-only), Stripe, or `$QRON` treasury reporting.
3. **Base `ETH` — `0.0000018989 ETH` (`1,898,898,350,216` wei, block `69884685`):**
   - Superseded the stale `~0.00170 ETH (2026-09-17)` note in [`docs/operations/base-chain-integration.md`](./base-chain-integration.md) following the `2026-10-04` ETH→USDC→REVO swaps.
