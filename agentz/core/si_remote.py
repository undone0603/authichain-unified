"""Remote AuthiChain SI broker client.

The remote broker makes the authorization decision and consumes the durable
single-use nonce before a trusted local action handler is invoked. A signed
completion receipt is required after dispatch. Missing keys, transport errors,
invalid grants, and receipt failures fail closed.
"""
from __future__ import annotations

import base64
import json
import time
import uuid
from datetime import datetime, timezone
from dataclasses import dataclass
from typing import Any, Callable
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from agentz.core.si_kernel import canonical_json, sha256_digest


class RemoteBrokerError(RuntimeError):
    pass


class RemoteReceiptUnavailable(RemoteBrokerError):
    """The action may have run, but the authoritative completion receipt is missing."""


@dataclass(frozen=True)
class RemoteAuthorizationDecision:
    decision_id: str
    task_id: str
    allowed: bool
    reasons: tuple[str, ...]
    policy_version: str
    action_digest: str


def _b64url_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * ((4 - len(value) % 4) % 4))


def verify_compact_jws(token: str, public_key_b64: str) -> dict[str, Any]:
    parts = token.split(".")
    if len(parts) != 3:
        raise RemoteBrokerError("broker response is not compact JWS")
    try:
        header = json.loads(_b64url_decode(parts[0]))
        payload = json.loads(_b64url_decode(parts[1]))
        if header.get("alg") != "EdDSA" or header.get("typ") != "JWT":
            raise ValueError("unexpected JWS algorithm or type")
        key = Ed25519PublicKey.from_public_bytes(base64.b64decode(public_key_b64))
        key.verify(_b64url_decode(parts[2]), (parts[0] + "." + parts[1]).encode("ascii"))
    except Exception as exc:
        raise RemoteBrokerError("broker JWS signature verification failed") from exc
    if not isinstance(payload, dict):
        raise RemoteBrokerError("broker JWS payload must be an object")
    return payload


