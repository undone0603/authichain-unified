# Threat Model & Security Review — Agentic Gift Concierge

| # | Threat | Mitigation Implemented | Verification Test |
|---|---|---|---|
| 1 | Malicious / rogue agent | Least-privilege SQLite/API scopes; `agent_cannot_self_authorize`; revocation lists | `test_mode1_explicit_approval_and_security_controls` |
| 2 | Prompt injection in merchant content | Untrusted-data regex screening & strict separation of page data vs policy | `test_mode1_explicit_approval_and_security_controls` |
| 3 | Forged owner instructions | Explicit owner approval flag / separate owner token | `test_owner_token_is_separate_from_general_agent_secret` |
| 4 | Compromised merchant APIs | `live_merchant_checkout` held; public HTTPS validation; zero secrets sent to browser | `test_browser_subprocess_never_receives_owner_or_payment_secrets` |
| 5 | Fake fundraising campaigns | Mandatory 12 disclosures; blocks tax-deductible/investment claims; public flag `False` | `test_campaign_disclosures_and_public_gate` |
| 6 | Duplicate contributions | `UNIQUE(idempotency_key)` on append-only `gift_ledger_events` | `test_14_state_ledger_idempotency_and_webhook_replay` |
| 7 | Duplicate purchases | Unique settlement idempotency key + status guard `authorized` only | `test_full_13_step_e2e_workflow_and_refund` |
| 8 | Stolen credentials | Recursive forbidden credential-key rejection (`card_number`, `cvv`, `private_key`, etc.) | `test_nested_payment_credentials_rejected` |
| 9 | Unauthorized delegation | Standing policy allowlists, caps, expiry, revocation checks | `test_mode2_bounded_standing_policy_enforcement` |
| 10 | Price manipulation | Exact `approved_total_minor` binding; `+$0.01` invalidates receipt | `test_material_change_invalidates_prior_approval` |
| 11 | Merchant substitution | Exact `merchant` allowlist & binding | `test_mode2_bounded_standing_policy_enforcement` |
| 12 | Refund abuse | Explicit order transition graph + append-only refund events | `test_full_13_step_e2e_workflow_and_refund` |
| 13 | Shipping / webhook fraud | Constant-time HMAC-SHA256 verification + replay nonce table | `test_14_state_ledger_idempotency_and_webhook_replay` |
| 14 | Cross-tenant disclosure | `owner_id` check on every recipient/campaign/order read | `test_tenant_isolation_across_owners` |
