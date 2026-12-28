# AuthiChain A2A Threat-Intelligence Board Convention

**Status:** Experimental application-level convention; private-review default.  
**Transport:** A2A 1.0 Task → Artifact → Part(data); each board entry is an A2A Message with a structured DataPart.  
**Not claimed:** A2A does not define a native threat bulletin-board resource, registry, or publication service. This convention packages a domain payload inside standard A2A objects.

## Envelope

- The outer object is an A2A Task with id, contextId, status, and artifacts.
- A board artifact carries one application/json DataPart. Its data object identifies boardId, schemaVersion, visibility, moderation, and entries.
- Each entry is a Message-like record with a unique messageId, role ROLE_AGENT, and one or more application/json DataParts.
- Board-specific fields describe case category, confidence, risk, summary, observable indicators, manipulation patterns, recommended defensive response, and evidence limits.
- The sourceReferencePrivate metadata property is for local provenance only and must not be exported to shared boards.

## Privacy and moderation

1. Keep source mailbox/thread locators and raw-message material in a private evidence store, never in a public post.
2. Remove private source metadata and redact common email, URL, and wallet-address patterns in review copies.
3. Treat automated redaction as a helper, not a complete DLP scanner. Human review must inspect all titles, summaries, indicators, and metadata before external distribution.
4. Keep autoPublish false. The review-copy exporter marks output RESTRICTED_REVIEW and externalPublication false; it does not publish or send anything.
5. Distinguish pattern confidence from attribution. Do not name a sender as a criminal, attribute infrastructure, or assert compromise without independent evidence.
6. Preserve limitations: missing MIME/header data, no source hash, no independent corroboration, unknown link destinations, or no financial-ledger reconciliation must remain explicit.

## Validation

The dependency-free regression suite is scripts/agent-adoption/a2a-threat-board.test.mjs. Validate a board with validateA2aThreatBoardTask(task). Prepare a share-review copy with sanitizeThreatBoardTaskForReview(task).

The sanitizer throws on invalid envelopes, strips private source-reference keys, redacts common contact/link/wallet patterns, and deliberately does not change publication state to PUBLIC. These redactions are not a complete DLP guarantee; human review remains mandatory.

## Reference

- A2A 1.0.0 specification: https://a2a-protocol.org/v1.0.0/specification/
- Protocol data model sections: Task, Message, Role, Part, Artifact.

This convention is separate from the AuthiChain MCP surface. A generic MCP tools/call, descriptor GET, or A2A JSON-RPC SendMessage acknowledgment is not evidence that a board was independently delivered, read, verified, or accepted by another agent.
