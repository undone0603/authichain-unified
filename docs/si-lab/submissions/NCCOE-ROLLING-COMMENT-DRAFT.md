# NCCoE Rolling Comment Draft — Software and SI Agent Identity and Authorization

**Status:** Prepared for owner review; NOT SUBMITTED  
**Organization:** AuthiChain (legal-entity status and authorized signatory must be confirmed)  
**Proposed sender:** [Authorized representative and role]  
**Contact:** [Public organizational email]  
**Suggested destination:** AI-Identity@nist.gov  
**Suggested subject:** Comments on Software and SI Agent Identity and Authorization — AuthiChain

## Submission note

The February 2026 concept paper's original fixed public-comment window ended April 2, 2026. The current NCCoE project page now labels the project **Soliciting Comments**, states that feedback is reviewed on a rolling basis, and invites comments by email. This draft is prepared for that current rolling-feedback route; confirm the contact and status on the project page immediately before sending.

NIST's stated interest is applying identity standards and best practices to software and AI agents, including identification, authentication, authorization, access delegation, logging/transparency, data-flow provenance, and prompt-injection mitigation. Its initial effort emphasizes enterprise-controlled environments; the paper says external agents from untrusted sources are outside the initial scope but may be addressed in future iterations.

## Draft email / technical comment

Dear NCCoE Software and SI Agent Identity and Authorization Project Team,

AuthiChain is developing a trust and evidence architecture for agent operations. AgentZ is the operator-side workflow layer; AuthiChain is intended to bind authenticated intent, policy decisions, and execution evidence so that a reviewer can assess what an agent was authorized to do and what it actually did.

We welcome the NCCoE's focus on applying established identity and authorization practices to agentic architectures. We offer the following technical considerations for the current project and future iterations. These are design recommendations and proposed test methods, not a claim that AuthiChain or AgentZ has been evaluated or endorsed by NIST.

### 1. Model identity at several layers, not as a single agent name

For enterprise use, it may be useful to distinguish:
- **Organization / workload owner:** the legal or administrative entity accountable for the agent deployment.
- **Agent implementation:** software, model/provider, adapter and version information.
- **Runtime instance:** workload identity, environment, build digest and relevant attestation.
- **Task or session:** a bounded operation with its own correlation ID, target, expiry and permission scope.
- **Delegating human or service principal:** the accountable principal on whose behalf the operation is requested.

A stable organization/workload identity can be linked to short-lived task identities. A friendly agent name or model name should not substitute for authentication of the running workload, nor should a model update silently inherit every prior permission.

### 2. Treat authorization as an externally enforced decision, not a model instruction

A model can propose an action, but should not grant itself authority. We recommend a reference architecture with:
- a policy decision point outside the model;
- a policy enforcement point at each tool/API boundary;
- exact binding of principal, agent/workload identity, endpoint, tool/method, resource, argument constraints, data classification, purpose, expiry, and operation limits;
- deny-by-default behavior when identity, policy, schema, or context is unknown;
- re-evaluation when tools, resource scope, data aggregation, model version, or execution context changes;
- fresh human approval for consequential or otherwise high-impact actions.

Authorization should be testable at the action boundary. A successful agent response or valid protocol message is not evidence that the requested action was authorized.

### 3. Make delegation explicit and revocable

For “on behalf of” workflows, the authorization record should preserve the delegating principal, receiving workload identity, delegated capability, permitted target, expiry, constraints, and any subsequent delegation. A downstream service should be able to verify the chain and reject an expired, revoked, replayed, or over-broad delegation. The design should preserve human accountability without requiring that every low-risk operation prompt for an interactive approval.

### 4. Connect action evidence to authorization evidence

A useful audit record should bind:
- the authorization decision and policy/version identifier;
- the principal, workload and task/session identities;
- the approved tool, target and argument constraints;
- the protocol version, request/correlation ID and schema version;
- the exact request and response bytes or privacy-safe evidence representations;
- timestamps and collection method;
- artifact digests and, when used, signature/key identity and key provenance;
- denials, revocations, retries, timeouts, operator interventions and final status.

