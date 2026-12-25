# AgentZ Gift Concierge — Sim.ai Pilot Offer

**Product:** Returnability-aware gift research and owner-governed purchase workflow  
**Buyer:** Sim.ai / Sim Studio  
**Status:** Integration prototype in PR #2886; CI and runtime verification pending  
**Proposed evaluation:** $250 fixed-fee, ten-case evaluation  
**Production checkout:** Not enabled; no payment credentials or merchant sessions are part of the prototype

## Why this belongs in Sim

Sim provides workflow agents, integrations, custom tools, remote MCP registrations and authenticated webhook triggers. AgentZ can add a bounded commerce-evidence capability to those workflows rather than asking Sim to build its own merchant return-policy evaluator.

An integrated workflow would:

1. Search public product listings from an occasion and optional interests.
2. Capture the merchant's product page and official return policy.
3. Record exact page snapshots, timestamps and SHA-256 hashes.
4. Require an owner to review the exact policy snapshot and affirm full refund, return shipping, restocking-fee and final-sale criteria.
5. Apply one-item approval or a short-lived owner-defined spend mandate.
6. Optionally build a gift-only balance from independently verified, external Base USDC settlements, within an owner-defined percentage and hard caps.
7. Retain the private merchant order receipt, order/payment references, tracking and return deadline while excluding the gift receipt from the package.

It is a fit for Sim's API/webhook workflow model today; a separately deployed remote MCP wrapper is the natural next integration surface. The current PR exposes authenticated AgentZ REST endpoints, not a production-ready public MCP endpoint. No live endpoint or connection is represented as already working.

## Demand evidence (US, 2026)

These signals support research, comparison, budgeting and returns more strongly than unrestricted autonomous checkout.

- **Visa / PYMNTS Intelligence, March 2026, 2,298 U.S. consumers:** 54% would let an agent search and compare; 40% would let it start a purchase but want to approve the finish; 34% would cap autonomous spend at a set amount; 44% would let agents initiate returns. Source: https://www.visaacceptance.com/content/dam/documents/campaign/shopping-index/2026-global-digital-shopping-index-united-states-edition.pdf
- **Gartner, January 2026 survey, 322 U.S. consumers:** 31% were willing to let AI narrow household-supply options, while only 11% were willing to let AI make purchase decisions in the lower-stakes categories measured. Source: https://www.gartner.com/en/newsroom/press-releases/2026-05-27-gartner-survey-finds-consumers-want-ai-shopping-help-but-not-ai-purchase-decisions
- **Qlik / Censuswide, Nov. 18–24, 2026, 2,000 U.S. respondents:** 28% had used or planned to use AI to start or manage returns; 34% had bought an online item expecting to return it. The same survey found only 22% thought it was acceptable to share private messages with AI to choose a gift without asking first. Source: https://www.qlik.com/us/news/company/press-room/press-releases/qlik-survey-1-in-3-us-holiday-shoppers-have-let-ai-check-out-for-them-or-plan-to-this-season
- **Gartner, August 2026 survey, 1,004 U.S. consumers:** 34% were very or extremely willing to use generative AI for holiday gift recommendations. Source: https://www.gartner.com/en/newsroom/press-releases/2026-10-07-gartner-marketing-survey-finds-thirty-four-percent-of-us-consumers-are-willing-to-use-genai-for-holiday-gift-recommendations

These are directional consumer surveys, not proof of Sim-specific demand or forecast revenue. The strongest initial use case is **research + comparison + returnability evidence**, not a promise that an agent can buy anything autonomously.

## Proposed Sim integration

**Option A — REST / workflow API pilot:** Use Sim's API blocks or HTTP steps to call the authenticated AgentZ endpoints after AgentZ is deployed to a stable HTTPS endpoint. Credentials belong in Sim's saved secret store, never in workflow text or prompts.

**Option B — Remote MCP:** Package and deploy a separate Streamable HTTP MCP server exposing only safe operations:
- research_gifts
- capture_product_evidence
- capture_return_policy
- get_gift_proposal
- get_returnability_status
- get_earned_budget_summary

Do not expose the owner mandate setter, owner approval, raw private evidence or checkout to ordinary Sim agent tools. Those must stay in a separate owner-only authorization path. Register the MCP server per Sim workspace and use minimum tool permissions.

**Webhook option:** A Sim workflow may send a signed event to AgentZ after a review or order-state change. Validate HMAC, timestamp, delivery ID and idempotency key; never accept webhook delivery as payment proof.

Official Sim references:
- Remote MCP tools: https://docs.sim.ai/agents/mcp
- Workflow API: https://docs.sim.ai/workflows/deployment/api
- Authenticated webhooks: https://docs.sim.ai/workflows/triggers/webhook
- Workflow MCP servers: https://docs.sim.ai/workflows/deployment/mcp
- Integration / business contact: https://www.sim.ai/contact

## Proposed paid evaluation — $250

**Duration and scope:** One Sim workflow and ten synthetic gift test cases. No real purchases, real transfers, customer personal data, card access, or new paid infrastructure.

**Deliverables:**
- Sim workflow blueprint and tool mapping.
- Ten reproducible test cases covering policy acceptance/rejection, exact totals, merchant allowlists, budget caps, duplicate settlement rejection, non-allowlisted payer rejection and policy-change revocation.
- Hash-linked test evidence packet, source commit and test report.
- Threat model for prompt injection in merchant page content, data exposure, owner authority, replay and purchase boundaries.
- Findings and bounded follow-on integration proposal.

**Acceptance conditions:**
- No merchant page content can authorize an action.
- No real money or checkout is used in evaluation.
- Synthetic settlement fixtures are clearly marked and never reported as revenue.
- Owner-only actions fail under ordinary Sim/AgentZ run credentials.
- Every budget credit and reservation is traceable to its proof or owner policy.
- Purchase remains blocked until a separately reviewed tokenized payment adapter exists.

**Potential follow-on:** $950–$1,500 fixed-scope production integration after the evaluation passes and Sim provides a named technical owner and a scoped test workspace. This is a proposal, not a quoted Sim budget or committed buyer interest.

## Current limitations to disclose

- The AgentZ code is in an unmerged feature PR; CI has not yet been certified.
- Gift REST routes have not been deployed to a stable production endpoint.
- No Sim workspace is connected and no Sim contact submission has been made.
- No live checkout adapter exists; purchase requests fail closed.
- Returnability is an owner-reviewed policy eligibility screen, not a guarantee that a merchant will refund. Conditions, policy changes and seller discretion still matter.
- The earned-budget prototype credits only an owner-allowlisted external payer after a read-only Base USDC/EIP-3009 proof and finality checks. Tests use synthetic proof fixtures only.

**Recommendation:** Approach Sim for a paid technical evaluation around returnability-aware shopping research and evidence. Ask for an integration owner and sandbox workspace; do not pitch unrestricted autonomous spending as a production capability.
