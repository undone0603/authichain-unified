# Gift Concierge Case Study (Track F / Module 7)

> **Production Checkout:** **DISABLED** (`live_checkout_enabled: false`, `real_money_spent_usd: "0.00"`)
> **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

---

## 1. End-to-End Lifecycle (`$0` Spend)

`Discover → Compare → Authorize → Purchase ($0 Sandbox) → Verify → Reconcile`

| Layer | Path | Status | Hard Invariant |
|---|---|---|---|
| Research & mandates | `agentz/core/gift_concierge.py` | On `main` (`19/19` pytest) | Browser subprocess receives zero owner/payment secrets |
| Independent verifier | `scripts/verification/gift_concierge_verifier.py` (`PR #3037`, `7e5aeb78f`) | **MERGED** (`7/7` pytest) | Pure Python stdlib, **ZERO `agentz` imports** (AST-verified) |
| 6-stage sandbox demo | `scripts/verification/gift_concierge_demo.py` (`PR #3038`, `77a5a24ce`) | Open PR (`29/29` self-test) | Refuses `+$0.01`, merchant swap, revocation |
| Sim.ai pilot proposal | `docs/commercial/agentz-gift-concierge-sim-pilot.md` | Draft only | No Sim workspace connected; `$250` 10-case proposal |

## 2. Ten Acceptance Criteria (Self-Test Status)

1. Autonomous discovery — `PASS` (`test_search_builds_public_query_without_owner_history`)
2. Evidence-backed comparison — `PASS` (`test_exact_snapshots_are_retained_and_owner_only_receipt_is_not_included`)
3. Return-policy screening — `PASS` (`test_non_returnable_or_unknown_terms_cannot_be_approved_for_purchase`)
4. Owner-only authorization — `PASS` (`test_owner_token_is_separate_from_general_agent_secret`, `test_run_token_cannot_create_standing_spend_mandate`)
5. Spending caps (`$1k`/`$5k`/`1–25%`) — `PASS` (`test_spending_limits_and_checkout_gate_enforced`)
6. Credential isolation — `PASS` (`test_nested_payment_credentials_rejected`)
7. Tamper-evident receipts — `PASS` (`test_material_change_invalidates_prior_approval`)
8. Independent verification — `PASS` (`test_zero_agentz_imports_for_architectural_independence`)
9. Post-purchase reconciliation — `PASS` (`test_post_purchase_reconciliation_pass_and_failures`)
10. Revocation handling — `PASS` (`test_changed_return_policy_revokes_prior_purchase_approval`, `revoked_ids`)

**Lab:** [`REPRODUCIBLE-LABS/LAB-05-gift-concierge-research-and-owner-boundaries.md`](REPRODUCIBLE-LABS/LAB-05-gift-concierge-research-and-owner-boundaries.md).
**Limitations:** Synthetic fixtures only; returnability screen ≠ legal refund guarantee; `independent_verification: false`.
