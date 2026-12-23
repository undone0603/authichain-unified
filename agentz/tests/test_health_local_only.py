from __future__ import annotations

import asyncio

import pytest

from agentz.core.health import check_llm_status


def test_si_health_probe_uses_local_only_provider(monkeypatch):
    class LocalOnlyFake:
        def __init__(self, *, local_only=False):
            assert local_only is True
            self.provider = "local-only-test"

        async def ainvoke(self, prompt):
            assert prompt == "respond with 'pong'"
            return "pong"

    import agentz.core.llm as llm_module
    monkeypatch.setattr(llm_module, "LimitProofLLM", LocalOnlyFake)
    monkeypatch.setattr(
        llm_module,
        "get_llm",
        lambda *args, **kwargs: pytest.fail("SI health probe must not use remote provider waterfall"),
    )
    result = asyncio.run(check_llm_status(local_only=True))
    assert result == {"status": "ok", "provider": "local-only-test"}
