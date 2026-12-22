"""Keep the machine-readable sovereign assurance policy under the AgentZ test gate."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest


REPO_ROOT = Path(__file__).resolve().parents[2]
VALIDATOR = REPO_ROOT / "scripts" / "governance" / "validate-assurance-policy.mjs"


def test_assurance_policy_invariants():
    node = shutil.which("node")
    if node is None:
        pytest.skip("Node.js is required for the dependency-free assurance policy validator")
    assert VALIDATOR.is_file(), "assurance policy validator is missing"
    result = subprocess.run(
        [node, str(VALIDATOR)],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "PASS: assurance policy invariants validated" in result.stdout
