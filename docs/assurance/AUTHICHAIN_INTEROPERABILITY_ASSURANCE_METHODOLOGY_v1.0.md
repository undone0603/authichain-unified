# AuthiChain Interoperability Assurance Methodology

**Method ID:** urn:authichain:method:interoperability-assurance  
**Version:** 1.0.0  
**Status:** Proposed — submitted for owner review in PR #2935; not effective until adopted  
**Owner:** AuthiChain  
**Assessment operator:** AgentZ, within an explicitly authorized case scope  
**Applies to:** Model Context Protocol (MCP) and Agent2Agent Protocol (A2A) implementations  
**Method class:** Technical interoperability assessment; not product certification or accreditation

## 1. Purpose

This method defines a repeatable, evidence-linked process for assessing whether a specified MCP or A2A implementation behaves compatibly with a pinned protocol version, client, transport, configuration, and authorized test scope.

It answers bounded questions: Can the endpoint be reached using the selected transport? Does initialization or discovery produce expected protocol metadata? Are advertised tools, skills, interfaces, and schemas consistent with the pinned specification? Do authorized, non-mutating representative requests produce correctly correlated and structurally valid responses? Are authentication, authorization, errors, version mismatches, and unsupported capabilities handled safely? Can another competent reviewer inspect and reproduce the observations?

This method does not establish universal security, absence of defects, compatibility with every client, fitness for every use, or acceptance by a standards body or relying party.

## 2. Normative language and governing rules

MUST, MUST NOT, SHOULD, SHOULD NOT, and MAY express requirements for an assessment performed under this method.

Every engagement MUST identify the exact method version, protocol specification/version, schema or validator version, endpoint, transport, client, environment, scope, and authorization basis. A later specification version MUST NOT be silently substituted.

The pinned protocol specification governs protocol semantics. This method governs evidence capture, scope control, appraisal, and reporting. Ambiguity MUST be recorded as a limitation or HOLD, not resolved by inventing expected behavior.

## 3. Assessment principles

1. **Authorization before execution.** No endpoint invocation without attributable permission from an authorized owner/operator and a written, bounded test scope.
2. **Least privilege.** Prefer public discovery and read-only test identities. Do not request production write privileges for a basic interoperability assessment.
3. **No surprise cost.** Do not invoke paid tools, metered operations, charge-capable endpoints, wallets, or paid infrastructure unless the buyer explicitly authorizes the exact cost and mechanism. The starter pilot excludes these.
4. **Evidence before conclusion.** Preserve original observations and hash exact bytes. Screenshots and summaries are supplementary, not substitutes for raw protocol evidence.
5. **Protocol separation.** MCP tool calls and A2A messages/tasks are different protocol operations. Success in one is not evidence of success in the other.
6. **Fail closed.** Missing authorization, unsafe redirects, untrusted destinations, ambiguous paid behavior, malformed responses, scope expansion, or evidence-integrity failures stop the affected test.
7. **No self-certification.** AgentZ may produce a signed first-party evaluation record. Independent reproduction and external acceptance require distinct, attributable parties and evidence.
8. **Reproducibility with privacy.** Preserve enough detail to repeat the test while redacting secrets, personal data, customer content, and security-sensitive material.

## 4. Required assessment record

Each engagement MUST create a case record containing:

- Unique case and evaluation IDs.
- Buyer/subject legal or operating identity, authorized representative, and authority evidence appropriate to scope.
- Subject endpoint(s), hostnames, paths, DNS/TLS observations where relevant, transport, client, and environment.
- Exact authorized scope, exclusions, test-account identity class, permitted methods, rate/duration limits, and authorization expiry.
- Protocol name, specification version/date or immutable snapshot, schema/validator version, and compatibility target.
- Method ID/version and test-case IDs.
- Evaluator identity, role, authority grant, operator relationship, and conflict disclosure.
- UTC timestamps, source revision where applicable, runtime, operating environment, client/SDK, and dependency versions.
- Commands/procedure, request/response bytes or lossless redacted captures, HTTP status/headers/timing, session/request identifiers, and errors.
- SHA-256 manifest for every retained artifact, including byte length and media type.
- Per-test outcome, expected result, observed result, evidence reference, and limitations.
- Reviewer identity, relationship, competence evidence, reproduction procedure, and signed review result when available.
- Report version, decision rationale, dissent, unresolved findings, and correction/supersession links.

Unknown or uncollected fields MUST be labeled not_collected, not_applicable, or unknown with a reason. They MUST NOT be silently omitted where required or represented as verified.

## 5. Scope and authorization gate

Before active requests, the case MUST record:

