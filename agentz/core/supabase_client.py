"""
agentz.core.supabase_client
---------------------------
Least-privilege Supabase client mediation for AgentZ runtime callers (CONF-006).

Security invariants:
  - AgentZ operational modules MUST NEVER read SUPABASE_SERVICE_ROLE_KEY or
    request "supabase_service_key".
  - Only "supabase_url" + "supabase_anon" (or an explicitly scoped
    AGENTZ_SCOPED_SUPABASE_JWT when configured) may be used.
  - Fails closed: returns None when required=False, raises RuntimeError when
    required=True and URL or scoped/anon key is missing.
  - Never logs credential values — only purpose and key presence.
"""
from __future__ import annotations

import logging
import os
from typing import Any, Optional

from agentz.core.credentials import get

logger = logging.getLogger("agentz.supabase_client")

SCOPED_JWT_ENV = "AGENTZ_SCOPED_SUPABASE_JWT"


def get_supabase_rest_config(purpose: str, *, required: bool = False) -> Optional[dict[str, str]]:
    """Return least-privilege Supabase URL and key config without touching service_role.

    Prefers AGENTZ_SCOPED_SUPABASE_JWT when set; otherwise falls back to
    supabase_anon (SUPABASE_ANON_KEY).
    """
    url = get("supabase_url", required=False)
    scoped_jwt = os.environ.get(SCOPED_JWT_ENV, "").strip() or None
    key = scoped_jwt or get("supabase_anon", required=False)
    key_kind = "scoped_jwt" if scoped_jwt else "anon"

    if not url or not key:
        logger.debug(
            "Scoped Supabase config unavailable (purpose=%s, url_present=%s, key_present=%s)",
            purpose,
            bool(url),
            bool(key),
        )
        if required:
            missing = []
            if not url:
                missing.append("supabase_url")
            if not key:
                missing.append("supabase_anon")
            raise RuntimeError(
                f"Least-privilege Supabase configuration missing for {purpose}: {', '.join(missing)}"
            )
        return None

    logger.debug(
        "Resolved least-privilege Supabase config (purpose=%s, key_kind=%s)",
        purpose,
        key_kind,
    )
    return {"url": url, "key": key, "key_kind": key_kind}


def get_scoped_supabase_client(purpose: str, *, required: bool = False) -> Optional[Any]:
    """Create a Supabase client scoped strictly to anon or AGENTZ_SCOPED_SUPABASE_JWT."""
    cfg = get_supabase_rest_config(purpose, required=required)
    if cfg is None:
        return None
    from supabase import create_client

    return create_client(cfg["url"], cfg["key"])
