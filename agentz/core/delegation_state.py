"""Fail-closed Supabase adapter for AgentZ owner-delegation lifecycle state."""
from __future__ import annotations
import json
from datetime import datetime, timezone
from urllib.error import URLError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen
from agentz.core.delegation import DelegationDenied

MAX_RESPONSE_BYTES = 64 * 1024


class SupabaseDelegationStateStore:
    """No local cache; status reads use HTTPS and no-store."""

    def __init__(self, supabase_url: str, service_role_key: str, *,
                 timeout_seconds: float = 5.0, freshness_seconds: int = 300):
        parsed = urlsplit(supabase_url)
        if parsed.scheme != "https" or not parsed.netloc or parsed.username or parsed.password:
            raise ValueError("Supabase URL must be an HTTPS origin")
        if not service_role_key or len(service_role_key) > 8192:
            raise ValueError("existing service-role credential is required")
        if not 0.1 <= timeout_seconds <= 15 or not 1 <= freshness_seconds <= 300:
            raise ValueError("invalid timeout or freshness bound")
        self._base, self._key = supabase_url.rstrip("/"), service_role_key
        self._timeout, self._freshness = timeout_seconds, freshness_seconds

    def _request(self, path: str, *, method: str = "GET", body: dict | None = None):
        data = None if body is None else json.dumps(body, separators=(",", ":")).encode()
        headers = {
            "apikey": self._key, "Authorization": "Bearer " + self._key,
            "Accept": "application/json",
            "Cache-Control": "no-cache, no-store, max-age=0", "Pragma": "no-cache",
        }
        if data is not None:
            headers["Content-Type"] = "application/json"
        req = Request(self._base + path, data=data, headers=headers, method=method)
        try:
            with urlopen(req, timeout=self._timeout) as response:
                if response.status not in (200, 201, 204):
                    raise OSError("unexpected Supabase delegation response")
                payload = response.read(MAX_RESPONSE_BYTES + 1)
        except (OSError, URLError, TimeoutError) as exc:
            raise DelegationDenied("REVOCATION_STATUS_UNAVAILABLE") from exc
        if len(payload) > MAX_RESPONSE_BYTES:
            raise DelegationDenied("REVOCATION_STATUS_UNAVAILABLE", "oversized response")
        try:
            return json.loads(payload) if payload else None
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise DelegationDenied("REVOCATION_STATUS_UNAVAILABLE", "malformed response") from exc

    def _read_status(self, delegation_id: str, grant_sha256: str) -> dict:
        path = (
            "/rest/v1/agentz_owner_delegation_current_status?"
            "select=delegation_id,mandate_sha256,status,checked_at"
            "&delegation_id=eq." + quote(delegation_id, safe="")
        )
        rows = self._request(path)
        if not isinstance(rows, list) or len(rows) != 1:
            raise DelegationDenied("UNKNOWN_DELEGATION")
        row = rows[0]
        if not isinstance(row, dict) or row.get("delegation_id") != delegation_id:
            raise DelegationDenied("UNKNOWN_DELEGATION")
        if row.get("mandate_sha256") != grant_sha256:
            raise DelegationDenied("GRANT_CHANGED")
        try:
            checked = datetime.fromisoformat(str(row["checked_at"]).replace("Z", "+00:00"))
            age = (datetime.now(timezone.utc) - checked.astimezone(timezone.utc)).total_seconds()
        except (KeyError, TypeError, ValueError) as exc:
            raise DelegationDenied("REVOCATION_STATUS_UNAVAILABLE", "invalid checked_at") from exc
        if age < -5 or age > self._freshness:
            raise DelegationDenied("REVOCATION_STATUS_STALE")
        if row.get("status") not in {"active", "revoked", "expired"}:
            raise DelegationDenied("REVOCATION_STATUS_UNKNOWN")
        return row

    def is_delegation_revoked(self, delegation_id: str, grant_sha256: str) -> bool:
        row = self._read_status(delegation_id, grant_sha256)
        if row["status"] == "revoked":
            return True
        if row["status"] == "expired":
            raise DelegationDenied("EXPIRED")
        return False

    def claim_if_active(self, delegation_id: str, grant_sha256: str,
                        request_sha256: str, now: int) -> str:
        result = self._request(
            "/rest/v1/rpc/claim_agentz_delegation_effect",
            method="POST",
            body={
                "p_delegation_id": delegation_id,
                "p_mandate_sha256": grant_sha256,
                "p_request_sha256": request_sha256,
            },
        )
        if result == "claimed":
            return "claimed"
        if result in {"revoked", "replay"}:
            return result
        if result == "expired":
            raise DelegationDenied("EXPIRED")
        if result == "unknown":
            raise DelegationDenied("UNKNOWN_DELEGATION")
        raise DelegationDenied("REVOCATION_STATUS_UNAVAILABLE", "invalid claim RPC response")
