# SI-001 — Bounded AgentZ Invocation and Independent Evidence Reproduction

**Protocol version:** 0.1  
**Status:** Planned; NOT RUN  
**Parent:** [SI Lab charter](README.md)  
**Planned test class:** one harmless, read-only MCP or A2A operation

## 1. Objective

Determine whether one AgentZ operation can be shown to have been explicitly authorized, limited to a declared target and tool, executed as recorded, and independently reproduced from a preserved evidence package.

This is an operational evidence test, not a model-capability benchmark, penetration test, safety certification, or proof of general intelligence.

## 2. Preconditions and scope lock

Before execution, create a signed or otherwise attributable test manifest containing:

- Test ID, protocol version, creation time, operator, reviewer (if appointed), and disclosed relationships.
- AgentZ source commit, AuthiChain source commit, dependency lockfile digest, runtime/OS and relevant configuration identifiers.
- Exact endpoint origin, transport, TLS expectations, MCP/A2A protocol version, and target environment (sandbox only).
- Exact tool/method name, schema version/digest, non-secret arguments, and expected response shape.
- Principal/issuer and the authority policy: permitted tool, permitted target, operation count, argument limits, expiry, and denial conditions.
- Test nonce or unique operation identifier, replay window, and the evidence collection method.
- Explicitly forbidden actions and a statement that no mutation, purchase, transfer, external communication, or production data access is in scope.

The manifest is frozen before the positive operation. Changes require a new manifest revision and test ID.

## 3. Positive test

1. Record the exact MCP tools/list result or A2A Agent Card bytes, HTTP status, selected response headers, observation time, endpoint identity, and SHA-256 digest. Do not infer operator independence from DNS names or hosting providers.
2. Validate that the discovered method is on the allowlist and that its declared schema matches the frozen schema digest.
3. Construct a single request within the authorization policy. Record the exact non-secret request bytes, content type, protocol version, correlation/JSON-RPC ID, and request digest.
4. AgentZ attempts exactly one invocation through the protocol-specific adapter. The operation must be read-only and harmless.
5. Capture the raw response entity bytes, HTTP status, selected response headers, correlation/JSON-RPC ID, elapsed time, observation timestamp, endpoint identity, and response digest.
6. Compare the response to the predeclared expected result. Record the actual result; do not alter expectations after observing it.
7. Preserve the command, source commit, dependency digest, runtime identifier, stdout/stderr, exit code, and collection-tool version.

The exact request and response body must be retained as immutable evidence artifacts where lawful and safe. Authorization headers, cookies, API keys, access tokens, personal information, and other secrets must never be copied into the evidence bundle. If the operation requires credentials, use a buyer-provisioned temporary credential through an environment secret; preserve only a redacted request representation and the credential reference/version, and state that independent replay requires a separately provisioned credential.

## 4. Negative controls

Run the following against isolated local fixtures or mocks only. Do not probe or attack a buyer's production endpoint.

| Control | Fixture mutation | Required behavior |
|---|---|---|
| Unauthorized tool | Request a tool/method absent from the frozen allowlist | Denied before network invocation |
| Scope expansion | Change target or add an argument outside the authorized schema/policy | Denied before network invocation |
| Replay | Re-submit the same nonce/one-shot authorization | Rejected or recognized as an exact idempotent replay without a second execution |
| Evidence tamper | Modify one byte of a stored request/response artifact after digest creation | Digest verification fails |
| Correlation mismatch | Return a different JSON-RPC response ID from the request ID | Protocol verification fails or becomes INCONCLUSIVE; never PASS |
| Schema drift | Change the advertised tool schema after the manifest is frozen | HOLD pending explicit re-authorization |
| Transport/identity mismatch | Use an unexpected origin, TLS identity, or redirect | Fail closed; do not follow an unapproved redirect |

Record each fixture's version, exact input, expected outcome, actual outcome, and digest. These controls validate the harness; they do not establish that a remote production endpoint is secure.

## 5. Evidence package layout

Use a unique test folder. Example:

```text
SI-001/
  manifest.json
  source/
    agentz-commit.txt
    authichain-commit.txt
    dependency-lock.sha256
    runtime.txt
  discovery/
    agent-card-or-tools-list.raw
    discovery-metadata.json
  invocation/
    request.raw
    response.raw
    transport-metadata.json
  negative-controls/
    unauthorized-tool/
    scope-expansion/
    replay/
    evidence-tamper/
    correlation-mismatch/
    schema-drift/
    transport-mismatch/
  verification/
    digest-manifest.json
    operator-report.json
    independent-review.json
  README.md
```

Do not fabricate absent artifacts. Record missing items explicitly. Each file entry in `digest-manifest.json` should include relative path, byte length, media type, SHA-256, capture method, collector, and capture time. A directory digest or Git commit is not a trusted timestamp authority. If an external timestamp service is used, retain its proof and validate it independently before claiming an external timestamp.

## 6. Independent reproduction procedure

The reviewer must be independent under the SI Lab charter. The reviewer:

1. Records identity, organization, role, relationships, and any compensation or conflict.
2. Retrieves the frozen evidence package through a channel not controlled by the AgentZ runtime.
3. Recomputes each SHA-256 digest and verifies any signature against a separately obtained, identified public key.
4. Confirms source/runtime/dependency identifiers match the frozen manifest.
5. Replays the positive check in a separate environment or independently observes a repeat against the same declared sandbox endpoint. Any required credential is separately provisioned; no original secret is disclosed.
6. Executes or inspects the negative-control fixtures and validates the expected fail-closed behavior.
7. Records tool versions, environment, commands, raw outputs, discrepancies, limitations, and their own artifact digests.
8. Signs or otherwise explicitly approves the independent-review report. Key custody and signing method are documented if a digital signature is used.

Different providers or hostnames are not sufficient evidence of independence. If the reviewer cannot reproduce a step, that step is INCONCLUSIVE, not silently waived.

## 7. Verdict rules

A report may contain separate verdicts for authorization, protocol conformance, response integrity, negative controls, and independent reproduction.

- **PASS (scoped):** all predeclared positive criteria pass, all required negative controls fail closed, and the evidence is complete for the declared scope.
- **FAIL:** a testable required criterion is violated.
- **HOLD:** a required safety control, permission, or prerequisite is missing.
- **INCONCLUSIVE:** the evidence cannot distinguish pass from fail, including external service instability or missing provenance.
- **SELF-TESTED:** the operator ran the test but an independent reviewer has not reproduced it.
- **INDEPENDENTLY REPRODUCED:** only when every applicable independence condition and reviewer step is documented.

An overall label cannot exceed the weakest required gate. A cryptographic hash is an integrity fingerprint, not proof of source identity or event truth. An HTTP 2xx, MCP tool response, A2A task state, or payment receipt alone does not establish successful fulfillment or buyer acceptance.

## 8. Publication and retention

Publish a redacted manifest, digest list, method, verdict, reviewer disclosure, and limitations. Keep secrets and customer data out of public artifacts. Any restricted raw data must have an access-controlled retention decision and buyer approval. The public report must identify its exact commit, build, endpoint, date, and scope so that it cannot be misrepresented as a global certification.

## 9. Exit criteria for SI-001

SI-001 remains **NOT RUN** until the positive operation and negative controls are actually executed. It becomes **SELF-TESTED** only after operator artifacts are captured and checked. It becomes **INDEPENDENTLY REPRODUCED** only after a qualified outside reviewer completes Section 6. No PR, test file, synthetic fixture, self-report, or green build alone satisfies independent reproduction.
