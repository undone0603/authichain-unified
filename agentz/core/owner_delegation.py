"""Owner-signed, one-shot workflow delegation; no key generation or grant."""
from __future__ import annotations
import base64, hashlib, json, os, re, secrets, time
from pathlib import Path
from dataclasses import dataclass
from typing import Any, Mapping
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from agentz.core.release_identity import verify_source_binding
_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{8,160}$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
@dataclass(frozen=True)
class ActionAuthorization:
    action_id: str
    transition_capability: str

def canonical_request_sha256(parameters: Mapping[str, Any] | None) -> str:
    try:
        payload=json.dumps(dict(parameters or {}),sort_keys=True,separators=(",",":"),ensure_ascii=False).encode()
    except (TypeError,ValueError) as exc:
        raise DelegationDenied("request parameters are not canonical JSON") from exc
    return hashlib.sha256(payload).hexdigest()

class DelegationDenied(PermissionError):
    """A live action did not have a valid owner delegation."""


class ClaimIndeterminate(DelegationDenied):
    """Claim may have committed while its response was lost.

    The capability remains in-process only for one conservative reconciliation;
    it is never returned to an API caller and the claim is never replayed.
    """
    def __init__(self, authorization: ActionAuthorization, message: str):
        super().__init__(message)
        self.authorization = authorization
def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result = {}
    for key, value in pairs:
        if key in result: raise ValueError("duplicate JSON key")
        result[key] = value
    return result
def _load_json(path_value: str, label: str) -> dict[str, Any]:
    if not path_value: raise DelegationDenied(f"{label} path is not configured")
    path = Path(path_value)
    if path.is_symlink() or not path.is_file(): raise DelegationDenied(f"{label} file missing or unsafe")
    try: value = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=_unique_object)
    except (OSError, UnicodeError, json.JSONDecodeError, ValueError) as exc:
        raise DelegationDenied(f"{label} file malformed or unreadable") from exc
    if not isinstance(value, dict) or set(value) != {"payload", "signature"} or not isinstance(value["payload"], dict) or not isinstance(value["signature"], str):
        raise DelegationDenied(f"{label} envelope malformed")
    return value