- The party authorizing the test and the basis for believing that party controls or may authorize the endpoint.
- Exact endpoint origins and paths, allowed redirects (default: none).
- Permitted protocol operations and maximum calls, request size, response size, duration, and concurrency.
- Whether test data is synthetic, fixture, or customer data.
- Whether an action can mutate state, trigger a downstream workflow, consume paid quota, send a message, or cause another external side effect.
- Credential handling, retention, redaction, and deletion/return terms.
- Stop conditions and an emergency contact.

A support inbox, public directory listing, agent card, DNS record, successful handshake, or endpoint HTTP response is not itself authorization. If authority or scope is ambiguous, status is **HOLD — authorization not established**.

The default profile is one endpoint, one named client, one non-production or explicitly approved test identity, one protocol version per protocol, read-only operations, no production writes, no payment, and no credential sharing beyond the approved test mechanism.

## 6. MCP assessment procedure

The exact MCP specification version and transport MUST be pinned for each case.

### MCP-01 — Endpoint and transport

- Resolve and record the intended origin and TLS peer information where available.
- Record HTTP method, path, status, relevant headers, timing, redirect behavior, and session identifiers.
- Reject unexpected cross-origin redirects by default.
- Confirm the selected transport is supported by the pinned specification and client.
- Preserve raw or losslessly redacted transport exchanges.

**Pass:** endpoint and transport match the declared scope and pinned specification.  
**Fail:** a reproducible protocol/transport violation occurs.  
**Hold:** endpoint identity, TLS, redirect, authorization, or capture integrity cannot be established.

### MCP-02 — Initialization and version negotiation

- Send a valid initialize request using the selected client and pinned specification.
- Capture the complete request and response, including JSON-RPC version, request ID, negotiated protocol version, server information, and declared capabilities.
- Validate response shape and request/response correlation.
- Send the required initialization-complete notification if specified by the pinned version/transport.
- Do not infer support for capabilities not declared or exercised.

**Pass:** valid correlated initialization and an explicitly supported negotiated version.  
**Fail:** malformed or mismatched response, unsupported version falsely accepted, or reproducible negotiation violation.  
**Hold:** negotiation cannot be completed or raw evidence is incomplete.

### MCP-03 — Tool discovery and schema integrity

- Request tools/list within the authorized session.
- Preserve exact response bytes and the complete ordered tool catalog, including annotations and pagination behavior where applicable.
- Canonicalize each input schema using a documented deterministic JSON canonicalization procedure; preserve original schema bytes as well.
- Compute SHA-256 for the raw catalog, each raw schema, and each canonical schema. Record canonicalization algorithm/version.
- Compare required fields, types, constraints, and declared read-only/destructive hints against the pinned schema and authorized test plan.
- Record unknown annotations and tool semantics as unknown; do not infer harmlessness from a name or description.

**Pass:** response and schemas parse, correlate, and satisfy the explicitly selected validation criteria.  
**Fail:** malformed catalog/schema, prohibited duplicate or inconsistent definitions, or reproducible schema/contract violation.  
**Hold:** pagination is incomplete, schema semantics are ambiguous, or annotations are insufficient to establish safe invocation.

A schema hash establishes byte identity under the stated canonicalization procedure; it does not establish that the schema is safe, truthful, or implemented correctly.

### MCP-04 — Representative tool invocation

- Select one representative tool only after reviewing its schema, annotations, side-effect potential, authorization, and cost behavior.
- Prefer an explicitly read-only, non-mutating, zero-cost fixture.
- Record exact tool name, arguments (redacted as necessary), request ID, session ID, response, structured content, error state, and timing.
- Validate JSON-RPC correlation and MCP result/error structure.
- Do not call a paid, destructive, state-changing, external communication, or ambiguous tool under the starter profile.

**Pass:** the authorized representative call returns the expected structurally valid response and no unapproved side effect is observed.  
**Fail:** reproducible mismatch, malformed result, incorrect error semantics, or observed unauthorized side effect.  
**Hold:** the only available representative operation is paid, mutating, unsafe, or insufficiently understood.

### MCP-05 — Error and boundary behavior

Test only safe, bounded cases relevant to the selected implementation, such as malformed request rejection, unknown tool handling, invalid arguments, request-ID mismatch, session expiry, unsupported version, unauthorized access, and transport interruption. Do not attempt exploitation or denial of service under this method.

Record each negative test separately. A test not run is NOT_TESTED, never PASS.

## 7. A2A assessment procedure

The exact A2A specification version and selected protocol binding MUST be pinned. An AgentCard GET is discovery evidence only; it is not proof of a completed A2A interaction.

### A2A-01 — Agent discovery

