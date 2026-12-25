# Methodology v1.0 — implementation coverage and proof gates

**Related method:** urn:authichain:method:interoperability-assurance, version 1.0.0  
**Status:** Repository inspection only; not a test execution report  
**Reviewed branch:** governance/sovereign-assurance-charter-20261222  
**Reviewed:** 2026-12-23 UTC

## Purpose

This note prevents the existence of the methodology document or existing smoke scripts from being mistaken for an implemented, executed, independently reproduced, or commercially accepted assurance service.

## Existing reusable assets inspected

| Asset | What source inspection establishes | What it does not establish |
|---|---|---|
| scripts/agent-adoption/free-record-smoke.mjs | A bounded client is authored to GET the free MCP discovery surface, perform initialize, tools/list, and one read-only verify_record call for the published demo ID. It pins a protocol version, disables redirects, and rejects HTTP 402 and unexpected tools. | No live run was performed for this note. The script emits a summary, not a complete raw evidence bundle. It does not preserve full request/response bytes, HTTP headers/timing, session identifiers, schema hashes, or a custody manifest. |
| scripts/agent-adoption/free-record-smoke.test.mjs | Ten mocked regression cases are authored, including wrong request ID, incompatible protocol version, HTTP 402, tool error, unexpected tool, missing safety hints, and SSE response rejection. | Source inspection is not a passing test result. Mock tests do not establish live endpoint behavior or independent reproduction. |
| scripts/ci/glama-mcp-free-smoke.mjs | A bounded MCP client is authored for discovery, initialize, tools/list, and a nonbinding zero-price negotiate quote. It deliberately avoids paid verify and settlement. | It does not perform the full evidence capture and appraisal required by Method v1.0. No live run was performed for this note. |
| docs/agent-adoption/A2A-INDEPENDENT-ACCEPTANCE.md | A version-aware A2A acceptance matrix and safe JSON-RPC procedure are documented. The document itself explicitly identifies live A2A conformance as UNKNOWN. | It is not a live A2A test, a passing report, or independent acceptance. |
| docs/governance/AGENTZ_ASSURANCE_OPERATIONS.md on the governance branch | A signed AgentZ evaluation-record and append-only case-ledger design is documented, including scope binding, evidence hashing, and explicit limitations. | The governance branch describes repository code, not production deployment, external custody, reviewer competence, or independent control. |

## Coverage against Method v1.0

| Method requirement | Current evidence from inspected source | Status |
|---|---|---|
| Written authorization and exact scope record | Required by the method; existing free smoke is limited to owner-published public demo endpoint | NOT DEMONSTRATED for a customer engagement |
| Pinned MCP specification and client | Free smoke pins MCP protocol version 2025-06-18 | PARTIAL |
| Full initialize exchange capture | Script validates response fields but does not preserve full raw exchange | GAP |
| Exact tools/list catalog preservation | Script validates tool names and hints; does not retain complete raw catalog as case evidence | GAP |
| Per-schema canonicalization and SHA-256 | Not present in inspected free smoke | GAP |
| HTTP status, headers, timing, session/request identifiers | Not retained as a complete evidence record | GAP |
| Representative read-only invocation | Authored for published demo record; live execution not established by this inspection | PARTIAL |
| Negative/error cases | Ten mocked cases are authored; current execution status not established | PARTIAL |
| A2A discovery and message/task execution | Offline acceptance plan exists; live A2A task execution remains UNKNOWN in that plan | GAP |
| Cross-protocol capability mapping | Defined by Method v1.0; no combined live evidence located in inspected assets | GAP |
| SHA-256 evidence manifest and custody log | Assurance architecture describes evidence hashing and a local signed event ledger; no production-bound case evidence or external checkpoint established | GAP |
| Independent reviewer reproduction | CSOAI expressed interest in a scoped review, but no accepted scope or reviewer execution is established | PENDING |
| Paid buyer engagement | Crossbeam $250 offer sent; no buyer reply, accepted scope, or settled payment established | PENDING |

## Required work before a Method v1.0 engagement can be marked executed

1. Add a capture layer that preserves original request/response bytes (or lossless redacted captures), HTTP metadata, timing, session/request identifiers, and exact protocol negotiation.
2. Add deterministic schema canonicalization with the canonicalization algorithm/version recorded, plus raw and canonical SHA-256 digests.
3. Emit a machine-readable case manifest binding scope, authorization, endpoint, protocol/spec version, client/runtime/dependencies, commands, artifact digests, per-test outcomes, and limitations.
4. Add an A2A runner only for a consenting, authorized endpoint and an explicitly advertised, safe test skill; keep discovery-only separate from actual task/message execution.
5. Add a report generator that derives overall PASS/FAIL/HOLD/PARTIAL/INCONCLUSIVE from per-test outcomes and never promotes NOT_TESTED to PASS.
6. Run local tests against the exact source revision and preserve complete runner output. Do not claim tests passed from source inspection.
7. Obtain written buyer scope and endpoint authorization, verify settled $250 payment independently, and only then execute the paid pilot.
8. Freeze a separate synthetic fixture package for independent method review; agree scope, handling, retention/deletion, timing, and publication permission with the reviewer before transfer.

