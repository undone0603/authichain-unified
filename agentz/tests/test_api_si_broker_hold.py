"""Direct FastAPI side effects stay closed until remote SI broker dispatch exists."""

import pytest
from fastapi import HTTPException

from agentz.api.main import app, require_remote_si_broker


def test_unbrokered_side_effect_dependency_returns_hold():
    with pytest.raises(HTTPException) as exc:
        require_remote_si_broker()
    assert exc.value.status_code == 503
    assert "SI broker HOLD" in exc.value.detail
    assert "no action was executed" in exc.value.detail


@pytest.mark.parametrize(
    "path",
    [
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
    ],
)
def test_direct_side_effect_routes_require_remote_si_broker_hold(path):
    routes = [route for route in app.routes if getattr(route, "path", None) == path]
    assert routes, f"route not registered: {path}"
    for route in routes:
        dependencies = getattr(getattr(route, "dependant", None), "dependencies", [])
        assert any(dep.call is require_remote_si_broker for dep in dependencies), (
            f"{path} does not fail closed before its handler"
        )
