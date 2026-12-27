"""Tests for the deny-by-default live execution boundary."""
import pytest
from agentz.core.execution_boundary import live_execution_boundary_denial
from agentz.core.modes import Mode


def test_every_mode_is_denied_without_isolated_broker():
    for mode in (Mode.DRY_RUN, Mode.AUTO, Mode.CONFIRM):
        reason = live_execution_boundary_denial(mode)
        assert reason is not None
        assert "capability broker" in reason


def test_environment_cannot_bypass_live_boundary(monkeypatch):
    monkeypatch.setenv("AGENTZ_EXECUTION_BOUNDARY", "true")
    monkeypatch.setenv("AGENTZ_CAPABILITY_BROKER", "1")
    assert live_execution_boundary_denial(Mode.AUTO) is not None


@pytest.mark.parametrize("mode", [Mode.DRY_RUN, Mode.CONFIRM, Mode.AUTO])
def test_valid_owner_authority_still_cannot_dispatch_uncontained_handler(
    monkeypatch, tmp_path, mode
):
    from types import SimpleNamespace
    from unittest.mock import Mock
    from agentz.core import delegation, runner

    wf = runner.Workflow(id="fixture", title="Fixture", priority="low",
        blocks_revenue=False, handler="handlers.fixture", type="internal",
        estimated_minutes=1)
    monkeypatch.setattr(runner, "live_dispatch_denial", lambda *args: None)
    monkeypatch.setattr(delegation, "execution_authority_denial", lambda *args: None)
    handler = Mock()
    monkeypatch.setattr(runner.importlib, "import_module",
                        lambda *args: SimpleNamespace(run=handler))

    result = runner.execute(wf, mode, audit_log_path=tmp_path / "audit")
    assert result.status == "blocked"
    assert "capability broker" in result.notes
    handler.assert_not_called()