- Retrieve the declared AgentCard from the authorized discovery URL.
- Preserve exact bytes, status, relevant headers, retrieval time, and SHA-256.
- Validate the card against the matching versioned schema.
- Inspect declared skills, capabilities, authentication requirements, and supportedInterfaces.
- Do not infer a JSON-RPC interface, task capability, or protocol version from a generic URL or unrelated version string.

**Pass:** the card is valid for the pinned schema and explicitly advertises the selected interface.  
**Fail:** a reproducible schema violation or contradictory declaration.  
**Hold:** schema/version/interface cannot be established.

### A2A-02 — Interface and version selection

- Select only an interface actually advertised by the AgentCard and within the authorized scope.
- Record protocol binding, URL, version, and required version headers or metadata.
- Do not silently downgrade or redirect to an unadvertised interface.

### A2A-03 — JSON-RPC envelope

Where JSON-RPC is the selected binding:

- Validate jsonrpc, method, params, request ID, response ID, and result/error envelope.
- Preserve sanitized request and response bytes.
- Treat HTTP 200 containing a JSON-RPC error as an error outcome, not success.
- Reject malformed JSON, mismatched IDs, ambiguous envelopes, and unsupported methods as appropriate.

### A2A-04 — Message/task semantics

- Execute one message/task operation only if the selected skill is explicitly authorized, safe, and non-mutating or uses an agreed test fixture.
- Record the actual response type and any task identifier/state.
- A successful generic JSON-RPC response does not prove task completion.
- Perform GetTask, streaming, push notification, cancellation, or other follow-up only when advertised, authorized, and within limits.
- Claim task completion only when a protocol-defined final state is actually observed.

### A2A-05 — Authentication and boundary behavior

Verify only the agreed authentication path and safe negative cases. Never send credentials to an untrusted or unadvertised destination. Do not test paid capabilities, messaging to real recipients, or state-changing workflows under the default starter profile.

## 8. Cross-protocol assessment

A combined MCP/A2A engagement MUST report each protocol independently before making any cross-protocol statement.

The assessor MAY compare identity, declared capability, endpoint mapping, authorization, and evidence references across the two protocol surfaces. It MUST NOT assume that an MCP tool corresponds to an A2A skill, that an MCP tools/call is an A2A task, or that success in one transport proves the other.

A cross-protocol consistency finding requires exact subject and endpoint mapping; pinned MCP and A2A versions and schemas; an explicit mapping rule for each compared capability; raw evidence for both observations; and a clear statement of what was and was not exercised.

If a valid mapping cannot be established, report NOT_COMPARABLE rather than pass or fail.

## 9. Evidence integrity and custody

- Preserve original evidence as immutable source artifacts within the case's controlled evidence store.
- Hash each artifact using SHA-256 at intake and after any authorized transformation.
- Record byte length, media type, capture time, source, collector, and transformation/redaction history.
- Never overwrite original evidence. Corrections create new artifacts linked to prior versions.
- Store secrets separately; redact them from reports and public evidence bundles.
- Record evidence transfer, access, export, retention, and deletion events.
- Preserve exact runtime, source revision, dependency versions, command/procedure, and output necessary for reproduction.

A local hash chain or signed record is tamper-evident only within its stated custody assumptions. It is not proof of immutable external custody unless an independently held checkpoint or equivalent external control is demonstrated.

## 10. Outcome model

Each test case receives exactly one result:

| Result | Meaning |
|---|---|
| PASS | All stated acceptance criteria for this test were observed and supported by retained evidence. |
| FAIL | A reproducible observation violates a stated criterion. |
| HOLD | Authorization, safety, evidence integrity, ambiguity, or a required dependency prevents a defensible decision. |
| NOT_TESTED | The test was not executed. |
| NOT_APPLICABLE | The test does not apply to the declared scope, with reason. |
| INCONCLUSIVE | Evidence exists but does not support either pass or fail. |

The engagement-level result is derived, not caller-selected:

- **PASS:** every mandatory in-scope test passes; no unresolved critical/high finding or HOLD remains.
- **FAIL:** one or more mandatory in-scope tests fail.
- **HOLD:** a mandatory test is blocked by authorization, safety, missing evidence, unresolved ambiguity, or integrity concerns.
- **PARTIAL:** optional tests are not run or non-critical coverage is incomplete, and no mandatory test fails or is on HOLD.
- **INCONCLUSIVE:** available evidence cannot support a reliable result.

The report MUST show per-test outcomes. A single green summary MUST NOT conceal failures, holds, skipped tests, or limitations.

## 11. Finding severity and report content

Findings are classified by demonstrated impact within the assessed scope:

- **Critical:** evidence of unauthorized high-impact execution, material compromise, or severe boundary failure in the tested configuration.
- **High:** material protocol, authorization, or integrity failure likely to cause unsafe or materially incorrect behavior.
- **Medium:** meaningful compatibility or reliability defect with bounded impact or a viable workaround.
- **Low:** minor interoperability inconsistency or documentation/metadata defect.
- **Informational:** observation, limitation, or improvement opportunity without demonstrated adverse impact.

