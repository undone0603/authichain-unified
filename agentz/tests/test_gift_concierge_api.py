"""API authorization and fail-closed tests for AgentZ gift workflows."""
from __future__ import annotations

import pytest
from datetime import datetime, timedelta, timezone
from fastapi.testclient import TestClient

from agentz.api import main as api
from agentz.core import credentials as creds
from agentz.core.gift_concierge import _sha256


@pytest.fixture(autouse=True)
def gift_environment(monkeypatch, tmp_path):
    monkeypatch.setattr(creds, "_loaded", True)
    for key in ("AGENT_SECRET", "AGENT_SECRET_RUN", "AGENT_SECRET_READ", "AGENT_SECRET_GIFT_OWNER"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("AGENTZ_GIFT_DB", str(tmp_path / "gift.sqlite3"))


@pytest.fixture
def client():
    return TestClient(api.app)


def bearer(value):
    return {"Authorization": f"Bearer {value}"}


def test_owner_token_is_separate_from_general_agent_secret(monkeypatch, client):
    monkeypatch.setenv("AGENT_SECRET", "general-agent-token")
    response = client.get("/gifts/mandate", headers=bearer("general-agent-token"))
    assert response.status_code == 503

    monkeypatch.setenv("AGENT_SECRET_GIFT_OWNER", "gift-owner-only-token")
    assert client.get("/gifts/mandate", headers=bearer("general-agent-token")).status_code == 401
    assert client.get("/gifts/mandate", headers=bearer("gift-owner-only-token")).status_code == 200


def test_research_is_run_scoped_and_only_public_browser_is_used(monkeypatch, client):
    monkeypatch.setattr(api, "AGENTZ_RUNTIME_HOLD", False)
    monkeypatch.setenv("AGENT_SECRET_RUN", "agent-run-token")
    observed = {}

    def fake_navigate(url):
        observed["url"] = url
        return {"snapshot": "synthetic public search results", "trusted": False}

    monkeypatch.setattr("agentz.core.public_navigation.navigate_public", fake_navigate)
    response = client.post(
        "/gifts/research",
        headers=bearer("agent-run-token"),
        json={"occasion": "birthday", "interests": ["books"], "budget_usd": "50"},
    )
    assert response.status_code == 200
    assert response.json()["purchase_enabled"] is False
    assert "duckduckgo.com" in observed["url"]
    assert "synthetic public search results" in response.json()["snapshot"]


def test_owner_returnability_review_and_exact_approval_are_required(monkeypatch, client):
    monkeypatch.setattr(api, "AGENTZ_RUNTIME_HOLD", False)
    monkeypatch.setenv("AGENT_SECRET_RUN", "agent-run-token")
    monkeypatch.setenv("AGENT_SECRET_GIFT_OWNER", "gift-owner-only-token")
    product = "<h1>Sample gift</h1><p>Product source snapshot.</p>"
    policy = "<h1>Returns</h1><p>Full refund of all paid amounts. Free returns. No fee. Not final sale. 30 days.</p>"
    response = client.post(
        "/gifts/intents",
        headers=bearer("agent-run-token"),
        json={
            "title": "Sample gift",
            "product_url": "https://shop.example/item",
            "product_snapshot": product,
            "product_snapshot_sha256": _sha256(product),
            "item_price_usd": "8.00",
            "shipping_usd": "1.00",
            "tax_usd": "0.72",
            "return_policy_url": "https://shop.example/returns",
            "return_policy_snapshot": policy,
            "return_policy_sha256": _sha256(policy),
        },
    )
    assert response.status_code == 200
    intent_id = response.json()["intent_id"]

    wrong_owner = client.post(
        f"/gifts/intents/{intent_id}/returnability-review",
        headers=bearer("agent-run-token"),
        json={
            "policy_sha256": _sha256(policy),
            "full_total_refund": True,
            "free_return_shipping": True,
            "no_restocking_fee": True,
            "no_final_sale": True,
            "return_window_days": 30,
        },
    )
    assert wrong_owner.status_code == 401

    reviewed = client.post(
        f"/gifts/intents/{intent_id}/returnability-review",
        headers=bearer("gift-owner-only-token"),
        json={
            "policy_sha256": _sha256(policy),
            "full_total_refund": True,
            "free_return_shipping": True,
            "no_restocking_fee": True,
            "no_final_sale": True,
            "return_window_days": 30,
        },
    )
    assert reviewed.status_code == 200
    assert reviewed.json()["returnability_state"] == "approved"

    mismatch = client.post(
        f"/gifts/intents/{intent_id}/approve",
        headers=bearer("gift-owner-only-token"),
        json={"approved_total_usd": "9.71"},
    )
    assert mismatch.status_code == 403

    approved = client.post(
        f"/gifts/intents/{intent_id}/approve",
        headers=bearer("gift-owner-only-token"),
        json={"approved_total_usd": "9.72"},
    )
    assert approved.status_code == 200
    assert approved.json()["approved_total_usd"] == "9.72"

    purchase = client.post(
        f"/gifts/intents/{intent_id}/purchase",
        headers=bearer("agent-run-token"),
    )
    assert purchase.status_code == 503
    assert "no approved tokenized checkout adapter" in purchase.json()["detail"]


def test_earned_budget_policy_is_owner_only_and_requires_approved_policy(monkeypatch, client):
    from agentz.core.gift_concierge import GiftIntentStore, _sha256

    monkeypatch.setattr(api, "AGENTZ_RUNTIME_HOLD", False)
    monkeypatch.setenv("AGENT_SECRET_RUN", "agent-run-token")
    monkeypatch.setenv("AGENT_SECRET_GIFT_OWNER", "gift-owner-only-token")
    product = "<h1>Sample gift</h1><p>Product source snapshot.</p>"
    policy = "<h1>Returns</h1><p>Full refund of all paid amounts. Free returns. No fee. Not final sale. 30 days.</p>"

    with GiftIntentStore() as store:
        intent = store.create(
            title="Sample gift",
            product_url="https://shop.example/item",
            product_snapshot=product,
            product_snapshot_sha256=_sha256(product),
            item_price_usd="8.00",
            shipping_usd="0.00",
            tax_usd="0.00",
            return_policy_url="https://shop.example/returns",
            return_policy_snapshot=policy,
            return_policy_sha256=_sha256(policy),
        )
        store.review_returnability(
            intent.intent_id,
            policy_sha256=_sha256(policy),
            full_total_refund=True,
            free_return_shipping=True,
            no_restocking_fee=True,
            no_final_sale=True,
            return_window_days=30,
        )

    payload = {
        "pay_to": "0x" + "b" * 40,
        "allocation_bps": 1000,
        "max_total_usd": "25.00",
        "max_per_gift_usd": "10.00",
        "max_gifts": 3,
        "merchant_allowlist": ["shop.example"],
        "policy_hash_allowlist": [_sha256(policy)],
        "excluded_payers": [],
        "approved_payers": ["0x" + "c" * 40],
        "min_confirmations": 64,
        "expires_at": (datetime.now(timezone.utc) + timedelta(days=5)).isoformat(),
    }

    denied = client.post("/gifts/budget-builder", headers=bearer("agent-run-token"), json=payload)
    assert denied.status_code == 401

    created = client.post("/gifts/budget-builder", headers=bearer("gift-owner-only-token"), json=payload)
    assert created.status_code == 200
    assert created.json()["active"] is True
    assert created.json()["approved_payers"] == ["0x" + "c" * 40]

    summary = client.get("/gifts/budget-builder", headers=bearer("gift-owner-only-token"))
    assert summary.status_code == 200
    assert summary.json()["earned_budget_usd"] == "0.00"
    assert summary.json()["available_usd"] == "0.00"


def test_run_token_cannot_create_standing_spend_mandate(monkeypatch, client):
    monkeypatch.setenv("AGENT_SECRET_RUN", "agent-run-token")
    response = client.post(
        "/gifts/mandate",
        headers=bearer("agent-run-token"),
        json={"max_total_usd": "10.00"},
    )
    assert response.status_code == 503
