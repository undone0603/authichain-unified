# AgentZ ARD discovery

AgentZ can search a fixed set of public Agentic Resource Discovery (ARD) finders
without treating their results as permission to connect or execute.

## Search

```bash
python -m agentz.cli ard search "read-only signed-record verification and provenance tools"
python -m agentz.cli ard search "EU Digital Product Passport readiness" --providers github ora
python -m agentz.cli ard search "MCP server for independent verification" --page-size 10 --json-out ard-results.json
```

The configured finders are GitHub Agent Finder, Hugging Face Discover, Ora
Directory, and Desvela ARD Registry. AgentZ sends only the ARD `POST /search`
query to these exact preconfigured HTTPS endpoints. No arbitrary registry URL,
credential forwarding, registry write, or returned capability invocation is
supported by this command.

## Evidence and decision boundaries

Each finder result emits separate JSONL events to
`agentz/logs/ard-events.jsonl`:

- `discovery`: exact query/request/response hashes, HTTP status, result count,
  and bounded raw response body.
- `authentication`: whether this public query succeeded without credentials,
  returned an authentication challenge, or remains unknown.
- `authorization`: the scope is the user's read-only finder search request;
  it does not authorize a connection to a discovered agent.
- `invocation`: explicitly records that no remote MCP tool or A2A skill was invoked.
- `commercial_acceptance`: explicitly records that no buyer acceptance or
  commercial agreement is inferred.

Finder output is untrusted discovery metadata. Before connecting, AgentZ must
re-fetch the exact artifact over HTTPS, validate origin and protocol identity,
compare the live runtime handshake/tool list with the published card, evaluate
authentication, and apply an explicit per-action authorization decision.
Returned relevance scores are not trust or security scores.

A successful search is not a successful connection. A successful connection
is not permission to invoke. A tool response is not independent acceptance,
buyer interest, a contract, settlement, or recognized revenue.

## Guarded A2A

AgentZ also exposes separate A2A discovery and one-message modes:

```bash
python -m agentz.cli a2a probe https://partner.example
```

Outbound A2A is blocked by default. An operator must configure both exact allowlists:

```bash
A2A_ALLOWED_HOSTS=partner.example
A2A_SKILL_ALLOWLIST=partner.example:supplier-intake
```

Then explicitly confirm one exact message:

```bash
python -m agentz.cli a2a send https://partner.example \
  --skill-id supplier-intake \
  --message "Please share your supplier intake process." \
  --send \
  --confirmation SEND_ONE_A2A_MESSAGE
```

The client validates DNS as public and pins the checked IP for the HTTPS connection
while preserving TLS hostname verification. It blocks redirects and cross-origin
Agent Card interfaces. The current Agent Card is re-fetched immediately before a
send; the advertised skill and exact host:skill allowlist must match. A remote
task receipt is still not proof of completion or commercial acceptance.


## Guarded external MCP connections

AgentZ accepts a verified MCP Server Card URL from a catalog or ARD result. The
endpoint is not trusted solely because a finder returned it.

Read-only discovery:

\`\`\`bash
MCP_ALLOWED_HOSTS=partner.example
python -m agentz.cli mcp discover https://partner.example/mcp/server-card
\`\`\`

For a particular tool, configure one exact host:tool allowlist entry:

\`\`\`bash
MCP_ALLOWED_HOSTS=partner.example
MCP_TOOL_ALLOWLIST=partner.example:get_services
python -m agentz.cli mcp call https://partner.example/mcp/server-card \\
  --tool get_services \\
  --arguments '{}'
\`\`\`

The client re-fetches the card, checks the server's live identity/version via
\`initialize\`, and gets a fresh \`tools/list\` before the call. It validates the
arguments against the live schema. The HTTPS connection is pinned to the public
IP validated for the card origin; the original DNS hostname remains the TLS
verification name. Redirects and cross-origin remotes are refused.

Only tools marked \`readOnlyHint: true\` and \`destructiveHint: false\` can run
without a one-call confirmation, and they still require the exact host:tool
allowlist. Any other tool requires explicit one-call confirmation:

\`\`\`bash
MCP_ALLOWED_HOSTS=partner.example
MCP_TOOL_ALLOWLIST=partner.example:submit_purchase_order
python -m agentz.cli mcp call https://partner.example/mcp/server-card \\
  --tool submit_purchase_order \\
  --arguments '{"purchase_order_id":"PO-123"}' \\
  --call \\
  --confirmation CALL_ONE_MCP_TOOL
\`\`\`

Allowlist entries default empty. A remote MCP result is recorded as an
invocation response, not as independent acceptance, delivery acceptance,
commercial commitment, or settlement.
