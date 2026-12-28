# Reproducible Laboratories — All 15 Practical Scenarios (`$0`, Isolated)

Every lab runs locally with free runtimes (**Node.js 22+ / Python 3.11+**) and synthetic fixtures. Local runs are **self-tests** (`independent_verification: false`), not independent third-party audits.

| Lab | Scenarios Covered | Verified Command | Observed Baseline |
|---|---|---|---|
| [LAB-01](LAB-01-protocol-signed-tampered-attestation-revocation.md) | #1 Signed record, #2 Tamper detection, #4 Attestation, #5 Revocation & expiry | `npx vitest run protocol/verifier.test.mjs protocol/jws.test.mjs protocol/draft-record.test.mjs` | `34/34 PASS` |
| [LAB-02](LAB-02-gs1-resolution-vs-verification.md) | #3 Identifier resolution vs verification | `node --experimental-strip-types workers/gs1-resolver/src/{gs1,clone}.test.ts` | `17/17 PASS` |
| [LAB-03](LAB-03-mcp-discovery-schema-and-safe-invocation.md) | #6 MCP discovery, #7 Tool schema inspection, #8 Safe tool invocation | Read-only `server.json`, `mcp/manifest.json`, `authichain.com/mcp` | Read-only |
| [LAB-04](LAB-04-a2a-card-and-messaging-verification.md) | #9 A2A Agent Card inspection, #10 A2A messaging verification | `python -m pytest -q agentz/tests/test_a2a_client.py agentz/tests/test_a2a_evidence.py` | Part of `27/27 PASS` |
| [LAB-05](LAB-05-agentz-workflow-authorization-and-leases.md) | #11 AgentZ workflow authorization & leases | `node --test agentz/cloudflare-mcp/scheduler-recovery.test.mjs` | `8/8 PASS` |
| [LAB-06](LAB-06-gift-concierge-research-and-owner-boundaries.md) | #12 Gift Concierge research, #13 Owner approval boundaries | `python -m pytest -v scripts/verification/test_gift_concierge_verifier.py agentz/tests/test_gift_concierge.py agentz/tests/test_gift_concierge_api.py` | `26/26 PASS` |
| [LAB-07](LAB-07-sha256-evidence-x402-and-ci-release-gate.md) | #14 SHA-256 evidence, #15 CI/release gate + x402 reconciliation | `validate_training_ecosystem.py`, `verify-release-evidence.mjs`, `x402-inbound-receipts.test.mjs` | `13/13 PASS` + pos `0` / neg `1` |
