# MCP and A2A Interoperability Track

## Learning objectives

- Inspect MCP server and tool discovery.
- Read and validate tool input schemas.
- Perform harmless protocol invocations.
- Interpret A2A Agent Cards and JSON-RPC exchanges.
- Preserve enough evidence for independent reproduction.

## MCP workflow

1. Record the server origin and inspection time.
2. Retrieve the advertised server capabilities and tool list.
3. Inspect each tool's name, description, and input schema.
4. Compare the schema with the intended invocation.
5. Use a harmless read-only operation for initial compatibility testing.
6. Preserve the raw request, response, status, timing, and integrity digest.

## A2A workflow

1. Retrieve the Agent Card and record its raw bytes, HTTP status, and capture time.
2. Record the card's schema/version and declared interfaces.
3. Send only a harmless test message to an endpoint explicitly designated for testing.
4. Preserve the JSON-RPC request and response, matching request ID, status, timing, and hashes.
5. Document errors and protocol mismatches without silently normalizing them away.

## Evidence levels

A developer's local test is a self-test. A CI test is evidence about that CI environment. Independent verification requires an external verifier to reproduce the exchange outside the system owner's control and preserve its own evidence.

## Limitations

Discovery does not prove safe execution. A valid schema does not prove the remote implementation conforms. A successful response does not prove that an external side effect was completed correctly.
