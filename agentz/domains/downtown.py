"""Downtown domain adapter: all reads and scenario operations use the shared SI kernel.

This module intentionally contains no planner or authorization rules. It binds
domain-specific operation/target names and submits work through ExecutionBroker.
"""
from __future__ import annotations

from typing import Any, Callable

from agentz.core.si_kernel import ExecutionBroker


class DowntownWorkspace:
    def __init__(self, broker: ExecutionBroker, actor: dict):
        self.broker, self.actor = broker, actor

    def read_dataset(self, envelope: dict, dataset_id: str,
                     reader: Callable[[], Any], *, evidence: list[dict] | None = None):
        return self.broker.execute(
            envelope, operation="downtown.read_dataset",
            target=f"dataset:{dataset_id}", mode="read", actor=self.actor,
            action=reader, evidence=evidence,
        )

    def analyze_scenario(self, envelope: dict, scenario_id: str,
                         analyzer: Callable[[], Any], *, evidence: list[dict] | None = None):
        return self.broker.execute(
            envelope, operation="downtown.analyze_scenario",
            target=f"scenario:{scenario_id}", mode="analyze", actor=self.actor,
            action=analyzer, evidence=evidence,
        )
