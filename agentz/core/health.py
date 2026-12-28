"""
agentz.core.health
------------------
System health monitoring and diagnostics for the AgentZ infrastructure.
"""
from __future__ import annotations
import os
import httpx
import asyncio
import logging
from typing import Dict, Any

logger = logging.getLogger("agentz.health")

DEFAULT_HTTP_TIMEOUT_SECONDS = 10.0

async def check_llm_status() -> Dict[str, Any]:
    """Verifies that at least one LLM provider is reachable."""
    from agentz.core.llm import get_llm
    llm = get_llm()
    try:
        # Simple non-streaming invoke
        await llm.ainvoke("respond with 'pong'")
        return {"status": "ok", "provider": llm.provider}
    except Exception as e:
        return {"status": "error", "message": str(e)}

async def check_supabase_connectivity(timeout: float = DEFAULT_HTTP_TIMEOUT_SECONDS) -> Dict[str, Any]:
    """Checks the connection to Supabase using least-privilege anon key only."""
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_ANON_KEY")
    if not url or not key:
        return {
            "status": "error",
            "message": "Missing Supabase anon credentials",
            "service_role_used": False,
        }

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            # Check a basic health endpoint or just the API root
            r = await client.get(f"{url.rstrip('/')}/rest/v1/", headers={"apikey": key})
            if r.status_code == 200:
                return {"status": "ok", "service_role_used": False}
            return {"status": "error", "code": r.status_code, "service_role_used": False}
    except Exception as e:
        return {"status": "error", "message": str(e), "service_role_used": False}

async def check_authichain_interop(
    base_url: str = "https://authichain.com",
    echo: str = "agentz-interop-check",
    timeout: float = DEFAULT_HTTP_TIMEOUT_SECONDS,
) -> Dict[str, Any]:
    """Read-only, payment-independent l0/1.0 handshake probe to AuthiChain."""
    target = f"{base_url.rstrip('/')}/.well-known/agent-hello"
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            r = await client.get(target, params={"echo": echo})
        if r.status_code != 200:
            return {
                "status": "error",
                "code": r.status_code,
                "nonce_matched": False,
                "independent_verification": False,
                "verification_note": "self_probe_only_not_independent_verification",
            }
        data = r.json()
        if not isinstance(data, dict):
            return {
                "status": "error",
                "message": "Expected JSON object",
                "nonce_matched": False,
                "independent_verification": False,
                "verification_note": "self_probe_only_not_independent_verification",
            }
        nonce_matched = data.get("nonce_echo") == echo
        ok = (
            data.get("hello") == "l0/1.0"
            and nonce_matched
            and data.get("read_only") is True
        )
        result: Dict[str, Any] = {
            "status": "ok" if ok else "error",
            "hello": data.get("hello"),
            "read_only": data.get("read_only"),
            "nonce_matched": nonce_matched,
            "independent_verification": False,
            "verification_note": "self_probe_only_not_independent_verification",
        }
        if not ok:
            result["message"] = "Invalid l0/1.0 handshake response"
        return result
    except Exception as e:
        return {
            "status": "error",
            "message": str(e),
            "nonce_matched": False,
            "independent_verification": False,
            "verification_note": "self_probe_only_not_independent_verification",
        }

async def run_diagnostics() -> Dict[str, Any]:
    """Runs a full suite of system diagnostics."""
    results = await asyncio.gather(
        check_llm_status(),
        check_supabase_connectivity(),
        check_authichain_interop(),
    )
    return {
        "llm": results[0],
        "supabase": results[1],
        "authichain_interop": results[2],
        "platform": "win32-arm64 (emulated)",
    }

if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    print(asyncio.run(run_diagnostics()))