## Commercial and review proof gates

### Paid proof

The current buyer-facing $250 offer was sent to Crossbeam. The offer is not a contract, accepted scope, payment, or completed assessment. No follow-up into silence is permitted. A qualifying paid proof requires an attributable buyer acceptance of a bounded scope, settled payment evidence, explicit endpoint authorization, retained execution artifacts, and delivery of the agreed report.

### Independent review

Nicholas Templeman of CSOAI expressed interest in exploring a tightly scoped independent review of a synthetic fixture. He expressly required written agreement on scope, handling, retention, verification criteria, timing, and publication permissions before any transfer, and made no review or signing commitment. This is a potential reviewer path, not an accepted review.

A methodology review must be distinguished from review of a separate synthetic verifier fixture. If the reviewer agrees, freeze the exact Method v1.0 document and a clearly labeled synthetic evidence package, then request an attributable review of method clarity, testability, outcome rules, and evidence sufficiency. Do not transfer files or links before agreement.

## Claim boundary

Until the gates above pass, the accurate statement is:

“AuthiChain has published a proposed version 1.0 methodology and has existing bounded MCP smoke-test assets and an A2A acceptance plan. Full method execution, paid customer acceptance, independent reproduction, production enforcement, accreditation, and external recognition have not been established.”



## SI-RB implementation delta — 2026-12-23

This section records the separate SuperIntelligence reproducibility workstream added in PR #2955. It does not retroactively convert the earlier Method v1.0 inspection into a test report.

| Deliverable | Implementation added | Current evidence status | Remaining boundary |
|---|---|---|---|
| Raw MCP evidence | `benchmarks/si-rb/protocol-capture.mjs` captures MCP 2026-07-28 `server/discover` and `tools/list`; writes exact request/response body bytes, response status/headers, UTC timestamps, durations and SHA-256 digests. | IMPLEMENTED IN SOURCE; local regression tests authored, not yet executed in this turn. | HTTP client exposes normalized headers, not raw TCP/TLS header bytes. No live production run is claimed. |
| MCP schema fingerprints | Per-tool complete-definition and inputSchema SHA-256 fingerprints using explicitly versioned `authichain-json-canonical-v1`. | IMPLEMENTED IN SOURCE. | This is not RFC 8785; canonicalization version must accompany every digest. Fingerprints do not prove tool safety. |
| A2A execution | Agent Card GET followed by A2A 1.0 JSON-RPC `SendMessage`; validates advertised interface and completed task; stores raw exchange bodies and response metadata. | IMPLEMENTED IN SOURCE; localhost regression fixture authored. | No live production A2A execution is claimed. Public endpoint is anonymous/request-local and does not establish caller identity or durable task storage. |
| Evidence integrity | `verify-evidence.mjs` checks manifest digest, artifact path safety, byte lengths and SHA-256. | IMPLEMENTED IN SOURCE; verifier is included in localhost tests. | Integrity verification does not authenticate origin, operator identity, or independence. |
| Independent reproduction intake | Protocol-specific procedure and voluntary issue template request operator identity, conflicts, consent, exact commit/runtime/command, manifest hash and artifacts. | SUBMISSION PATH IMPLEMENTED IN SOURCE. | No independent operator submission or reviewer acceptance is recorded yet. |
| Regression tests | `protocol-capture.test.mjs` uses local HTTP fixtures for MCP discovery/schema hashing, A2A Agent Card/SendMessage, raw-body retention and manifest integrity. | AUTHORED; NOT RUN / NO PASS CLAIM. | Must run from clean checkout and preserve complete output. |

### Exact next gates

1. Run `node --test benchmarks/si-rb/protocol-capture.test.mjs` from the exact PR head and retain stdout/stderr and exit status.
2. Run the protocol capture against the authorized public endpoints. Preserve failure as evidence; do not retry into a different protocol or endpoint without recording the change.
3. Independently inspect the MCP 2026-07-28 exchange and verify each input schema digest from the preserved raw `tools/list` response.
4. Have an unaffiliated operator run the same frozen commit from a separately controlled environment and submit the complete evidence package.
5. Obtain a separate reviewer appraisal. A valid manifest alone is not acceptance.

**Updated claim boundary:** SI-RB now contains source for raw MCP/A2A protocol capture, tool-schema fingerprinting, a bounded A2A task execution, evidence-integrity verification, and a voluntary independent reproduction intake. Until the local tests run, a live capture is performed, and an external operator's evidence is independently appraised, the status remains **IMPLEMENTED IN SOURCE / NOT YET EXECUTED OR INDEPENDENTLY REPRODUCED**.
