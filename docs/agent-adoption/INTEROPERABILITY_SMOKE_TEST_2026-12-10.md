# AuthiChain MCP + A2A Interoperability Smoke Test

**Observed:** 2026-12-10, approximately 09:40–09:45 America/Detroit (14:40–14:45 UTC)  
**Purpose:** demonstrate live protocol interoperability using the published AuthiChain MCP endpoint and one external A2A agent.  
**Scope:** read-only verification, non-binding negotiation, and one non-commercial A2A message. No payment, paid x402 endpoint, data mutation, checkout, deployment, or private customer data.

## 1. AuthiChain MCP — modern stateless protocol

**Endpoint:** `https://authichain.com/mcp`  
**Client protocol:** `2026-07-28`  
**Server:** `authichain` version `1.4.0`

| Exchange | HTTP | Result |
|---|---:|---|
| `server/discover` | 200 | Advertised supported versions: 2026-07-28, 2025-06-18, 2025-03-26, 2024-11-05. |
| `tools/list` | 200 | Returned tool schemas, including free `verify_record` and non-binding `negotiate`. |
| `tools/call verify_record({id:"polygon-anchor-1"})` | 200 | Returned `verdict=verified`. |

The demonstration result reported:
- `signature=true`
- `anchorHash=true`
- `anchorOnChain=true`
- `anchorChainStatus=tx_contains_record_hash`
- `source=published_example`
- `demonstration=true`
- signer `role=demonstration`, `productionIssuer=false`
- anchor block `0x5a4b714`

**Interpretation:** the published demonstration signature and anchor hash were checked, and the transaction was reported on-chain. This is not a production-issuer attestation and does not inspect a physical product.

## 2. AuthiChain MCP — legacy initialize protocol

**Endpoint:** `https://authichain.com/mcp`  
**Client protocol:** `2025-06-18`

| Exchange | HTTP | Result |
|---|---:|---|
| `initialize` | 200 | Negotiated `2025-06-18`; server version 1.4.0. |
| `notifications/initialized` | 202 | Correct empty notification response. |
| `tools/list` | 200 | Returned tools successfully. |
| `tools/call verify_record({id:"polygon-anchor-1"})` | 200 | Same verified demonstration result as modern protocol. |

No `Mcp-Session-Id` was returned. Both protocol paths therefore operated statelessly in the observed exchange; do not infer session continuity.

## 3. MCP capability negotiation

A second modern MCP call invoked:

```json
{
  "name": "negotiate",
  "arguments": {
    "service": "verify_record",
    "mode": "quote_only",
    "currency": "USD"
  }
}
```

Observed structured result:

| Field | Value |
|---|---|
| status | `non_binding_quote` |
| price | `$0 USD` |
| price_status | `free` |
| binding | `false` |
| accepted | `false` |
| payment_authorized | `false` |
| settled | `false` |
| side_effects | `false` |
| requires_separate_approval | `false` |

The call returned information only; it did not accept terms or execute the service.

## 4. External A2A v1.0 message exchange

**Published recipient:** Khoa Phan — A2A Engineering & Security Practice  
**Agent Card:** `https://khoaphan.dev/.well-known/agent-card.json`  
**JSON-RPC endpoint:** `https://a2a-live-node.khoap1220.workers.dev/a2a`  
**Protocol sent:** A2A 1.0  
**Method:** `SendMessage`  
**Message purpose:** non-binding request for protocol acknowledgement and one safe MCP-to-A2A handoff test suggestion. The message explicitly prohibited paid x402 calls, external changes, private-data access, and any billable operation.

**Observed response:** JSON-RPC returned a Task with `TASK_STATE_COMPLETED` and an agent message/artifact. This establishes that an external A2A endpoint accepted a message and returned a completed task result.

**Content-quality result:** the agent did not answer the requested protocol acknowledgement or bridge-test question. Instead, it returned information about its paid x402 security/forensics endpoints, including a stated $0.02 USDC price. AuthiChain did not call those endpoints, provide a payment credential, authorize payment, or pay. This was a transport/protocol success but a content-quality miss.

## 5. Evidence boundaries and next proof

This smoke test demonstrates:
- AuthiChain can be an MCP server to a client using modern stateless and legacy initialize request shapes.
- A free MCP tool can be discovered and invoked over the live endpoint.
- The MCP negotiation tool can return a non-binding quote without side effects.
- AuthiChain can send an A2A 1.0 JSON-RPC message to an external agent and receive a task response.

It does **not** demonstrate:
- an external customer, buyer commitment, subcontract, or payment;
- a high-quality or relevant external A2A response;
- an independently accepted end-to-end MCP-to-A2A delegation workflow;
- production-issuer verification of the demonstration record;
- any paid x402 interoperability or payment settlement.

**Recommended next acceptance test:** use a consented external test agent to accept a user-approved MCP result as A2A task input, return a source-referenced result, and provide a task ID and response artifact. Require explicit test consent, record the exact request/response, and use no paid rails. Only after that should the integration be offered as a verified MCP+A2A bridge.

