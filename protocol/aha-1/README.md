# AHA-1 offline conformance harness

This directory contains an experimental, dependency-free Node.js reference harness for selected AHA-1 v0.1 primitives.

Run locally with Node.js 22 or newer:

\`\`\`sh
node --test protocol/aha-1/index.test.mjs
\`\`\`

The harness exercises Ed25519 challenge-response, deterministic capability digests, two-party agreement signatures, scoped grant checks, delegation attenuation, revocation, signed execution records, and independent-verifier separation.

## Explicit limitations

- This is a single-process reference harness, not two separately controlled implementations.
- It uses in-memory test identities and revocation sets; it is not a production identity, key custody, or revocation service.
- Capability inputs are supplied fixtures; it does not connect to a live MCP or A2A endpoint.
- The canonicalizer intentionally accepts only safe-integer JSON numbers. It is not a general RFC 8785 implementation for arbitrary JSON number values.
- Fulfillment evidence is represented by test records; it does not establish real-world delivery or payment settlement.
- No production routes, credentials, wallets, deployments, or AgentZ authority are touched.

Passing these tests is local implementation evidence only. It does not satisfy AHA-1 gates G1, G7, or G8.
