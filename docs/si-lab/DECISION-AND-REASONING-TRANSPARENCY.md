# SI Lab — Decision and Reasoning Transparency Policy

**Version:** 0.2  
**As-of date:** 2026-12-26  
**Applies to:** SI Lab test design, execution, evaluation, reporting, partnerships, and public claims

## 1. Purpose

The Lab will be transparent about **what it decided, why it decided it, what evidence supports the decision, what alternatives it considered, and what remains uncertain**.

Transparency does not require publishing private model scratchpads, confidential human deliberations, hidden system prompts, secrets, personal data, or raw internal chain-of-thought. Those materials can be unreliable as an account of what actually caused a system action and can expose privacy, security, or proprietary information. Instead, the Lab publishes concise, evidence-linked rationale records and operational traces sufficient for review and reproduction.

The Lab must never claim to disclose a model's full internal cognition or use a model-generated explanation as proof of causality. The evidence of an agent's behavior is its authorization, inputs, tool invocation, outputs, runtime context, and independently reviewable artifacts—not a post-hoc narrative alone.

## 2. What the Lab publishes

For every public test or engagement, publish a versioned record containing, where safe and lawful:

- test ID, scope, date, status, source commit, runtime, model/provider/version when known, protocol version, tools, and endpoint class;
- predeclared objective, acceptance criteria, boundaries, and excluded actions;
- authority record: principal, authorization basis, target, tool, arguments/limits, expiry/revocation state, and human approval points;
- relevant request/response artifacts or a safe redacted representation, correlation identifiers, status codes, and artifact digests;
- test methodology, positive and negative controls, observed results, and reproducibility instructions;
- known failures, incidents, coverage gaps, assumptions, conflicts of interest, data limitations, and residual risks;
- reviewer identity/role, independence disclosure, and exact reviewer verdict when a reviewer has approved publication;
- changes made after the test and the reason for each material correction.

For confidential work, publish a public summary and a redaction statement. Identify the category of withheld material, reason for withholding, who authorized the restriction, and whether the independent reviewer had access. Never publish the secret itself.

## 3. Decision record format

Each material decision receives a stable ID and a dated record. Use this structure:

| Field | Required content |
|---|---|
| Decision ID / date | Stable identifier and timestamp with time zone |
| Question | The concrete decision to be made |
| Decision owner | Named accountable person or role |
| Decision | Chosen action or HOLD |
| Evidence considered | Links, artifacts, hashes, observations, and their provenance |
| Assumptions | What is treated as true but not yet established |
| Options considered | Material alternatives and their trade-offs |
| Rationale | Concise, human-readable explanation tied to evidence and constraints |
| Risk impact | Risk-register IDs, affected parties, and residual risks |
| Dissent / uncertainty | Reviewer objections, missing evidence, and unresolved questions |
| Approval | Who authorized it and under what authority |
| Review trigger | Date, event, new evidence, or threshold that reopens the decision |
| Public disclosure | What can be published and what is withheld, with reasons |

Do not rewrite old decisions silently. Add a superseding entry with a link to the previous decision and explain what changed.

## 4. Operational trace versus reasoning narrative

The Lab distinguishes:

1. **Authorization trace:** an attributable policy/consent record defining who may do what.
2. **Execution trace:** actual protocol request/response and tool activity, with sensitive values redacted.
3. **Evidence provenance:** artifact origin, collector, capture time, hash/signature status, and custody record.
4. **Decision rationale:** a concise explanation of why a human or policy decision followed from identified evidence.
5. **Model explanation:** a non-authoritative model-generated summary that may help a reader understand an output but is not proof that the model internally reasoned in that way.

The Lab does not require, store, or publish private chain-of-thought as a condition of trust. Where a model provides a rationale, it is labeled as generated explanation, not as a verified transcript of internal cognition. The Lab does not infer hidden mental states, consciousness, intent, or self-awareness from generated text.

