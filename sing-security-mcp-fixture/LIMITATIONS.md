# Limitations

These are the limits AuthiChain states for this package. Claim C4 asks whether they are sufficient; a counterexample, a case where the method claims more than these limits allow, is the most useful finding. The same list, by id, is embedded in `evidence/manifest.json` under `limitations`.

| Id | Limitation | Effect on what the manifest can show |
| --- | --- | --- |
| L-01 | Synthetic fixture only. | Says nothing about any production MCP server, AuthiChain's hosted endpoints, or customer systems. |
| L-02 | Handshake-era lifecycle only (initialize, then notifications/initialized), negotiated at 2025-11-25. | The stateless 2026-07-28 era (per-request protocol metadata, `server/discover`) is not exercised; results do not transfer to it. |
| L-03 | stdio transport only. | Streamable HTTP, sessions, origin checks, and OAuth-based MCP authorization are not exercised. |
| L-04 | Authorization boundary = what the client supplied plus what the server reported. | The write-tool refusal is server self-report. It cannot distinguish an enforced control from a cosmetic error message, so AUTH-2 is INCONCLUSIVE. |
| L-05 | serverInfo is self-asserted. | Evidence is bound to local source-file digests, not to a signed build, attestation, or transparency log, so ID-1 is HOLD. A modified Node binary or loader could change behaviour without changing the digests. |
| L-06 | The manifest cannot contain the Git commit that contains it. | The commit binding is indirect: the expected SHA-256 is published at the pinned commit and the manifest carries source digests. |
| L-07 | Canonicalization follows RFC 8785 rules for the value types present. | Not run against an external JCS conformance suite; non-ASCII keys, floats, and very large integers are not exercised. |
| L-08 | Output-schema check is a subset check. | Checks type, required, additionalProperties, and primitive property types only; not a full JSON Schema validator. Input schemas are fingerprinted, not validated. |
| L-09 | Determinism verified on Node.js v22.24.0, Linux (arm64) only. | Other Node versions or platforms may differ. A CRLF checkout changes source digests; `.gitattributes` forces LF, but a tool that ignores it will produce a different manifest. |
| L-10 | No-network is checked statically, not enforced. | The preflight greps for network modules and dynamic code; capture does not run inside an OS sandbox or network namespace. |
| L-11 | Self-run determinism is not independent reproduction. | Claim C1 stays HOLD (REPRO-1) until an independent operator reproduces the manifest. |
| L-12 | Fixed, small request plan. | Five invocations, one negative case and one authorization case. No fuzzing, concurrency, cancellation, progress, resources, prompts, sampling, or elicitation. |
| L-13 | The capture client and the fixture are written by the same party. | Both could share a misreading of the MCP specification; agreement between them is not conformance evidence. |
| L-14 | SHA-256 detects change; it does not authenticate origin. | Anyone can recompute the same digest. Nothing in the package is signed. |
| L-15 | Tool answers are not checked for semantic correctness. | INV-2 compares outcome type and OUT-1 checks subset output schema only (for example, an arithmetic tool returning an incorrect integer sum still passes). |

## Out of scope

Security audit, penetration or destructive testing, certification, endorsement, any guarantee of a security outcome, production credentials, customer data, and live systems.
