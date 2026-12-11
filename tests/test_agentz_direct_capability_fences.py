"""Regression tests for direct AgentZ capability paths.

These checks exercise local fail-closed behavior only. They do not contact
external services, launch CI, or touch a production runtime.
"""
from __future__ import annotations

import asyncio
from pathlib import Path
from unittest.mock import Mock

import pytest

from agentz.core import browser, closer, workflow_engine
from agentz.core.modes import ExecutionContext, Mode
from agentz.core.stripe import create_stripe_payment_link


@pytest.mark.parametrize("mode", [Mode.DRY_RUN, Mode.CONFIRM, Mode.AUTO])
def test_gated_step_refuses_before_evaluating_action(mode):
    ctx = ExecutionContext(mode=mode, workflow_id="direct_gate_test", verbose=False)
    action = Mock()
    executor = Mock()

    with pytest.raises(PermissionError, match="capability broker"):
        ctx.gated_step("must not execute", executor, action)

    action.assert_not_called()


@pytest.mark.parametrize("mode", [Mode.CONFIRM, Mode.AUTO])
def test_execution_context_managed_action_refuses_before_call(mode, monkeypatch):
    ctx = ExecutionContext(mode=mode, workflow_id="direct_step_test", verbose=False)
    action = Mock()
    monkeypatch.setattr("builtins.input", lambda _prompt: "y")

    with pytest.raises(PermissionError, match="capability broker"):
        ctx.step("must not execute", action)

    action.assert_not_called()


def test_dry_run_step_never_invokes_managed_action():
    ctx = ExecutionContext(mode=Mode.DRY_RUN, workflow_id="direct_step_test", verbose=False)
    action = Mock()

    assert ctx.step("describe only", action) is None
    action.assert_not_called()


def test_workflow_engine_refuses_callable_before_state_write_or_invocation(tmp_path, monkeypatch):
    monkeypatch.setattr(workflow_engine, "STATE_DIR", tmp_path)
    engine = workflow_engine.WorkflowEngine("direct_engine_test", run_id="case-1")
    callable_step = Mock()

    with pytest.raises(PermissionError, match="capability broker"):
        engine.execute_step("dangerous", callable_step)

    callable_step.assert_not_called()
    assert list(tmp_path.iterdir()) == []


def test_browser_task_refuses_before_loading_browser_runtime():
    ctx = ExecutionContext(mode=Mode.AUTO, workflow_id="browser_direct_test", verbose=False)

    with pytest.raises(PermissionError, match="capability broker"):
        asyncio.run(browser.run_browser_task("do not navigate", ctx))


def test_browser_healing_entrypoint_refuses_before_agent_run():
    agent = Mock()
    ctx = ExecutionContext(mode=Mode.AUTO, workflow_id="browser_heal_test", verbose=False)

    with pytest.raises(PermissionError, match="capability broker"):
        asyncio.run(browser.run_with_healing(agent, ctx))

    agent.run.assert_not_called()


def test_direct_stripe_helper_refuses_before_credentials_or_network(monkeypatch):
    from agentz.core import credentials, stripe

    credential_read = Mock(side_effect=AssertionError("credential read must not occur"))
    http_get = Mock(side_effect=AssertionError("HTTP GET must not occur"))
    http_post = Mock(side_effect=AssertionError("HTTP POST must not occur"))
    monkeypatch.setattr(credentials, "get", credential_read)
    monkeypatch.setattr(stripe.httpx, "get", http_get)
    monkeypatch.setattr(stripe.httpx, "post", http_post)

    with pytest.raises(PermissionError, match="capability broker"):
        asyncio.run(create_stripe_payment_link(2500))

    credential_read.assert_not_called()
    http_get.assert_not_called()
    http_post.assert_not_called()


def test_direct_closing_package_refuses_before_stripe_or_docusign(monkeypatch, tmp_path):
    stripe_call = Mock(side_effect=AssertionError("Stripe helper must not be called"))
    docusign_call = Mock(side_effect=AssertionError("DocuSign helper must not be called"))
    monkeypatch.setattr(closer, "create_stripe_payment_link", stripe_call)
    monkeypatch.setattr(closer, "create_envelope_from_markdown", docusign_call)

    agreement = tmp_path / "agreement.md"
    agreement.write_text("recipient: buyer@example.com\n", encoding="utf-8")

    with pytest.raises(PermissionError, match="capability broker"):
        asyncio.run(closer.send_closing_package(
            supabase=None,
            deal_data={"id": "fixture", "name": "Fixture"},
            agreement_path=str(agreement),
        ))

    stripe_call.assert_not_called()
    docusign_call.assert_not_called()


