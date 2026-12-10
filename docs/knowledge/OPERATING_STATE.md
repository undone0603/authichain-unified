# AuthiChain operating state

**Snapshot:** 2026-12-10 · **main baseline:** `69ef34ec74500e0c6e8adc6cceedf5fb2c9cd34c`

## Operating invariants
- AgentZ acquires/executes evidence; AuthiChain appraises it. Neither self-certifies. AVA cannot self-grant authority.
- Accelerate discovery without accelerating unvalidated authority. Turn recovered failures into reusable verification capabilities. Build an economy, not merely an agent.
- Revenue means an external buyer's settled payment joined to the exact order/SKU, completed contracted delivery, and buyer-authored acceptance. Messages, listings, quotes, test transfers, and $0 checkouts are not revenue.
- Start with the smallest attributable, independently checkable contribution; reduce friction for the next one.
- Zero discretionary spend by default. No paid enrichment, TinyFish top-up, new infrastructure, or paid submission path without explicit approval.
- Preserve `humanHold`, `production_send=false`, owner approval, exact-head CI, protected merge/release, and runtime HOLD. This document does not authorize deployment, merge, payment, legal acceptance, secret changes, or production sends.
- Preserve the dirty local checkout: never reset, clean, overwrite, or rebase it. Use GitHub or a new isolated clean worktree pinned to an exact SHA.
- Remote-first work. No transport-dependent fulfillment unless the buyer provides transport/logistics.

## Current verified snapshot
| Area | Current status | Boundary |
|---|---|---|
| Repository | Public repo `undone0603/authichain-unified`; `main` head `69ef34ec74500e0c6e8adc6cceedf5fb2c9cd34c`. | GitHub metadata read 2026-12-10. |
| MCP | Modern 2026-07-28 discovery/list/read-only verify_record succeeded; legacy 2025-06-18 initialize/list/call also succeeded. | PR #2843 remains open, draft, unmerged. These were separate protocol checks, not an MCP-to-A2A handoff. |
| Record proof | `polygon-anchor-1` returned valid signature and on-chain anchor checks. | Record explicitly says `published_example`, demonstration=true, signer role demonstration, productionIssuer=false. Not a production issuer or real-product proof. |
| A2A | Separate A2A v1.0 SendMessage to public agent completed. | Response was an unrelated $0.02 USDC forensics offer; no paid call/purchase. |
| Quote | Read-only MCP negotiate returned $0, accepted=false, payment_authorized=false, settled=false, side_effects=false. | Not a sale. |
| Outreach | Dec 10 messages went to I.T. Refresh, WT World Trading, ITAD USA, and Sage Sustainable Electronics. | Gmail search for inbound from those four addresses after Dec 10 returned no matching thread at check time. Search scope only; check again before follow-up. Planned follow-up Dec 11 14:00 America/Detroit. |
| Commercial target | I.T. Refresh ten-batch evidence-QA subcontract is primary; Blue Star alternate. | No signed subcontract or budget confirmation recorded. |
| MCP/A2A SOW | Existing $1,500 Standard draft covers one sandbox and one read-only synthetic evidence flow. | `docs/sales/AGENTZ_MCP_A2A_CONNECT_SOW.md` states buyer entity, need, budget, and acceptance are unverified; nonbinding. |
| Taskmarket | Dry-run selected 10 USDC bounty, no stake. Legal bundle `2026-10-draft-5` is a counsel-review draft with acceptance disabled; submit path may invoke fee payment. | Not claimed, not submitted, not paid. No retry/acceptance until current terms are valid and all costs are authorized. |
| Trust custody | Independent consented exact-byte custody receipt still required. | Do not re-prompt VibeMirror while awaiting consent; retain NaN Mesh negative result and ARQANT access blocker. |
| Runtime/release | HOLD remains. | No production release authorization. |

## Revenue reconciliation status
Prior work identified two candidate positive Stripe payment trails and one internal $10 smoke transaction to exclude. A fresh Stripe analytics read on 2026-12-10 was rate-limited, so this snapshot does not join the candidates to SKU/order, charge/payment intent, positive balance transaction, payout, delivery, or buyer acceptance. Preserve the two candidates; exclude the internal $10 smoke; claim neither as recognized revenue until the joins are proven. Missing fresh data is not proof of zero historical receipts.

## Commercial priorities
1. **ITAD/device-return evidence QA:** obtain a signed, paid ten-batch subcontract with exact file/row/case limits, buyer-provided authorized records, named acceptance owner, and source-linked exception report. Do not substitute a general RFI.
2. **Battery Passport evidence readiness:** sell applicable-data mapping and evidence-gap remediation, not a legal certification or blanket day-one requirement. Relevant passports apply from 2027-02-18 for EV, LMT, and industrial batteries >2 kWh; the Commission describes phased fields. A responsible operator may delegate passport work in writing but retains ultimate responsibility.
3. **MCP/A2A integration:** use the $1,500 SOW only after buyer need/budget confirmation; environment-specific read-only acceptance; no production send, payment, or unsupported protocol claim.
4. **Atomic volume products:** validate one per-asset QA unit and one per-call read-only verification unit before scaling. No live price changes until buyer/payer evidence supports them.
5. **GovChain:** sell source-verified procurement records only after a buyer prepays for a bounded sample pack.

## Knowledge retention protocol
- Canonical memory lives in this repository, not chat history.
- Keep this file as the current index; add one dated checkpoint per material session at `docs/evidence/checkpoints/YYYY-MM-DD.md`.
- Use `docs/knowledge/CHECKPOINT_TEMPLATE.md`. Append new evidence; correct old errors with a dated superseding entry, never silently erase a negative result.
- For every claim store type (Observed / Source assertion / Inference / Proposal / Unknown), source URL/record, event or publication date, observation time, exact result, independent check, and artifact SHA-256 when available.
- Keep facts, source assertions, inference, unknowns, and proposed actions separate. Retain exact commit/branch/PR and job IDs.
- Never commit credentials, keys, tokens, or unnecessary personal/customer data. Put sensitive customer evidence in a private authorized store and link only a redacted record.
- Each checkpoint lists what was not done, blockers, revenue classification, spend, and one next evidence-producing action.

## Historical documents that are not current-state proof
- `docs/knowledge/OPERATIONAL_TIMELINE.md` is an aspirational seven-day sprint, not evidence that its milestones occurred.
- `docs/execution/AGENT_OPERATIONS.md` and `docs/execution/REVENUE_LOOP.md` date to 2026-10-22 and explicitly report code/configuration rather than live activity.
- `docs/agentz/integration-progress.md` is a 2026-11-22 checkpoint; its tests, counts, pricing, and runtime require current revalidation.
- Draft sales/reconciliation files are scope references, not executed contracts or commercial wins.

## Next actions
1. On Dec 11, search for real human replies before any follow-up; suppress any recipient who replied.
2. Obtain signed paid ITAD scope with a budget owner and acceptance criteria.
3. Complete Stripe candidate-to-order-to-settlement-to-fulfillment reconciliation, excluding the internal $10 smoke.
4. Sell one atomic evidence sample before building more product or infra.
5. Preserve each material result in a dated checkpoint.
