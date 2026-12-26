# AgentZ paid MCP/A2A review executor

**Status: code in PR; not deployed or connected to checkout.**

The offline reference state machine in `scripts/ci/agentz-self-service-250-flow.mjs`
remains unchanged. This FastAPI adapter is a separately testable component.

## Contract

`POST /agentz/paid-review/execute` accepts a short-lived HMAC-signed job
from AuthiChain. The signature binds order/job IDs, fixed service and offer
version, exact $250 USD amount, accepted-scope flag, paid status, expiry, and
MCP/A2A discovery URLs. It uses a dedicated `AUTHICHAIN_PAID_REVIEW_HMAC_SECRET`,
not the general AgentZ operator token.

AuthiChain must issue the envelope only after independently authenticating the
buyer, recording exact scope acceptance, and verifying Stripe settlement.
AgentZ verifies the issuer signature and fixed terms; it cannot prove upstream
identity or payment itself. Do not invoke with synthetic/manual payment claims.

## Initial safe execution slice

- MCP `initialize` and `tools/list`; A2A agent-card GET only.
- No customer tool invocation, writes, shell, arbitrary workflow IDs, credentials,
  redirects, non-HTTPS endpoints, query strings or non-443 ports.
- Short-lived HMAC, exact paid offer and accepted scope required.
- Single-use order claim in SQLite; private JSON evidence file with SHA-256.
- Result is classified as AgentZ-produced evidence, not independent appraisal,
  buyer acceptance, certification or proof of settlement.

This first slice is discovery only; active tool invocation and failure-mode
testing need a later reviewed tool allowlist and safe test fixtures.

## Runtime configuration

Configure via the existing host secret mechanism:
- `AUTHICHAIN_PAID_REVIEW_HMAC_SECRET`: separate shared HMAC key.
- `AGENTZ_PAID_REVIEW_STATE_DB`: durable private SQLite path.
- `AGENTZ_PAID_REVIEW_EVIDENCE_DIR`: durable private evidence directory.
- `AGENTZ_PAID_REVIEW_NETWORK_ISOLATED=true`: only after outbound firewall
  rules block loopback, private, link-local, metadata, private IPv6, redirects
  and DNS-rebinding paths. Application DNS checks alone are not an SSRF boundary.

DB and evidence storage must persist across restarts. Ephemeral container storage
is not acceptable. Do not set the isolation flag until the firewall is verified.

## Tests

```bash
python -m pytest agentz/tests/test_paid_review_executor.py -q
```

Synthetic tests do not prove identity, Stripe settlement, network isolation,
live MCP/A2A interoperability, independent appraisal, deployment or acceptance.

## $0 host path

The existing documented host path is the free named Cloudflare Tunnel. The
AgentZ host and connector must actually be online for
`https://agentz.authichain.com` to be reachable. Verify host, tunnel, Access
service-token path, persistent storage and secret binding before connecting the
AuthiChain Worker. Do not deploy paid Containers or enable paid Cloudflare services.
