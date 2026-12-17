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
