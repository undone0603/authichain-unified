# B2B SaaS in-app agent architecture — paid review packet

**Status:** Prepared; not submitted.  
**Target listing:** [AI Agent Solution Architect — In-App Agents on Our API + MCP](https://www.upwork.com/freelance-jobs/apply/Agent-Solution-Architect-App-Agents-Our-API-MCP_~022118296554673244664/)  
**Buyer signal in latest public listing snapshot:** founder-led B2B SaaS; established spend/hiring history; explicitly says it would start with a short paid review. Listing asks for someone who has shipped a production in-app agent that takes actions for signed-in users and can show it.

## Proposal text

Your API and MCP server are already in early rollout, so the highest-value first step is a bounded architecture review of the action-taking agent backbone—not a speculative rewrite.

AuthiChain's repository documents a TypeScript hosted MCP surface, a Streamable HTTP JSON-RPC client example, verification and provenance tools, and an AgentZ capability-policy design. The design separates reasoning from effects: public research and isolated tests are low-risk capabilities, while external messages, payments, secrets, merges, and deployments remain governed effects requiring explicit authorization and existing release controls.

For a short paid review I would examine:

1. **Tool and API boundary:** tool schemas, input validation, idempotency, error contracts, and how MCP calls map to authenticated API operations.
2. **Authorization:** user identity, per-action permissions, confirmation UX, least privilege, and how denials are enforced at the execution boundary.
3. **Sessions and traceability:** correlation IDs across user request, agent turn, MCP call, API call, result, and audit record.
4. **Knowledge and context:** source provenance, freshness, tenant isolation, and preventing untrusted retrieved content from becoming authorization.
5. **Failure and recovery:** retries, partial completion, duplicate prevention, timeouts, and safe handling of uncertain outcomes.
6. **Build sequence:** a prioritized architecture decision record and test plan that fits your existing stack.

**Deliverable:** a concise written review, architecture/data-flow sketch, prioritized risks, and reproducible acceptance-test recommendations. The review fee and timebox should be agreed in writing before work begins. I will not assume a longer implementation contract.

Relevant repository references:
- [Hosted MCP documentation](https://github.com/undone0603/authichain-unified/blob/main/mcp/docs/README.md)
- [Hosted MCP quickstart](https://github.com/undone0603/authichain-unified/blob/main/mcp/examples/hosted-quickstart.mjs)
- [AgentZ capability autonomy policy](https://github.com/undone0603/authichain-unified/blob/main/docs/operations/AGENTZ_CAPABILITY_AUTONOMY.md)
- [AgentZ core containment limits](https://github.com/undone0603/authichain-unified/blob/main/docs/operations/AGENTZ_CORE_CONTAINMENT.md)

## Required qualification honesty

The buyer explicitly requires a demonstrable production in-app agent that takes actions for signed-in users. The repository documents MCP and AgentZ architecture/policy, but the reviewed evidence does **not** establish that AuthiChain has shipped that exact production in-app-agent use case. This application must not claim otherwise.

Position the engagement as an adjacent MCP/action-boundary architecture review. If the buyer treats prior production in-app-agent shipping as a hard screening requirement, this is not a qualified fit and should not be submitted with a misleading claim.

## Review boundary

- Review only the materials the buyer supplies and the agreed system slice.
- No access to production customer data is needed for an initial architecture review.
- No code changes, production deployment, credentials, external actions, or independent acceptance are included unless separately scoped and authorized.
- Do not represent AgentZ's capability policy as a deployed, independently enforced production control. The repository documents both its intended policy and its limitations.

## Submission checklist

- [ ] Reopen listing and confirm it remains active and the paid-review entry point is still offered.
- [ ] Verify whether the production-agent shipping requirement is mandatory.
- [ ] If asked for a shipped example, provide the AuthiChain MCP evidence accurately and disclose the adjacent-fit limitation above.
- [ ] Agree review fee/timebox before accepting any contract.
- [ ] Confirm Connects cost; do not purchase or top up Connects.
- [ ] Submit only through the authenticated Upwork account after owner approval.
