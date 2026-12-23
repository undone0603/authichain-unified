# SI-RB executable controlled study package

**Status: protocol and tooling draft. No human-level or superhuman capability result is established.**

## Package contents

- `PREREGISTRATION.md`: fields and design rules to freeze before any scored run.
- `task-specifications.json`: task blueprint schema; currently intentionally empty and unfrozen.
- `preregistration.example.json`: illustrative configuration; placeholders must be replaced.
- `TRIAL_INSTRUCTIONS.md`: human and system execution procedures.
- `SCORING_AND_ADJUDICATION.md`: blinded scoring and dispute handling.
- `analyze.py`: deterministic participant-level bootstrap analysis, Python 3.10+ standard library only.
- `evidence-manifest.schema.json`: JSON Schema for artifact inventory.
- `independent-gates.example.json`: all-false reviewer gate template.
- `INDEPENDENT_REPRODUCTION.md`: independent operator procedure.
- `REPORT_TEMPLATE.md`: bounded claim/report template.

## Before any trial

1. Complete the preregistration and power analysis.
2. Freeze and hash task forms, system identity, rubric, analysis code and preregistration in an immutable commit.
3. Obtain the required human consent/ethics approvals and define participant privacy controls.
4. Recruit qualified human participants and prepare independent system runs.
5. Create the actual trial CSV using the exact header in `trials.example.csv`; replace examples, do not include sample rows in real analysis.
6. The CSV unit is one task result per participant or independent system run. Score invalid/timeout/refusal cases using the preregistered rule; never drop them silently.

## Analyze

```sh
python3 benchmarks/si-rb/study/analyze.py \
  --data trials.csv \
  --prereg preregistration.json \
  --gates independent-gates.json \
  --out analysis.json
```

The preregistration must have status `FROZEN` or `REGISTERED`, real SHA-256 hashes and a full commit SHA. The gate file must be completed by an independent reviewer after inspecting evidence. The script exits nonzero when required gates are not accepted or data are inadequate.

## Important statistical limitation

The script uses independent-group participant/run-level bootstrap intervals. It is a transparent starter analysis, not a complete substitute for a domain-specific prospective power analysis, stratified/clustered design, or independent statistical review. The preregistered sampling design must justify this estimator. If tasks are paired or clustered in ways not captured by participant-level aggregation, extend the analysis before registration and freeze the revised code.

No task data, participant data, trial outputs, or independent gate acceptances are included in this source package.
