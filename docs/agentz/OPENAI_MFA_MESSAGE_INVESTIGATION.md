# AgentZ: OpenAI MFA message investigation

Workflow ID: \`openai_mfa_message_investigation\`

## Purpose

Investigate a submitted claim or question about the current ChatGPT MFA
enrollment state using attributable public documentation and the AuthiChain
A2A descriptor. Save a timestamped JSON evidence report and a checkpoint.

The workflow is not an account-security API and cannot retrieve OpenAI's
private enrollment record. Its account-state output remains \`UNKNOWN\` unless
a separate, authorized account-specific observation is added and reviewed.

## Run

The AgentZ workflow API accepts a message in its request body:

\`\`\`json
{
  "mode": "auto",
  "message": "Prove that MFA is disabled for my ChatGPT account"
}
\`\`\`

Or call the workflow with the matching \`workflow_id\` and \`parameters.message\`
through an authenticated AgentZ workflow client. The ordinary local CLI does
not take a message parameter. More importantly, the current shared containment
gate denies all parameterized live workflows, and the laptop runner currently
has no root-owned `/run/agentz/containment.json` operator policy. Therefore the
message-bearing live API invocation is **not currently admitted**. Do not call
the handler directly to bypass the shared runner. Live execution requires a
separately reviewed, exact-workflow parameter admission change and a valid
root-owned operator-policy entry.

## Evidence collected

1. OpenAI's public MFA-management guide:
   \`https://help.openai.com/en/articles/7967234-managing-multi-factor-authentication-mfa\`
2. OpenAI's public account-security guide, including Security History:
   \`https://help.openai.com/en/articles/8304786-keeping-your-openai-account-secure\`
3. AuthiChain's public A2A Agent Card:
   \`https://authichain.com/.well-known/agent-card.json\`
4. Local source review of \`src/lib/a2a-jsonrpc.ts\`, hashed in the report, to
   determine whether the current \`SendMessage\` implementation actually
   investigates custom message content.

Only fixed allowlisted URLs are fetched, with unauthenticated HTTPS GETs,
bounded response sizes and redirects refused. No browser profile, cookie,
token, API key, wallet, account session, paid service, A2A task, email, or
account mutation is used. The live run attempted on 2026-12-20 was stopped by
the shared containment gate before handler import; no public request or report
write occurred.

## Evidence interpretation

- Public MFA guidance can establish where OpenAI says a user can manage MFA
  and what setup means. It cannot establish which methods are enabled on a
  particular account.
- Security History is historical event evidence. It is not, by itself, a
  complete current-state snapshot.
- A successful login or the absence of a second-factor prompt does not prove
  MFA is disabled.
- An Agent Card is a discovery descriptor, not proof of task execution.
- A canned A2A response is not a custom investigation. The workflow detects
  the current fixed-response implementation and deliberately sends no A2A task.
- \`current_account_mfa_state\` remains \`UNKNOWN\`; the assertion
  \`MFA disabled\` remains \`NOT_PROVEN\`.

To resolve the state, obtain the current signed-in ChatGPT Security and login
view showing the enabled MFA methods or none enabled, or an account-verified
OpenAI Support response. Security History may provide corroborating
timestamps. Any such evidence must be separately retained and reviewed.

## Outputs

Reports are written under:

\`agentz/logs/reports/openai-mfa-investigation/\`

Each report includes:
- sanitized submitted message and its SHA-256;
- observation timestamp;
- HTTP status, response size and SHA-256 for each public source;
- marker checks for the documented claims;
- AuthiChain card version, interface and advertised skill IDs;
- hash and fixed-response assessment for the A2A implementation;
- access-boundary declarations, evidence gaps and conservative conclusion;
- report SHA-256.

No account secrets or raw HTTP response bodies are persisted.
