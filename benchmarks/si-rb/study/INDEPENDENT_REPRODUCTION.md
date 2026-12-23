# Independent reproduction and evidence handling

## Freeze and run

1. Obtain the exact 40-character commit and verify the published commit signature/identity where available.
2. Review the preregistration, task blueprint, system manifest, analysis script and rubric before running trials.
3. Verify all locked SHA-256 values. Do not silently repair mismatches.
4. Use an environment controlled by the reproducing operator. Record OS, architecture, runtime, UTC, hardware, dependencies, model/provider version and all configuration.
5. Recruit and consent the human cohort under the preregistered ethics/privacy procedure. The independent operator must not be the developer or a person whose affiliation/conflict compromises independence.
6. Generate task forms from the frozen blueprint and seed. Keep held-out answer keys inaccessible to system developers until scoring is locked.
7. Run both arms under the registered conditions. Preserve all raw artifacts, including failures and deviations.
8. Blind, score and adjudicate outputs. Lock scores before unblinding.
9. Run the exact analysis command in the preregistration. Preserve stdout, stderr, exit code and output JSON.
10. Submit the evidence manifest, complete artifact inventory, deviations, operator identity/affiliation/conflicts, and a signed reviewer appraisal.

## Evidence classes

Keep these distinct: protocol fixture/synthetic demo; developer-run execution; independent operator reproduction; independent statistical/reviewer appraisal; external acceptance. A checksum proves byte integrity, not origin, truth, identity, or independence.

## Gate attestations

`independent-gates.json` is a reviewer-controlled record, not a developer-editable checkbox. Every true value must cite an evidence artifact and reviewer rationale. The analysis script refuses E3–E5 if any mandatory gate is absent, false, or lacks distinct operator/reviewer identities. E5 additionally requires held-out transfer and multi-domain independent replication.

Never publish participant identifiers, private prompts, credentials, confidential source materials or personal data. Publish redacted copies with a separate redaction log; preserve originals securely under the approved protocol.
