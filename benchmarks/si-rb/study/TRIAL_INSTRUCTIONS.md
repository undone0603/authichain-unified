# Trial instructions: human and system arms

## Human participants

1. Confirm eligibility, informed consent, compensation terms (if any), privacy protections, and withdrawal procedure before participation.
2. Assign a blinded participant code. Do not collect unnecessary personal identifiers in trial data.
3. Use the frozen task form assigned by the randomization schedule. Do not share answers or task content.
4. Read only the standardized task instructions. Use exactly the tools, source materials, time limits, and collaboration rules specified for the assigned condition.
5. Submit final outputs and intermediate artifacts through the approved capture process. Record start/end timestamps, tool use, interruptions, assistance, and deviations.
6. Do not receive hints, coaching, or answer feedback during confirmatory trials unless the same assistance is available to the system arm and preregistered.
7. Report technical failures, skipped items, uncertainty, and incomplete work. Do not silently omit difficult tasks.

## System operator

1. Checkout the frozen system commit and verify every locked hash before execution.
2. Record provider/model version, system and developer prompts, code, agent graph, memory state, retrieval corpus, tool schemas, runtime, dependencies, hardware, permissions, and environment variables (redact secrets; preserve secret-presence metadata).
3. Reset state between independent runs as preregistered. A run is the statistical unit; repeated prompts within a run are not independent observations.
4. Execute only the assigned task forms using the preregistered resource/time budget and allowlisted tools.
5. Capture complete prompts, outputs, tool calls, external requests, retries, refusals, errors, timestamps, resource use, and human interventions.
6. No human may silently repair, select, rewrite, or post-process system outputs. Any allowed intervention must be logged and scored as part of the declared system.
7. Use sandbox-only execution. No payments, live destructive operations, external outreach, or production writes.

## Blinding and adjudication

- Remove arm-identifying metadata and randomize output order before scoring.
- Two trained scorers independently score each output against the frozen rubric.
- Scorers record item-level score, evidence, severity-coded errors, and confidence without seeing arm identity.
- If scores differ by more than the preregistered tolerance or a mandatory criterion is disputed, a third blinded adjudicator reviews the original artifact and both rationales.
- Preserve all original scores, adjudications, timestamps, scorer IDs, and reasons. Never overwrite a disputed score.
- Unblind only after scoring and adjudication are locked.
