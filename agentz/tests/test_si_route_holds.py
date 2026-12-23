from __future__ import annotations

import ast
from pathlib import Path

import pytest
from fastapi import HTTPException

from agentz.api.main import require_remote_si_broker


EXPECTED_HELD_POST_ROUTES = {
    "/products",
    "/scan",
    "/redeem",
    "/credentials/{key}",
    "/agentz/notary",
    "/agentz/github/dispatch-protected",
    "/agentz/github/dispatch-arm64-evidence",
    "/agentz/github/code-proposal",
    "/agentz/github/draft-pr",
    "/gifts/intents",
    "/gifts/intents/{intent_id}/returnability-review",
    "/gifts/intents/{intent_id}/approve",
    "/gifts/mandate",
    "/gifts/intents/{intent_id}/authorize-under-mandate",
    "/gifts/intents/{intent_id}/purchase",
    "/gifts/budget-builder",
    "/gifts/budget-builder/disable",
    "/gifts/budget/credit-settlement",
    "/gifts/intents/{intent_id}/authorize-from-earned-budget",
}


def _route_path(node: ast.FunctionDef) -> str | None:
    for decorator in node.decorator_list:
        if not isinstance(decorator, ast.Call) or not isinstance(decorator.func, ast.Attribute):
            continue
        if decorator.func.attr not in {"post", "put", "patch", "delete"}:
            continue
        if decorator.args and isinstance(decorator.args[0], ast.Constant):
            return decorator.args[0].value
    return None


def _has_remote_hold(node: ast.FunctionDef) -> bool:
    for decorator in node.decorator_list:
        if not isinstance(decorator, ast.Call):
            continue
        for keyword in decorator.keywords:
            if keyword.arg == "dependencies" and any(
                isinstance(child, ast.Name) and child.id == "require_remote_si_broker"
                for child in ast.walk(keyword.value)
            ):
                return True
    return False


def test_remote_broker_hold_remains_fail_closed():
    with pytest.raises(HTTPException) as caught:
        require_remote_si_broker()
    assert caught.value.status_code == 503
    assert "no action was executed" in str(caught.value.detail)


def test_every_current_direct_post_side_effect_route_keeps_its_remote_broker_hold():
    source = Path(__file__).resolve().parents[1] / "api" / "main.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    held = {
        _route_path(node)
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and _route_path(node) and _has_remote_hold(node)
    }
    assert held == EXPECTED_HELD_POST_ROUTES
    assert len(held) == 19
