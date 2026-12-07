"""Tests for the deny-by-default live execution boundary."""
from agentz.core.execution_boundary import live_execution_boundary_denial
from agentz.core.modes import Mode


def test_live_modes_are_denied_without_isolated_broker():
    for mode in (Mode.AUTO, Mode.CONFIRM):
        reason = live_execution_boundary_denial(mode)
        assert reason is not None
        assert "capability broker" in reason


def test_dry_run_remains_available_without_live_capabilities():
    assert live_execution_boundary_denial(Mode.DRY_RUN) is None


def test_environment_cannot_bypass_live_boundary(monkeypatch):
    monkeypatch.setenv("AGENTZ_EXECUTION_BOUNDARY", "true")
    monkeypatch.setenv("AGENTZ_CAPABILITY_BROKER", "1")
    assert live_execution_boundary_denial(Mode.AUTO) is not None
