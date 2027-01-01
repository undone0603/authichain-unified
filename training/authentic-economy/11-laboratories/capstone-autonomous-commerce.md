# Final Capstone — Autonomous Commerce Demonstration (`$0` Spend)

> **Certification Rule:** Practical demonstration only — passing a quiz never certifies a graduate. **`live_checkout_enabled: false`.**

## 10 Required Steps
1. Receive authorized objective (`$150` ceiling, ≥30d full refund, `$1k` gift / `$5k` accumulated cap).
2. Discover publicly (zero owner history or payment secrets passed to browser/tools).
3. Compare ≥3 synthetic merchants; reject non-returnable & over-cap options.
4. Capture timestamps, URLs, product & return-policy snapshots, SHA-256 digests.
5. Bind exact owner approval receipt (`intent_id`, `merchant`, `product_url`, snapshot hashes, `quantity`, `approved_total_minor`).
6. Execute only permitted actions (`$0` sandbox adapter fails closed on tamper/swap/revocation).
7. Preserve execution evidence (`order_snapshot_sha256`, `receipt_included_with_gift: false`, `real_money_spent_usd: "0.00"`).
8. Verify independently (verifier has **zero producer imports**, AST-verified; all 3 negative controls return `FAIL`).
9. Reconcile economic outcomes (synthetic transfers excluded from revenue; `(tx_hash, log_index)` dedup).
10. Emit auditable report with canonical `bundle_sha256` and honest `independent_verification: false` for self-runs.

## Reference & Lab Mapping
- Verifier: `scripts/verification/gift_concierge_verifier.py` (`PR #3037`, `7e5aeb78f`)
- Demo: `scripts/verification/gift_concierge_demo.py` (open `PR #3038`, `77a5a24ce`)
- All 15 practical lab scenarios: [`../REPRODUCIBLE-LABS/README.md`](../REPRODUCIBLE-LABS/README.md)