Severity MUST include rationale and scope. No severity is inferred solely from a scanner label.

The final report MUST include:
1. Executive summary and exact subject/scope.
2. Buyer authorization and exclusions.
3. Method/specification/client/runtime versions.
4. Test matrix with expected/observed results and evidence references.
5. Raw evidence index and SHA-256 manifest.
6. Findings, severity, reproduction steps, and remediation notes.
7. Not-tested items, limitations, and assumptions.
8. Conflicts and evaluator relationship.
9. Reviewer/reproduction status.
10. Explicit claims and non-claims.

## 12. Independence, appraisal, and external acceptance

AgentZ is the technical evidence collector/evaluator under this method. Where AuthiChain and AgentZ are under common control, an AgentZ assessment is related-party self-assessment for AuthiChain-controlled subjects. Distinct keys do not establish independent ownership, control, or impartiality.

An independent review MUST be performed by a distinct, attributable reviewer who:
- accepts the exact review scope and method version;
- discloses relevant relationships and conflicts;
- supplies verifiable competence evidence appropriate to the subject;
- receives the same evidence or an explicitly documented equivalent;
- independently validates selected raw artifacts and hashes;
- repeats the defined tests where authorized and feasible;
- signs a separate review stating scope, procedure, findings, limitations, and dissent.

A reviewer nomination, email acknowledgment, GitHub reaction, or signed key-possession message alone does not establish competence, impartiality, organizational authority, or independent reproduction.

External acceptance exists only when a named relying party explicitly accepts a specified report/credential, scheme version, and scope. Silence, delivery, a successful test, payment, or publication is not acceptance.

## 13. $250 starter engagement profile

**Offer name:** MCP/A2A Interoperability Verification — Starter  
**Fixed price:** USD $250  
**Payment condition:** settled payment before execution begins  
**Delivery target:** one business day after written scope approval, settled payment, and receipt of all required access/materials  
**Default scope:** one endpoint, one protocol (MCP or A2A), one named client, one authorized test identity, one pinned protocol version, bounded discovery/handshake, schema/interface review, one representative safe read-only invocation where available, and selected negative/boundary cases.

The $250 profile does not automatically include both MCP and A2A. A dual-protocol or multi-client comparison requires an explicitly agreed scope and may require a different price. No additional charge is made without written buyer approval.

Included deliverables:
- Scope and authorization record.
- Protocol initialization/discovery evidence.
- Exact tool catalog/schema or AgentCard/interface evidence as applicable.
- SHA-256 evidence manifest.
- Bounded representative-call evidence where safe and authorized.
- Test matrix, failure analysis, and limitations.
- Evidence-linked report and remediation priorities.

Excluded by default:
- Production writes or configuration changes.
- Penetration testing, exploit development, load/DoS testing.
- Broad security certification or regulatory compliance opinion.
- Paid tools, paid API calls, wallet transactions, or third-party charges.
- Handling or retention of production secrets/customer data.
- Multi-endpoint, multi-client, or full cross-protocol coverage.
- Independent review, which is separately arranged and explicitly identified.

Work MUST NOT begin until all three are true: written scope acceptance, settled payment verified from the payment processor/settlement evidence, and required endpoint authorization/access. An invoice, checkout link, HTTP 402, quote, or payment-intent object is not settled payment.

## 14. Change control and versioning

Every method revision receives a new semantic version and changelog. A material change to test criteria, outcome rules, evidence requirements, independence rules, or commercial profile requires a new minor or major version as appropriate. Reports remain bound to the exact method version used; new versions do not retroactively upgrade prior results.

## 15. Explicit non-claims and current adoption gates

This method is not:
- an MCP or A2A standards-body certification;
- an accredited conformity assessment;
- a guarantee of security, safety, availability, correctness, or fitness for purpose;
- proof that untested capabilities work;
- proof of physical product authenticity;
- proof of independent review or external recognition unless those activities are separately evidenced.

**Adoption gates:** owner approval and merge; versioned protocol/schema references selected per case; a validated evidence-capture procedure; test-harness results tied to exact source revision; a signed sample report clearly marked as demonstration if synthetic; and a separate independent reviewer process.

**Operational status:** publication in a repository or merge does not prove production deployment, successful live testing, buyer payment, delivery, independent reproduction, or external acceptance. Those remain separate evidence-backed milestones.

## 16. Change log

- **1.0.0 — proposed:** initial bounded MCP/A2A interoperability assurance method, evidence requirements, outcome model, independence rules, and $250 starter profile.
