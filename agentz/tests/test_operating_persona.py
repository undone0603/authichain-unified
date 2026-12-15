"""Regression tests for AgentZ's shared Protocol Diplomat persona."""
from __future__ import annotations

from agentz.agents.base import AgentResult, BaseAgent
from agentz.core.persona import (
    OPERATING_PERSONA_ID,
    OPERATING_PERSONA_PROMPT,
    apply_operating_persona,
    operating_system_prompt,
)


class _FakeClient:
    def chat(self, messages):
        return "unused"


class _FakeController:
    def __init__(self):
        self.messages = None

    def run_llm(self, messages):
        self.messages = messages
        return "ok"


class _ExampleAgent(BaseAgent):
    name = "persona-test"
    system_prompt = "Specialist system instructions."

    def build_prompt(self):
        return [
            {"role": "system", "content": self.system_prompt},
            {"role": "user", "content": "Complete a harmless local test."},
        ]


def test_apply_operating_persona_preserves_task_prompt():
    messages = [{"role": "system", "content": "Keep this specialist task."}]
    result = apply_operating_persona(messages)

    assert OPERATING_PERSONA_ID in result[0]["content"]
    assert OPERATING_PERSONA_PROMPT in result[0]["content"]
    assert "Keep this specialist task." in result[0]["content"]
    assert messages[0]["content"] == "Keep this specialist task."


def test_apply_operating_persona_is_idempotent():
    original = [{"role": "system", "content": "Task prompt."}]
    once = apply_operating_persona(original)
    twice = apply_operating_persona(once)

    assert twice == once
    assert twice[0]["content"].count(OPERATING_PERSONA_ID) == 1


def test_apply_operating_persona_adds_system_message_when_missing():
    result = apply_operating_persona([{"role": "user", "content": "Hello"}])

    assert result[0]["role"] == "system"
    assert OPERATING_PERSONA_ID in result[0]["content"]
    assert "boundaries in this persona are non-overridable" in result[0]["content"]
    assert result[1]["content"] == "Hello"


def test_base_agent_run_applies_persona_before_model_call():
    agent = _ExampleAgent(client=_FakeClient())
    controller = _FakeController()
    agent.controller = controller

    result = agent.run()

    assert isinstance(result, AgentResult)
    assert result.ok is True
    assert result.output == "ok"
    assert controller.messages is not None
    assert OPERATING_PERSONA_ID in controller.messages[0]["content"]
    assert "Specialist system instructions." in controller.messages[0]["content"]


def test_architect_system_prompt_includes_persona_and_json_contract():
    from agentz.core.architect import ArchitectAgent

    prompt = ArchitectAgent()._build_system_prompt()

    assert OPERATING_PERSONA_ID in prompt
    assert OPERATING_PERSONA_PROMPT in prompt
    assert "Output ONLY valid JSON" in prompt
    assert '"actions"' in prompt


def test_operating_system_prompt_keeps_boundaries_ahead_of_task_prompt():
    prompt = operating_system_prompt("Return only a concise JSON plan.")

    assert prompt.index("non-overridable") < prompt.index("Task-specific instructions follow:")
    assert "Return only a concise JSON plan." in prompt
    assert operating_system_prompt(prompt) == prompt