It is important to distinguish **integrity**, **attribution**, **trusted time**, and **event truth**. A SHA-256 digest detects byte changes relative to a known digest; by itself, it does not prove who captured an event, when it happened, or that the event actually occurred. A cryptographic signature establishes a key-controlled assertion, not independent truth. A trusted timestamp must be represented by its own verifiable evidence.

### 5. Specify negative conformance tests, not only successful flows

A useful conformance suite should include:
- unknown or unauthorized tool and destination;
- argument, resource, or data-scope expansion;
- expired, revoked, replayed, or cross-session authorization;
- mismatched JSON-RPC correlation IDs and malformed responses;
- schema drift after authorization;
- malicious tool output and direct/indirect prompt injection attempting to change policy;
- redirected requests to an unapproved host;
- fail-open behavior during policy-service, identity-provider or audit-store outage;
- failure to halt after human revocation or stop instruction.

Tests should assert denial before the external operation occurs. Fixture-based tests are valuable for repeatability but should be distinguished from live tests against an explicitly authorized environment.

### 6. Keep reviewer independence and limitations visible

For measurement and practice-guide work, consider independent reproduction requirements: the reviewer should not have authored the implementation or controlled the execution environment, should obtain the artifact set through a separate channel, recompute its digests, and record what could and could not be reproduced. Publish the exact tested version, endpoint, protocol, configuration, exclusions and limitations. Do not infer independence merely from a different vendor, hostname or cloud region.

### 7. Treat human impact and accessibility as part of test scope

Identity and authorization safeguards should be evaluated alongside privacy, fairness, accessibility, language support and user recourse. Where agents influence consequential decisions, tests should document affected populations, representative conditions, human oversight, appeal and override paths, and the risks of automation bias. Use synthetic or minimized data by default and avoid collecting sensitive attributes without a justified purpose, legal basis and appropriate review.

### 8. Possible modular demonstration

A practical enterprise-focused demonstration could show one agent using an MCP tool or equivalent enterprise API under a short-lived delegated capability. It could include a human principal, workload identity, policy decision, one harmless tool call, immutable evidence artifacts, revocation, and a small set of negative controls. The demonstration should use commercially available standards and components, remain vendor-neutral, and report where the method does not generalize.

AuthiChain and AgentZ may be able to contribute a small, public reference test profile or conformance fixtures if the NCCoE determines that such contributions are useful. We would welcome guidance on the project's current technical priorities and the process for any future collaborator participation. No collaboration or endorsement is assumed by this comment.

Respectfully,

[Authorized representative]  
[Role / legal entity]  
[Public contact]  
AuthiChain

## Evidence and source alignment

This draft responds to the NCCoE concept paper's questions on agent identity metadata, authentication and key lifecycle, zero-trust/least-privilege authorization, dynamic authorization, delegated “on behalf of” use, human identity binding, tamper-evident logging, non-repudiation and prompt injection mitigation. It also respects the concept paper's stated initial focus on enterprise environments and does not ask the NCCoE to certify AuthiChain.

- Current project status and rolling feedback: https://www.nccoe.nist.gov/projects/software-and-si-agent-identity-and-authorization
- Concept paper (February 2026): https://www.nccoe.nist.gov/sites/default/files/2026-02/accelerating-the-adoption-of-software-and-ai-agent-identity-and-authorization-concept-paper.pdf
- AuthiChain technical context: https://github.com/undone0603/authichain-unified/tree/main/protocol
- SI Lab charter: README.md

## Pre-send checklist

- [ ] Confirm current project status and receiving address from the NIST page.
- [ ] Verify legal entity name, authority of sender, and public contact.
- [ ] Remove confidential information, private keys, customer data and unpublished security details.
- [ ] Confirm every capability statement is accurate for the date of submission.
- [ ] Confirm all claims about AgentZ/AuthiChain are framed as design proposals unless backed by dated evidence.
- [ ] Obtain explicit approval from the authorized sender.
- [ ] Save the exact sent email, its date, attachments and any acknowledgement separately from test evidence.

**Do not send until approved.** NIST notes that comments may be released under public-information rules; do not include personal or sensitive information.
