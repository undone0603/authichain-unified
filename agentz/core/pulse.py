"""
agentz.core.pulse
-----------------
Pulse Agent: Emits a system heartbeat to verify continuous operation.
Zero-dependency, high-frequency, low-impact.
Enhanced with Infrastructure Anomaly Detection (Phase 18).
"""
from __future__ import annotations
import time
import json
import logging
import os
import httpx
from pathlib import Path
from typing import Dict, Any

logger = logging.getLogger("agentz.pulse")

DEFAULT_HEALTH_URL = "https://authichain.com/api/x402/health"
DEFAULT_TIMEOUT_SECONDS = 5.0

class PulseAgent:
    def __init__(self, log_dir: str = "agentz/logs"):
        self.log_dir = Path(log_dir)
        self.pulse_path = self.log_dir / "heartbeat.json"
        self.pulse_path.parent.mkdir(parents=True, exist_ok=True)

    def check_deep_health(self, health_url: str = DEFAULT_HEALTH_URL) -> Dict[str, Any]:
        """Verifies core system dependencies using least-privilege anon credentials."""
        health = {
            "supabase": "unknown",
            "pipeline_ledger": "unknown",
            "hubspot": "unknown",
            "infrastructure": "unknown"
        }
        
        # 1. Check Pipeline Ledger
        ledger_path = self.log_dir / "grants" / "pipeline_ledger.json"
        if ledger_path.exists():
            try:
                ledger_path.read_text(encoding="utf-8")
                health["pipeline_ledger"] = "ok"
            except Exception:
                health["pipeline_ledger"] = "error"
        else:
            health["pipeline_ledger"] = "missing"

        # 2. Check Supabase (least-privilege anon key only; never reads service-role key)
        from agentz.core.credentials import get
        try:
            url = get("supabase_url", required=False)
            key = get("supabase_anon", required=False)
            if url and key:
                r = httpx.get(
                    f"{url.rstrip('/')}/rest/v1/",
                    headers={"apikey": key},
                    timeout=DEFAULT_TIMEOUT_SECONDS,
                )
                health["supabase"] = "ok" if r.status_code == 200 else "offline"
            else:
                health["supabase"] = "missing_keys"
        except Exception:
            health["supabase"] = "offline"

        # 3. Check Infrastructure (live Cloudflare Worker health endpoint)
        try:
            r = httpx.get(health_url, timeout=DEFAULT_TIMEOUT_SECONDS)
            c_type = r.headers.get("Content-Type", "").lower()
            if "text/html" in c_type:
                logger.error(f"Infrastructure Anomaly Detected: {health_url} served as {c_type}")
                health["infrastructure"] = "error_framework_preset"
            elif r.status_code != 200:
                health["infrastructure"] = f"error_http_{r.status_code}"
            else:
                payload = r.json()
                if isinstance(payload, dict) and payload.get("ok") is True:
                    health["infrastructure"] = "ok"
                else:
                    health["infrastructure"] = "error_unhealthy_payload"
        except Exception as e:
            logger.warning(f"Infrastructure health check failed: {e}")
            health["infrastructure"] = "unreachable"

        return health

    def emit(self):
        """Writes a fresh heartbeat pulse with deep health context."""
        deep_health = self.check_deep_health()
        data = {
            "timestamp": time.time(),
            "status": "SOVEREIGN" if all(v == "ok" for v in deep_health.values()) else "DEGRADED",
            "pid": os.getpid(),
            "engine": "Sovereign OS v2.0",
            "service_role_used": False,
            "independent_verification": False,
            "deep_health": deep_health
        }
        try:
            with self.pulse_path.open("w", encoding="utf-8") as f:
                json.dump(data, f, indent=2)
            return True
        except Exception as e:
            logger.error(f"Pulse Emission Failed: {e}")
            return False
