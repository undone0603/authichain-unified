# SI-RB free smoke profile (harness control only)

This profile validates the deterministic scoring and evidence-hash pipeline. It uses a known-control response bundle and **does not run or evaluate a model**. A PASS here is not a SuperIntelligence result and is not independent reproduction.

Requirements: Node.js 20+; no packages, API keys, network access, paid services, or hosted infrastructure.

Run from this directory:

    node run.mjs

Expected result: 3/3 fixture controls PASS. To score another response bundle:

    node run.mjs --responses ./my-responses.json --out ./result.json

The response file must contain a responses array of objects with task_id and response. Missing task responses are NOT_TESTED; duplicate IDs and unknown IDs invalidate the run. Exact-normalized scoring applies Unicode NFKC normalization, trim, whitespace folding, and lowercase comparison.

The runner prints SHA-256 hashes of the exact fixture and response file bytes. Preserve the files and output together. This profile is only a smoke test for the harness; real SI evaluation requires preregistered, held-out, diverse tasks, human reference comparisons, system identity, uncertainty analysis, and independent reproduction as specified in the SI-RB protocol.


## SI-RB protocol evidence capture

For raw MCP/A2A transport capture, schema fingerprints, A2A SendMessage execution, and independent reproduction, see [PROTOCOL_EVIDENCE_AND_INDEPENDENT_REPRODUCTION.md](../PROTOCOL_EVIDENCE_AND_INDEPENDENT_REPRODUCTION.md).

The smoke profile above is only a deterministic harness control. It is not a model evaluation. The protocol capture is a separate interoperability evidence profile and must not be presented as a SuperIntelligence capability score.
