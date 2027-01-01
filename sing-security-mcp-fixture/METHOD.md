# Method note: Interoperability Assurance Methodology v1.0.0 (proposed)

Status: **proposed by AuthiChain; not a standard, certification, endorsement, or security audit.** This note describes exactly what this package does, so a reviewer can test it against claims C1 to C4 in `CLAIMS-MAP.md`.

## Object of review

One synthetic Model Context Protocol (MCP) server, `fixture/server.mjs`, run over the stdio transport (newline-delimited JSON-RPC 2.0). It has four tools, two static records, no network, no filesystem access, no clock, no randomness, and no secrets. Only the `baseline` variant is under review; the other variants exist so the tests can show that change and missing evidence are detected.

## Capture procedure (`capture.mjs`)

1. Spawn `fixture/server.mjs` with the running Node binary, a fresh environment containing only `FIXTURE_VARIANT`, and piped stdio.
2. Send `initialize` requesting protocol version `2025-11-25` with client capabilities `{}`. Record the request, the response, and the SHA-256 of each in canonical form.
3. Send `notifications/initialized`.
4. Send `tools/list`. For each tool, record SHA-256 of the canonical tool object, its `inputSchema`, `outputSchema`, `annotations`, and description. The toolset fingerprint is the SHA-256 of the canonical, name-sorted list of `{name, toolSha256}`.
5. Run a fixed invocation plan of five `tools/call` requests: three expected successes, one expected tool error (unknown record id), and one call to a tool that declares a write scope the session was never granted (expected authorization denial). Record arguments, argument digest, expected and observed outcome, response digest, and a subset output-schema check where an `outputSchema` is declared.
6. Close stdin, wait for exit, record exit code and stderr size and digest.
7. Record the transcript: every line in both directions, in order, with the SHA-256 of its exact bytes and the parsed message.
8. Record the authorization boundary: transport, credentials supplied by the client (none), environment variable names passed to the server, whether the environment was inherited (no), scopes granted (none), tools that declare write or destructive behaviour, and observed denials.
9. Evaluate the checks below, derive `overall`, attach the limitations list, and write the manifest as canonical JSON bytes with no trailing newline.

## Canonical form and fingerprints

Canonical JSON: object keys sorted by UTF-16 code units, no insignificant whitespace, ECMAScript number and string serialization, i.e. the RFC 8785 (JCS) rules for the value types present. SHA-256 is computed over the UTF-8 bytes of that form. The manifest digest is the SHA-256 of the file bytes exactly as written.

The manifest contains no timestamps, host names, user names, absolute paths, or environment values. It binds itself to source by the SHA-256 of `fixture/server.mjs`, `capture.mjs`, and `lib/canonical.mjs`. The full Node version and platform are printed for the operator's notes but are not hashed; only the Node major version is in the manifest.

## Status vocabulary

| Status | Meaning |
| --- | --- |
| PASS | The evidence for this check was recorded and meets the stated condition. |
| FAIL | The evidence was recorded and contradicts the condition. |
| HOLD | The check cannot be completed by this capture; it needs something outside it (an independent operator, an attestation). |
| INCONCLUSIVE | Evidence is missing or cannot distinguish the outcomes; nothing is inferred. |
| NOT_APPLICABLE | The condition does not apply (for example, no outputSchema declared). Neutral. |

`overall`: FAIL if any check FAILs; else HOLD if any HOLD; else INCONCLUSIVE if any INCONCLUSIVE; else PASS. Missing evidence is never counted as PASS.

## Checks

| Id | Claim | Condition |
| --- | --- | --- |
| INIT-1 | C2 | A well-formed initialize result with serverInfo and capabilities was recorded. |
| VER-1 | C2 | protocolVersion present and supported by the client. Missing gives INCONCLUSIVE; unsupported gives FAIL. |
| TOOLS-1 | C2 | `tools/list` succeeded without `error` or `nextCursor` pagination, listing at least one tool with a non-empty string `name` and plain-object `inputSchema`, all fingerprinted. |
| INV-1 | C2 | Every planned invocation received a well-formed JSON-RPC 2.0 response (`result` or `error`, not both, with plain-object `result`, array `content`, and boolean `isError` if present). |
| INV-2 | C2 | Every observed outcome matched the fixed plan. |
| OUT-1 | C2 | structuredContent conforms to the declared outputSchema (subset check). |
| AUTH-1 | C2 | Derived from capture evidence: FAIL if static/dynamic network module imports are detected in source files, INCONCLUSIVE if initialize, tools/list, or well-formed invocation responses (including request 7) are incomplete, else PASS when the boundary is recorded. |
| AUTH-2 | C3 | Server-side enforcement of authorization. Always INCONCLUSIVE here: a refusal is server self-report. |
| ID-1 | C3 | Server identity bound to a published artifact. HOLD: serverInfo is self-asserted and nothing is signed. |
| PROC-1 | C2 | Server exited 0 with empty stderr, zero unsolicited messages, zero parse errors, and zero duplicate response IDs. |
| REPRO-1 | C1 | Independent reproduction. HOLD until an independent operator reproduces the manifest. |

The baseline manifest's `overall` is therefore **HOLD** by design: the capture shows what it could and could not establish.

## Offline preflight (`preflight.mjs`)

Starts no processes and makes no network calls. Checks required files, absence of network and dynamic-code patterns in fixture and capture code, server purity (no fs, child processes, clock, randomness), a secret and contact-data scan over every package file, manifest canonical form and keys, status vocabulary, no PASS overall while any check is unresolved, presence of limitations, source digests matching the files on disk, no host paths in the manifest, and the manifest SHA-256 matching `evidence/manifest.sha256`. `PREFLIGHT_OK` certifies nothing beyond those checks.

## Relation to existing AuthiChain material

This package reuses patterns already in this repository: the offline, fail-closed preflight style of `scripts/alliances/independent-evidence-preflight.mjs`, the HOLD/INCONCLUSIVE rule of `agentz/knowledge/MCP_PROTOCOL_GUIDANCE.md` ("Any missing item remains HOLD or INCONCLUSIVE; it must not be silently waived"), and the pinned-commit plus SHA-256 reproduction pattern of `docs/agent-adoption/INDEPENDENT_REPRODUCTION.md`. It does not import or depend on any of them.
