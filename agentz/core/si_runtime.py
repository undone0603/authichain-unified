"""Production remote SI runtime construction.

This factory deliberately has no fallback to the in-process test broker.
Missing broker credentials or the AgentZ identity key is an error/HOLD.
"""
from __future__ import annotations

from typing import Any, Callable

from agentz.core.credentials import get
from agentz.core.si_reasoner import SIExecutionAdapter
from agentz.core.si_remote import RemoteExecutionBroker
from agentz.core.si_signing import agentz_jws_signer


def create_remote_si_adapter(
    actor: dict[str, Any],
    *,
    dependency_verifier: Callable | None = None,
) -> SIExecutionAdapter:
    """Build the production adapter from configured broker trust material."""
    broker = RemoteExecutionBroker(
        base_url=get("si_broker_url", required=True) or "",
        service_token=get("si_broker_service_token", required=True) or "",
        broker_public_key_b64=get("si_broker_public_key", required=True) or "",
        agent_signer=agentz_jws_signer(),
    )
    return SIExecutionAdapter(
        broker,
        actor,
        dependency_verifier=dependency_verifier,
        # The remote broker verifies signed AuthiChain appraisal JWTs. No
        # local callback can impersonate the independent appraisal authority.
        appraisal_verifier=None,
    )