def test_direct_core_services_do_not_import_workflow_handlers():
    root = Path(__file__).resolve().parents[1] / "agentz" / "core"
    offenders = []
    for path in root.rglob("*.py"):
        source = path.read_text(encoding="utf-8")
        if "from agentz.workflows.handlers" in source or "import agentz.workflows.handlers" in source:
            offenders.append(str(path.relative_to(root.parents[1])))
    assert offenders == []


def test_shared_registry_runner_is_the_only_dynamic_agentz_handler_import():
    root = Path(__file__).resolve().parents[1] / "agentz"
    offenders = []
    for path in root.rglob("*.py"):
        if any(part in {"tests", "__pycache__"} for part in path.parts):
            continue
        source = path.read_text(encoding="utf-8")
        has_dynamic_loader = (
            "spec_from_file_location(" in source
            or "import_module(" in source and "agentz.workflows." in source
        )
        if has_dynamic_loader and path.relative_to(root).as_posix() != "core/runner.py":
            offenders.append(str(path.relative_to(root)))
    assert offenders == []


def test_api_and_cli_route_registry_execution_through_shared_runner():
    root = Path(__file__).resolve().parents[1]
    api = (root / "agentz/api/main.py").read_text(encoding="utf-8")
    cli = (root / "agentz/cli.py").read_text(encoding="utf-8")

    assert "from agentz.core.runner import load_registry, execute" in api
    assert "result = execute(wf, m, verbose=False, parameters=body)" in api
    assert "from agentz.core.runner import (" in cli
    assert "res = execute(wf, mode, verbose=verbose)" in cli

@pytest.mark.parametrize("mode", [Mode.DRY_RUN, Mode.CONFIRM, Mode.AUTO])
def test_checkpoint_save_is_denied_before_directory_creation(tmp_path, monkeypatch, mode):
    checkpoint_dir = tmp_path / "checkpoints"
    monkeypatch.setattr("agentz.core.modes.CHECKPOINT_DIR", checkpoint_dir)
    ctx = ExecutionContext(mode=mode, workflow_id="checkpoint_save_test", verbose=False)

    with pytest.raises(PermissionError, match="capability broker"):
        ctx.save_state({"fixture": "must not persist"})

    assert not checkpoint_dir.exists()


@pytest.mark.parametrize("mode", [Mode.DRY_RUN, Mode.CONFIRM, Mode.AUTO])
def test_checkpoint_clear_is_denied_before_deletion(tmp_path, monkeypatch, mode):
    checkpoint_dir = tmp_path / "checkpoints"
    checkpoint_dir.mkdir()
    checkpoint = checkpoint_dir / "checkpoint_clear_test.json"
    checkpoint.write_text("preserve", encoding="utf-8")
    monkeypatch.setattr("agentz.core.modes.CHECKPOINT_DIR", checkpoint_dir)
    ctx = ExecutionContext(mode=mode, workflow_id="checkpoint_clear_test", verbose=False)

    with pytest.raises(PermissionError, match="capability broker"):
        ctx.clear_state()

    assert checkpoint.read_text(encoding="utf-8") == "preserve"


def test_live_openclaw_cli_dispatch_is_denied_before_client_initialization(monkeypatch, capsys):
    import sys
    import types
    from agentz.cli import main

    class ForbiddenClient:
        def __init__(self):
            pytest.fail("OpenClaw client must not be initialized for a live command")

    module = types.ModuleType("agentz.integrations.openclaw")
    module.OpenClawClient = ForbiddenClient
    module.status_summary = lambda *_: {}
    monkeypatch.setitem(sys.modules, "agentz.integrations.openclaw", module)

    assert main(["openclaw", "notify", "fixture", "--send"]) == 2
    assert "isolated capability broker" in capsys.readouterr().err
    assert main(["openclaw", "command", "run"]) == 2
    assert "isolated capability broker" in capsys.readouterr().err


def test_api_mutating_methods_are_denied_before_route_dispatch():
    from fastapi.testclient import TestClient
    from agentz.api.main import app

    client = TestClient(app)
    for method in ("POST", "PUT", "PATCH", "DELETE"):
        response = client.request(method, "/agentz/github/dispatch-protected", json={})
        assert response.status_code == 503, (method, response.text)
        assert response.json()["error"] == "agentz_execution_held"

    # Cover representative write, workflow, browser, credential, CI and code-write routes.
    paths = (
        "/products",
        "/workflows/probe/run",
        "/agentz/browser/navigate",
        "/agentz/github/dispatch-arm64-evidence",
        "/agentz/github/draft-pr",
        "/credentials/linkedin_session",
    )
    for path in paths:
        response = client.post(path, json={})
        assert response.status_code == 503, (path, response.text)

    health = client.get("/health")
    assert health.status_code == 200
