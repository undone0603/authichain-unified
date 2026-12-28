"""Regression tests closing CONF-006: zero service_role usage in AgentZ callers."""
from __future__ import annotations

import ast
import sys
import types
from pathlib import Path

import pytest

from agentz.core import credentials as creds
from agentz.core.credentials import CRITICAL_CREDS
from agentz.core.supabase_client import (
    SCOPED_JWT_ENV,
    get_scoped_supabase_client,
    get_supabase_rest_config,
)

REPO_ROOT = Path(__file__).resolve().parents[2]

AUDITED_FILES = [
    "agentz/core/health.py",
    "agentz/core/pulse.py",
    "agentz/core/governor.py",
    "agentz/core/grants_pipeline.py",
    "agentz/core/supabase_client.py",
    "agentz/api/main.py",
    "agentz/api/billing_webhook.py",
]


@pytest.fixture(autouse=True)
def _skip_dotenv(monkeypatch):
    monkeypatch.setattr(creds, "_loaded", True)
    monkeypatch.setattr(creds, "_env_path", Path("/dev/null"))


def test_critical_creds_uses_anon_not_service_role():
    assert "supabase_service_key" not in CRITICAL_CREDS
    assert "supabase_anon" in CRITICAL_CREDS


def test_audited_modules_never_request_service_role_key():
    for rel in AUDITED_FILES:
        src = (REPO_ROOT / rel).read_text(encoding="utf-8")
        tree = ast.parse(src, filename=rel)
        for node in ast.walk(tree):
            if isinstance(node, ast.Call):
                for arg in node.args:
                    if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                        assert arg.value not in {
                            "supabase_service_key",
                            "SUPABASE_SERVICE_ROLE_KEY",
                        }, f"{rel} line {node.lineno} references {arg.value}"


def test_scoped_client_uses_anon_never_service_role(monkeypatch):
    captured: dict[str, str] = {}
    fake_supabase = types.ModuleType("supabase")

    def fake_create_client(url: str, key: str):
        captured["url"] = url
        captured["key"] = key
        return {"url": url, "key": key}

    fake_supabase.create_client = fake_create_client
    monkeypatch.setitem(sys.modules, "supabase", fake_supabase)

    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_ANON_KEY", "anon-test-key")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "must-never-be-used")
    monkeypatch.delenv(SCOPED_JWT_ENV, raising=False)

    client = get_scoped_supabase_client("unit_test", required=True)
    assert client is not None
    assert captured["url"] == "https://example.supabase.co"
    assert captured["key"] == "anon-test-key"
    assert captured["key"] != "must-never-be-used"


def test_scoped_client_prefers_explicit_scoped_jwt(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_ANON_KEY", "anon-test-key")
    monkeypatch.setenv(SCOPED_JWT_ENV, "scoped-jwt-test")

    cfg = get_supabase_rest_config("unit_test", required=True)
    assert cfg is not None
    assert cfg["key"] == "scoped-jwt-test"
    assert cfg["key_kind"] == "scoped_jwt"


def test_scoped_client_fails_closed_when_anon_missing(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.delenv("SUPABASE_ANON_KEY", raising=False)
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "must-never-be-used")
    monkeypatch.delenv(SCOPED_JWT_ENV, raising=False)

    assert get_scoped_supabase_client("opt_read", required=False) is None
    with pytest.raises(RuntimeError, match="supabase_anon"):
        get_scoped_supabase_client("req_read", required=True)