class RemoteExecutionBroker:
    """Two-phase remote authorization/receipt broker for trusted local handlers."""

    def __init__(
        self,
        base_url: str,
        service_token: str,
        broker_public_key_b64: str,
        agent_signer: Callable[[dict[str, Any]], str],
        *,
        timeout_seconds: float = 15.0,
        opener: Callable[..., Any] = urlopen,
    ):
        parsed = urlparse(base_url)
        if parsed.scheme != "https" or not parsed.netloc or parsed.username or parsed.password:
            raise ValueError("SI broker URL must be an HTTPS origin without embedded credentials")
        if not service_token or not broker_public_key_b64 or not callable(agent_signer):
            raise ValueError("SI broker token, verification key, and agent signer are required")
        self.base_url = base_url.rstrip("/")
        self.service_token = service_token
        self.broker_public_key_b64 = broker_public_key_b64
        self.agent_signer = agent_signer
        self.timeout_seconds = timeout_seconds
        self.opener = opener

    def _post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        request = Request(
            self.base_url + path,
            data=canonical_json(body),
            headers={
                "Authorization": "Bearer " + self.service_token,
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            method="POST",
        )
        try:
            with self.opener(request, timeout=self.timeout_seconds) as response:
                payload = json.loads(response.read().decode("utf-8"))
        except (HTTPError, URLError, TimeoutError, OSError, ValueError) as exc:
            raise RemoteBrokerError(f"SI broker request failed: {type(exc).__name__}") from exc
        if not isinstance(payload, dict):
            raise RemoteBrokerError("SI broker returned a non-object response")
        return payload

    def execute_signed(
        self,
        envelope: dict[str, Any],
        *,
        owner_envelope_jws: str,
        agent_attestation_jws: str,
        delegation_jws: str | None = None,
        operation: str,
        target: str,
        mode: str,
        actor: dict[str, Any],
        action: Callable[..., Any],
        request_payload: Any,
        plan_digest: str,
        risk_level: str,
        dependency_step_ids: list[str] | None = None,
        approval_jws: str | None = None,
        appraisal_jws: str | None = None,
        evidence: list[dict[str, Any]] | None = None,
        estimated_cost_usd: float = 0.0,
    ) -> tuple[Any, RemoteAuthorizationDecision, dict[str, Any]]:
        if not owner_envelope_jws or not agent_attestation_jws or not plan_digest:
            raise RemoteBrokerError("owner envelope, agent attestation, and plan digest are required")
        if (not delegation_jws or envelope.get("schema_version") != "2.0.0"
                or envelope.get("replay_guard", {}).get("single_use") is not True
                or not envelope.get("delegation_jti")):
            raise RemoteBrokerError("v2 single-use task grant and separate standing delegation are required")
        task_id = str(envelope.get("task_id") or "")
        replay_guard = envelope.get("replay_guard", {})
        if (not task_id or not replay_guard.get("jti")
                or not (replay_guard.get("nonce") or replay_guard.get("idempotency_key"))):
            raise RemoteBrokerError("task_id and one-use task-grant JTI/nonce are required")
        if (actor.get("subject") != envelope.get("executing_agent", {}).get("subject")
                or actor.get("audience") != envelope.get("executing_agent", {}).get("audience")):
            raise RemoteBrokerError("AgentZ actor does not match the owner-signed task grant")
        request_digest = sha256_digest(request_payload)
        action_digest = sha256_digest({
            "task_id": task_id,
            "operation": operation,
            "target": target,
            "mode": mode,
            "request_digest": request_digest,
        })
        now = int(time.time())
        request_jti = str(uuid.uuid4())
        signed_request = self.agent_signer({
            "sub": actor["subject"],
            "aud": actor["audience"],
            "task_id": task_id,
            "grant_jti": str(envelope.get("replay_guard", {}).get("jti") or ""),
            "delegation_jti": str(envelope.get("delegation_jti") or ""),
            "grant_nonce": str(envelope.get("replay_guard", {}).get("nonce") or envelope.get("replay_guard", {}).get("idempotency_key") or ""),
            "operation": operation,
            "target": target,
            "mode": mode,
            "request_digest": request_digest,
            "action_digest": action_digest,
            "plan_digest": plan_digest,
            "dependency_step_ids": list(dependency_step_ids or []),
            "iat": now,
            "exp": now + 300,
            "jti": request_jti,
        })
        authorized = self._post("/v1/authorize", {
            "owner_envelope_jws": owner_envelope_jws,
            "delegation_jws": delegation_jws,
            "agent_attestation_jws": agent_attestation_jws,
            "agent_request_jws": signed_request,
            "approval_jws": approval_jws,
            "appraisal_jws": appraisal_jws,
            "operation": operation,
            "target": target,
            "mode": mode,
            "request_payload": request_payload,
            "estimated_cost_usd": estimated_cost_usd,
            "risk_level": risk_level,
            "evidence": evidence or [],
        })
        if authorized.get("allowed") is not True or authorized.get("gate_status") != "AUTHORIZED_FOR_SINGLE_DISPATCH":
            raise RemoteBrokerError("SI broker denied dispatch: " + str(authorized.get("code", "unknown")))
        grant = verify_compact_jws(str(authorized.get("grant_jws") or ""), self.broker_public_key_b64)
        if (grant.get("typ") != "si-execution-grant" or grant.get("task_id") != task_id
                or grant.get("action_digest") != action_digest
                or grant.get("request_digest") != request_digest
                or grant.get("operation") != operation or grant.get("target") != target
                or grant.get("mode") != mode or grant.get("authorization_jti") != request_jti
                or grant.get("plan_digest") != plan_digest or not grant.get("receipt_id")):
            raise RemoteBrokerError("broker grant does not bind the exact authorized action")
        try:
            grant_expiry = datetime.fromisoformat(str(grant.get("expires_at")).replace("Z", "+00:00"))
        except (TypeError, ValueError) as exc:
            raise RemoteBrokerError("broker grant expiry is malformed") from exc
        if grant_expiry.tzinfo is None or grant_expiry <= datetime.now(timezone.utc):
            raise RemoteBrokerError("broker grant is expired or malformed")

        try:
            result = action()
            status = "executed"
            try:
                result_digest = sha256_digest(result)
            except (TypeError, ValueError):
                status, result_digest = "unknown", None
        except Exception as exc:
            status = "failed"
            result_digest = sha256_digest({"error_type": type(exc).__name__})
            try:
                failed_response = self._complete(authorized["grant_jws"], status, result_digest, evidence or [])
                failed_receipt = verify_compact_jws(
                    str(failed_response.get("receipt_jws") or ""), self.broker_public_key_b64
                )
                if (failed_receipt.get("receipt_id") != grant.get("receipt_id")
                        or failed_receipt.get("authorization_jti") != request_jti
                        or failed_receipt.get("task_id") != task_id
                        or failed_receipt.get("action_digest") != action_digest
                        or failed_receipt.get("request_digest") != request_digest
                        or failed_receipt.get("operation") != operation
                        or failed_receipt.get("target") != target or failed_receipt.get("mode") != mode
                        or failed_receipt.get("status") != "failed"
                        or failed_receipt.get("result_digest") != result_digest
                        or failed_receipt.get("result_semantics") != "agent_reported_not_independently_verified"):
                    raise RemoteReceiptUnavailable("failed-action receipt does not match the broker grant")
            except Exception as receipt_exc:
                raise RemoteReceiptUnavailable("action failed and broker could not verify its completion receipt") from receipt_exc
            raise

        try:
            receipt_response = self._complete(authorized["grant_jws"], status, result_digest, evidence or [])
            receipt = verify_compact_jws(str(receipt_response.get("receipt_jws") or ""), self.broker_public_key_b64)
        except Exception as exc:
            raise RemoteReceiptUnavailable("action may have completed, but its signed broker receipt is unavailable") from exc
        if (receipt.get("receipt_id") != grant.get("receipt_id") or receipt.get("authorization_jti") != request_jti
                or receipt.get("task_id") != task_id or receipt.get("action_digest") != action_digest
                or receipt.get("request_digest") != request_digest or receipt.get("operation") != operation
                or receipt.get("target") != target or receipt.get("mode") != mode
                or receipt.get("result_digest") != result_digest or receipt.get("status") != status
                or receipt.get("result_semantics") != "agent_reported_not_independently_verified"):
            raise RemoteReceiptUnavailable("signed broker receipt does not match the completed action")
        if status != "executed":
            raise RemoteReceiptUnavailable("action completed without a canonical result digest; receipt is marked unknown")
        decision = RemoteAuthorizationDecision(
            decision_id=str(grant.get("receipt_id")),
            task_id=task_id,
            allowed=True,
            reasons=(),
            policy_version=str(grant.get("policy_version")),
            action_digest=action_digest,
        )
        return result, decision, receipt

    def _complete(
        self, grant_jws: str, status: str, result_digest: str, evidence: list[dict[str, Any]]
    ) -> dict[str, Any]:
        return self._post("/v1/complete", {
            "grant_jws": grant_jws,
            "status": status,
            "result_digest": result_digest,
            "evidence": evidence,
        })
