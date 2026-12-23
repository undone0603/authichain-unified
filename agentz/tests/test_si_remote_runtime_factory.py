from __future__ import annotations

from agentz.core import si_remote_broker, si_runtime


def test_production_runtime_factory_uses_only_remote_broker(monkeypatch):
    sentinel = object()
    monkeypatch.setattr(si_remote_broker, "build_remote_production_runtime", lambda: sentinel)
    si_runtime.get_production_runtime.cache_clear()
    try:
        assert si_runtime.get_production_runtime() is sentinel
    finally:
        si_runtime.get_production_runtime.cache_clear()


def test_in_process_reference_runtime_remains_test_only():
    try:
        si_runtime.build_production_runtime()
    except si_runtime.SIProductionRuntimeUnavailable as exc:
        assert "remote broker" in str(exc) or "reference-only" in str(exc)
    else:
        raise AssertionError("in-process reference runtime must not initialize in production mode")
