"""Read-only ProtocolGuardian gate backed by the real protocol checks."""
from __future__ import annotations

from agentz.core.modes import ExecutionContext
from agentz.core.launch_state import LaunchStateMachine, LaunchStage


def run(ctx: ExecutionContext) -> str:
    """Evaluate actual protocol gates; never inject synthetic passing results."""
    ctx.step("ProtocolGuardian: running protocol gate checks")
    assessment = LaunchStateMachine().assess_stage(LaunchStage.PROTOCOL_READY)
    if ctx.verbose:
        print(f"  Protocol gates: {assessment.passed}/{assessment.total_gates} passed")
        for gate in assessment.gates:
            mark = "PASS" if gate.passed else "HOLD"
            print(f"  {mark}: {gate.id} — {gate.description}")
    if assessment.ready_to_advance:
        return f"PROTOCOL_GATE: PASSED — {assessment.passed}/{assessment.total_gates} real checks passed."
    return (
        f"PROTOCOL_GATE: HOLD — {assessment.passed}/{assessment.total_gates} checks passed. "
        f"Blocking: {', '.join(assessment.blocking_gates) or 'unknown'}"
    )