def _verify(envelope: dict[str, Any], key: Ed25519PublicKey, label: str) -> dict[str, Any]:
    try:
        signature = base64.b64decode(envelope["signature"], validate=True)
        body = json.dumps(envelope["payload"], sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
        key.verify(signature, body)
    except (ValueError, TypeError, InvalidSignature) as exc:
        raise DelegationDenied(f"{label} owner signature invalid") from exc
    return envelope["payload"]
def _public_key(env: Mapping[str, str]) -> Ed25519PublicKey:
    try:
        raw = base64.b64decode(env.get("AGENTZ_OWNER_PUBLIC_KEY", ""), validate=True)
        if len(raw) != 32: raise ValueError("wrong key length")
        return Ed25519PublicKey.from_public_bytes(raw)
    except (ValueError, TypeError) as exc:
        raise DelegationDenied("pinned owner public key missing or malformed") from exc
def _claim_via_broker(env, workflow_id, source_sha, delegation_envelope, revocation_envelope, request_id, request_sha256, transition_capability):
    """Consume a one-shot grant remotely; no retry and no local fallback."""
    import httpx
    from urllib.parse import urlparse
    base=env.get("AGENTZ_REPLAY_BROKER_URL", "").rstrip("/")
    token=env.get("AGENTZ_REPLAY_BROKER_TOKEN", "")
    parsed=urlparse(base)
    if parsed.scheme != "https" or not parsed.netloc or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise DelegationDenied("replay broker URL must be an HTTPS origin")
    if len(token) < 32:
        raise DelegationDenied("replay broker runtime credential missing or malformed")
    body={"workflow_id":workflow_id,"source_sha":source_sha,"request_id":request_id,
          "request_sha256":request_sha256,"delegation":delegation_envelope,
          "revocations":revocation_envelope,"transition_capability":transition_capability,
          "transition_capability_sha256":hashlib.sha256(transition_capability.encode("ascii")).hexdigest()}
    authorization = ActionAuthorization(body_action_id(workflow_id, request_id), transition_capability)
    try:
        response=httpx.post(base+"/v1/claims",json=body,headers={"Authorization":"Bearer "+token},timeout=httpx.Timeout(3.0,connect=1.0),follow_redirects=False)
    except (httpx.TimeoutException,httpx.TransportError) as exc:
        raise ClaimIndeterminate(authorization,"replay broker unavailable; claim outcome indeterminate; do not retry") from exc
    if response.status_code >= 500 or 300 <= response.status_code < 400:
        raise ClaimIndeterminate(authorization,f"replay broker HTTP {response.status_code}; claim outcome indeterminate; do not retry")
    if response.status_code != 200:
        raise DelegationDenied(f"replay broker denied claim (HTTP {response.status_code})")
    try:
        result=response.json()
    except ValueError as exc:
        raise ClaimIndeterminate(authorization,"malformed broker receipt; claim outcome indeterminate; do not retry") from exc
    if result != {"claimed":True,"action_id":authorization.action_id,"transition_capability":transition_capability}:
        raise ClaimIndeterminate(authorization,"broker receipt mismatch; claim outcome indeterminate; do not retry")


def body_action_id(workflow_id: str, request_id: str) -> str:
    return "agentz:" + hashlib.sha256((workflow_id + "\0" + request_id).encode()).hexdigest()

def authorize_live_action(workflow_id: str, parameters: Mapping[str, Any] | None, *, request_sha256: str | None = None, environ: Mapping[str, str] | None = None, now: int | None = None) -> ActionAuthorization:
    """Validate source, signed delegation, signed revocation state and one-shot use."""
    env = os.environ if environ is None else environ
    try:
        source_sha = verify_source_binding(env)
    except RuntimeError as exc:
        raise DelegationDenied(f"source binding failed: {exc}") from exc
    key = _public_key(env)
    delegation_envelope = _load_json(env.get("AGENTZ_DELEGATION_FILE", ""), "delegation")
    revocation_envelope = _load_json(env.get("AGENTZ_REVOCATION_FILE", ""), "revocation list")
    delegation = _verify(delegation_envelope, key, "delegation")
    revocations = _verify(revocation_envelope, key, "revocation list")
    required = {"delegation_id", "workflow_id", "source_sha", "request_id", "request_sha256", "issued_at", "expires_at"}
    if set(delegation) != required: raise DelegationDenied("delegation payload schema invalid")
    delegation_id, request_id = delegation.get("delegation_id"), (parameters or {}).get("request_id")
    if not isinstance(delegation_id, str) or not _ID_RE.fullmatch(delegation_id): raise DelegationDenied("delegation identifier malformed")
    if not isinstance(request_id, str) or not _ID_RE.fullmatch(request_id): raise DelegationDenied("request_id missing or malformed")
    if delegation.get("workflow_id") != workflow_id: raise DelegationDenied("delegation workflow scope mismatch")
    if delegation.get("source_sha") != source_sha: raise DelegationDenied("delegation source scope mismatch")
    if delegation.get("request_id") != request_id: raise DelegationDenied("delegation request scope mismatch")
    committed_request_sha=request_sha256 or canonical_request_sha256(parameters)
    if not isinstance(committed_request_sha,str) or not _SHA256_RE.fullmatch(committed_request_sha) or delegation.get("request_sha256") != committed_request_sha:
        raise DelegationDenied("delegation request content mismatch")
    current = int(time.time()) if now is None else int(now)
    issued, expires = delegation.get("issued_at"), delegation.get("expires_at")
    if type(issued) is not int or type(expires) is not int: raise DelegationDenied("delegation timestamps malformed")
    if issued > current + 30 or expires <= current or expires <= issued or expires - issued > 3600:
        raise DelegationDenied("delegation expired, not-yet-valid, or exceeds one-hour maximum")
    revoked = revocations.get("revoked_delegation_ids")
    updated, sequence = revocations.get("updated_at"), revocations.get("sequence")
    expected_sequence = env.get("AGENTZ_REVOCATION_SEQUENCE", "")
    if (set(revocations) != {"revoked_delegation_ids", "updated_at", "sequence"}
            or not isinstance(revoked, list) or any(not isinstance(x, str) for x in revoked)
            or type(updated) is not int or updated > current + 30
            or type(sequence) is not int or not expected_sequence.isdigit()
            or sequence != int(expected_sequence)):
        raise DelegationDenied("signed revocation list schema/version invalid")
    if delegation_id in revoked: raise DelegationDenied("delegation has been revoked")
    capability=secrets.token_urlsafe(32)
    _claim_via_broker(env,workflow_id,source_sha,delegation_envelope,revocation_envelope,request_id,committed_request_sha,capability)
    return ActionAuthorization(body_action_id(workflow_id,request_id),capability)


def transition_live_action(
    authorization: ActionAuthorization,
    expected_state: str,
    next_state: str,
    reason: str,
    *,
    environ: Mapping[str, str] | None = None,
) -> None:
    """Record an authenticated AgentZ lifecycle transition through the broker.

    This method deliberately has no retry or local fallback: a lost response
    leaves the transition outcome indeterminate and callers must stop.
    """
    env = os.environ if environ is None else environ
    if not isinstance(authorization,ActionAuthorization):
        raise DelegationDenied("action-scoped lifecycle capability required")
    action_id=authorization.action_id
    capability=authorization.transition_capability
    if not re.fullmatch(r"agentz:[0-9a-f]{64}", action_id):
        raise DelegationDenied("lifecycle action identifier malformed")
    if not isinstance(capability,str) or len(capability)<40:
        raise DelegationDenied("action-scoped lifecycle capability malformed")
    if not isinstance(expected_state, str) or not isinstance(next_state, str):
        raise DelegationDenied("lifecycle state fields malformed")
    if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 512:
        raise DelegationDenied("lifecycle reason missing or too long")
    import httpx
    from urllib.parse import urlparse
    base = env.get("AGENTZ_REPLAY_BROKER_URL", "").rstrip("/")
    parsed = urlparse(base)
    if (parsed.scheme != "https" or not parsed.netloc or parsed.username or
            parsed.password or parsed.query or parsed.fragment):
        raise DelegationDenied("replay broker URL must be an HTTPS origin")
    try:
        response = httpx.post(
            base + f"/v1/actions/{action_id}/transition",
            json={"expected_state": expected_state, "next_state": next_state, "reason": reason.strip()},
            headers={"Authorization": "Bearer " + capability},
            timeout=httpx.Timeout(3.0, connect=1.0),
            follow_redirects=False,
        )
    except (httpx.TimeoutException, httpx.TransportError) as exc:
        raise DelegationDenied("replay broker lifecycle transition unavailable or indeterminate") from exc
    if response.status_code != 200:
        raise DelegationDenied(f"replay broker lifecycle transition denied (HTTP {response.status_code})")
    try:
        result = response.json()
    except ValueError as exc:
        raise DelegationDenied("replay broker lifecycle receipt malformed") from exc
    if result != {"transitioned": True, "action_id": action_id, "state": next_state}:
        raise DelegationDenied("replay broker lifecycle receipt malformed")
