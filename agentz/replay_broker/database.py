from __future__ import annotations
from datetime import datetime, timezone
from typing import Any
class ReplayDatabase:
    """Separate least-privilege runtime/admin Postgres function clients."""
    def __init__(self, dsn: str, admin_dsn: str | None = None):
        if not dsn: raise ValueError("DATABASE_URL is required")
        self.runtime_dsn=dsn
        self.admin_dsn=admin_dsn
    def _connect(self, dsn: str):
        try: import psycopg
        except ImportError as exc: raise RuntimeError("psycopg required by replay broker") from exc
        return psycopg.connect(dsn,connect_timeout=2,options="-c statement_timeout=3000 -c lock_timeout=2000")
    def consume(self, claim: dict[str,Any]) -> None:
        expires=datetime.fromtimestamp(claim["expires_at"],timezone.utc)
        with self._connect(self.runtime_dsn) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT agentz_authz.authorize_action_once(%s,%s,%s,%s,%s,%s,%s,%s,%s)",(claim["delegation_id"],claim["request_id"],claim["action_scope"],claim["source_sha"],claim["delegation_sha256"],expires,claim["revocation_sequence"],claim["revocation_sha256"],claim["action_id"]))
    def publish(self, *, expected_sequence:int, sequence:int, snapshot_sha256:str, revoked_ids:list[str]) -> None:
        if not self.admin_dsn: raise RuntimeError("ADMIN_DATABASE_URL is required for revocation publishing")
        with self._connect(self.admin_dsn) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT agentz_authz.publish_revocations(%s,%s,%s,%s)",(expected_sequence,sequence,snapshot_sha256,revoked_ids))
