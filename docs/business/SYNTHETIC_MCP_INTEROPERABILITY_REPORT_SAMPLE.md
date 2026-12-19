# SYNTHETIC DEMONSTRATION — MCP Interoperability Review
**Record ID:** SYN-MCP-REVIEW-001  
**Endpoint:** `https://mcp.example.invalid` (reserved non-routable example domain)  
**Status:** Fictional fixture. No real server was contacted and no actual MCP request was made.

> This is a report-format demonstration only. The observations below are simulated examples, not test results, security findings, certifications, or proof of a live integration.

## 1. Illustrative buyer question

A fictional integration owner asks whether one MCP endpoint exposes the expected read-only asset lookup tools and whether the published schemas match the example invocation behavior.

## 2. Fixed pilot boundary

- One buyer-designated endpoint.
- Up to three buyer-designated tools.
- Read-only discovery and invocation only.
- No production writes, credentials, deployment, configuration changes, or infrastructure modifications.
- The buyer supplies the approved endpoint details, test account/data and the acceptance contact.
- Work begins only after exact written scope acceptance and independently confirmed settled payment.

## 3. Synthetic environment declaration

| Field | Synthetic value |
|---|---|
| Server | `sample-asset-mcp` |
| Version | `0.3.0-synthetic` |
| Endpoint | `https://mcp.example.invalid` |
| Transport | `streamable-http` (illustrative only) |
| Tools requested | `lookup_asset`, `get_disposition_record` |
| Authentication | None used; no credentials exist in this fixture |
| Observation date | Fictional: 2026-10-10 |
| Test harness | Simulated fixture; not a real MCP client run |

## 4. Synthetic test matrix

| Test | Expected behavior | Fictional observation | Result |
|---|---|---|---|
| SYN-T01 — initialize | Server returns a supported protocol version and capabilities | Fixture returns a protocol version string and a tools capability | Simulated pass |
| SYN-T02 — tools/list | Both named tools are discoverable | `lookup_asset` and `get_disposition_record` appear | Simulated pass |
| SYN-T03 — schema inspection | Required input fields are declared | `asset_id` marked required for lookup | Simulated pass |
| SYN-T04 — valid read invocation | Read-only fixture returns a record for a known synthetic ID | Fixture returns `SYN-DEV-0001` with sample status | Simulated pass |
| SYN-T05 — missing required input | Error is explicit and attributable | Fixture returns `InvalidParams` for missing `asset_id` | Simulated pass |
| SYN-T06 — unknown tool | Server rejects unsupported tool name without mutation | Fixture returns a method/tool-not-found error | Simulated pass |

These statuses are invented strictly for this illustrative fixture.

## 5. Illustrative evidence table

| Evidence ID | Artifact | What it would support in a real review |
|---|---|---|
| SYN-M01 | Frozen endpoint designation | Which endpoint was authorized |
| SYN-M02 | initialize request/response capture | Negotiated protocol and capabilities |
| SYN-M03 | tools/list request/response capture | Actual tool names and returned descriptions |
| SYN-M04 | Exact tool schema capture | Required fields and declared types |
| SYN-M05 | Read-only invocation transcript | Actual response or error for the selected fixture input |
| SYN-M06 | Runtime and dependency manifest | Which client, version and execution environment produced the capture |

A real review would preserve original request/response bytes or a faithful export, UTC timestamps, tool/client version, endpoint identity, hashes, redactions, and the exact buyer authorization boundary.

## 6. Fictional observations and limits

### O-01 — Discovery surface

The synthetic fixture returns two tools. In a real review this would establish only that those names and descriptions were returned by the observed endpoint at the recorded time. It would not prove they work reliably or that every other tool is safe.

### O-02 — Read-only behavior

The fictional `lookup_asset` example returns a record. In a real review, one observed call would not prove the endpoint is universally read-only; annotations, descriptions and one sample invocation are not substitutes for source review or permission-boundary verification.

### O-03 — Error behavior

The fixture returns an explicit missing-input error. A real report would preserve the exact error and distinguish client-side validation from server-side behavior.

## 7. Result taxonomy

Use only evidence-backed statuses:

- **Observed pass:** the exact test was executed and the expected result was captured.
- **Observed fail:** the exact test was executed and the expected behavior did not occur.
- **Not tested:** no valid invocation or evidence was obtained.
- **Inconclusive:** returned evidence cannot distinguish expected behavior from a transport, authorization, or fixture problem.
- **Out of scope:** action would require a write, credential, production change, or approval not included in the accepted scope.

Never label an endpoint “certified”, “secure”, or “fully compatible” from a bounded pilot.

## 8. Buyer-facing conclusion template

> Within the endpoint, tools and read-only test cases authorized for this review, the report records the exact discovery and invocation behavior observed. Findings apply only to the captured endpoint state, client version, inputs and observation window. This review is not a full security assessment, production acceptance, certification, or guarantee of future behavior.

## 9. Required real-engagement acceptance checks

- [ ] Exact endpoint and permitted tools approved in writing.
- [ ] Written scope and exclusions accepted by an authorized buyer.
- [ ] $250 payment independently confirmed settled before work starts.
- [ ] Tool discovery and schemas captured from the designated endpoint.
- [ ] Only approved read-only invocations performed.
- [ ] Failures, timeouts, missing evidence and deviations preserved.
- [ ] Source evidence reviewed independently of the executor’s claims.
- [ ] Report handed to the named buyer acceptance contact.

**No actual endpoint was tested in this sample. It must remain labelled SYNTHETIC DEMONSTRATION.**