## 5. Public transparency boundaries

Publish openly by default:
- schemas, test protocols, non-sensitive fixtures, methodology, version histories, public-source references, aggregated results, failed tests, and correction records;
- the limits of the evaluation and the identities/roles of accountable organizations, subject to consent and contract;
- funding sources, sponsor relationships, reviewer compensation structure, and conflicts where permitted.

Protect or redact:
- credentials, private keys, access tokens, recovery codes, secrets, exploit details that create material live risk, private personal data, confidential customer data, unpublished third-party intellectual property, and legally restricted information;
- information whose disclosure would endanger participants or undermine a coordinated vulnerability disclosure process.

A redaction must not be used to disguise a negative result, a sponsor conflict, or a material gap in the evidence. If the core finding cannot be responsibly shared, publish a scoped statement that the public result is limited and indicate that a restricted review occurred only when that statement is itself accurate and authorized.

## 6. Claims and labels

- **SELF-TESTED** means the operator performed the test.
- **ARTIFACT-COMPLETE** means the declared artifacts are present and digest-checked; it does not validate event truth or operator independence.
- **INDEPENDENTLY REPRODUCED** means a reviewer outside the implementation and runtime control reproduced the scoped check and recorded their evidence.
- **ACCEPTED** means the named buyer explicitly accepted the contracted deliverables.
- **CERTIFIED / ACCREDITED** may be used only when a competent external scheme formally grants the relevant status and the scope/validity can be verified. SI Lab currently has no such status.

Do not use “NIST-approved,” “NSF-backed,” “UNESCO-certified,” “ISO-certified,” “government verified,” “globally safe,” “unbiased,” “fully autonomous,” “superintelligent,” or similar language without a specific, verifiable basis and permission. Alignment with a framework means only that the Lab mapped its method to selected framework concepts.

## 7. Open results, reproducibility, and corrections

- Publish negative and inconclusive outcomes with the same care as positive outcomes.
- Version every test protocol and evidence manifest. Give each public report a stable identifier.
- Maintain a correction log. Preserve superseded reports with a clear status rather than quietly replacing them.
- Provide a route to submit evidence, corrections, accessibility feedback, or a challenge to a result.
- Distinguish source code reproducibility from event reproducibility. A repository checkout alone does not prove an endpoint was served or an operation occurred.
- Do not make an external timestamp claim unless the independent time proof and its verification artifact are present.
- Do not publish personal or confidential data merely to make the lab appear transparent.

## 8. Review questions for every material claim

Before publishing a claim, answer:

1. What exact proposition does the evidence support?
2. What does it not support?
3. Can someone outside the operator's control inspect the source artifacts and method?
4. Are the model, provider, protocol, runtime, and observation window identified?
5. Were relevant negative controls run?
6. Are any affected communities, languages, or operating conditions missing?
7. Who funded the work, who selected the reviewer, and what relationships exist?
8. Does the wording accidentally imply a certification, partnership, endorsement, or buyer acceptance that does not exist?
9. What would change the conclusion, and who can challenge it?

## 9. Decision history

Maintain decision entries in `DECISIONS.md` or dated files under `decisions/`. The first entries should document:

- why the Lab starts with bounded read-only operations rather than open-ended autonomy;
- why payment integrations are optional and not a trust primitive;
- why independent reproduction is separate from operator self-testing;
- why confidential chain-of-thought is not required or treated as evidence;
- why inclusive and global participation is a quality and legitimacy control;
- why partner logos, endorsements, and standards claims require formal evidence.

## 10. Related policy

- [SI Lab charter](README.md)
- [Public risk register](RISK-REGISTER.md)
- [Partnership and global trust framework](PARTNERSHIPS-AND-GLOBAL-TRUST.md)
- [SI-001 protocol](SI-001-BOUNDED-AGENT-INVOCATION.md)
- [Independent review template](INDEPENDENT-REVIEW-TEMPLATE.md)
