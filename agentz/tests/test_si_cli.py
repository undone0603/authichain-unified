from __future__ import annotations

import json

from agentz.cli import main
from agentz.core.architect import ArchitectAgent
from agentz.core.si_reasoner import ReasoningPlan


def plan(status="READY_FOR_AUTHICHAIN_APPRAISAL"):
    return ReasoningPlan(
        plan_digest="sha256:" + "a" * 64,
        objective="test objective",
        assumptions=(),
        unknowns=(),
        steps=(),
        claims=(),
        gate_status=status,
        gate_reasons=(),
    )


def test_si_plan_cli_uses_architect_local_plan_path(monkeypatch, capsys):
    seen = {}

    def fake(self, objective, *, context=None, evidence=None):
        seen.update({"objective": objective, "context": context, "evidence": evidence})
        return plan()

    monkeypatch.setattr(ArchitectAgent, "generate_si_plan", fake)
    assert main(["si-plan", "test objective"]) == 0
    output = json.loads(capsys.readouterr().out)
    assert output["gate_status"] == "READY_FOR_AUTHICHAIN_APPRAISAL"
    assert seen == {"objective": "test objective", "context": {}, "evidence": []}


def test_si_plan_cli_rejects_non_array_evidence_file(tmp_path, capsys):
    evidence_file = tmp_path / "evidence.json"
    evidence_file.write_text(json.dumps({"not": "an array"}), encoding="utf-8")
    assert main(["si-plan", "test objective", "--evidence-file", str(evidence_file)]) == 2
    output = json.loads(capsys.readouterr().out)
    assert output["gate_status"] == "HOLD"


def test_si_plan_cli_returns_distinct_exit_for_indeterminate(monkeypatch, capsys):
    monkeypatch.setattr(ArchitectAgent, "generate_si_plan", lambda *a, **k: plan("INDETERMINATE"))
    assert main(["si-plan", "test objective"]) == 3
    assert json.loads(capsys.readouterr().out)["gate_status"] == "INDETERMINATE"
