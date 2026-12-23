"""AgentZ client for the independent remote SI authority broker.

No owner/appraiser trust root or database credential is loaded here. AgentZ
signs requests with its existing published identity key, verifies broker
responses, redeems a one-use dispatch ID, and only then invokes the callback.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

from agentz.core.identity import AGENT_ID, DID_KEY, DID_WEB, KEY_FILE, _b58, identity_status
from agentz.core.si_kernel import (
    AuditRecorder, AuthorizationDecision, AuthorizationDenied, EvidenceReceipt,
    canonical_json, sha256_digest,
)
from agentz.core.si_runtime import SIProductionRuntimeUnavailable


def _iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _b64(value: bytes) -> str:
    return base64.b64encode(value).decode("ascii")


def _decode_b64(value: str) -> bytes:
    try:
        return base64.b64decode(value, validate=True)
    except Exception as exc:
        raise SIProductionRuntimeUnavailable("remote SI broker key/signature encoding invalid") from exc


def _did_key(raw: bytes) -> str:
    if len(raw) != 32:
        raise SIProductionRuntimeUnavailable("remote SI broker Ed25519 public key must be 32 bytes")
    return "did:key:z" + _b58(b"\xed\x01" + raw)


def _verify(key: Ed25519PublicKey, payload: Any, signature: str) -> bool:
    try:
        key.verify(_decode_b64(signature), canonical_json(payload))
        return True
    except Exception:
        return False


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class RemoteSIExecutionBroker:
    """Remote authorize → one-use redeem → local callback; fail closed at each boundary."""
    remote_authority = True

    def __init__(
        self,
        *,
        endpoint: str,
        broker_public_key: str,
        actor: dict[str, str],
        private_key: Ed25519PrivateKey,
        audit: AuditRecorder,
        timeout_seconds: float = 8.0,
        opener=None,
    ):
        parsed = urlsplit(endpoint)
        if parsed.scheme != "https" or not parsed.netloc or parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise SIProductionRuntimeUnavailable("SI_BROKER_URL must be a clean HTTPS origin/path")
        self.endpoint = endpoint.rstrip("/")
        self.broker_public_raw = _decode_b64(broker_public_key)
        if len(self.broker_public_raw) != 32:
            raise SIProductionRuntimeUnavailable("SI_BROKER_PUBLIC_KEY must decode to 32 Ed25519 bytes")
        self.broker_public = Ed25519PublicKey.from_public_bytes(self.broker_public_raw)
        self.broker_key_id = _did_key(self.broker_public_raw)
        self.actor = dict(actor)
        self.private_key = private_key
        self.audit = audit
        self.timeout_seconds = timeout_seconds
        self.opener = opener or build_opener(_NoRedirect())

        agent_public_raw = private_key.public_key().public_bytes(
            serialization.Encoding.Raw, serialization.PublicFormat.Raw
        )
        if _did_key(agent_public_raw) != self.actor.get("key_id"):
            raise SIProductionRuntimeUnavailable("AgentZ private key does not match its published DID key")
        if self.actor.get("subject") != AGENT_ID or self.actor.get("issuer") != DID_WEB or self.actor.get("key_id") != DID_KEY:
            raise SIProductionRuntimeUnavailable("AgentZ runtime identity does not match the published roster")

    def _post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        data = canonical_json(body)
        request = Request(
            self.endpoint + path,
            data=data,
            headers={"Content-Type": "application/json", "Accept": "application/json", "Cache-Control": "no-store"},
            method="POST",
        )
        try:
            response = self.opener.open(request, timeout=self.timeout_seconds)
            try:
                status = getattr(response, "status", 200)
                content_type = response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
                if status != 200 or content_type != "application/json":
                    raise SIProductionRuntimeUnavailable("remote SI broker returned an unexpected HTTP response")
                raw = response.read(65537)
            finally:
                response.close()
        except HTTPError as exc:
            try:
                raw = exc.read(65537)
            finally:
                exc.close()
            try:
                detail = json.loads(raw.decode("utf-8"))
            except Exception:
                detail = {}
            reason = str(detail.get("error", "remote SI broker denied request")) if isinstance(detail, dict) else "remote SI broker denied request"
            if 400 <= exc.code < 500:
                raise PermissionError(reason) from exc
            raise SIProductionRuntimeUnavailable("remote SI broker unavailable") from exc
        except (URLError, TimeoutError, OSError) as exc:
            raise SIProductionRuntimeUnavailable("remote SI broker unavailable or timed out") from exc
        if len(raw) > 65536:
            raise SIProductionRuntimeUnavailable("remote SI broker response exceeded size limit")
        try:
            value = json.loads(raw.decode("utf-8"))
        except Exception as exc:
            raise SIProductionRuntimeUnavailable("remote SI broker response was not valid JSON") from exc
        if not isinstance(value, dict):
            raise SIProductionRuntimeUnavailable("remote SI broker response must be a JSON object")
        return value

    def _sign_request(self, domain: str, request: dict[str, Any], signature_field: str) -> dict[str, Any]:
        payload = {"domain_separator": domain, "request": dict(request)}
        result = dict(request)
        result[signature_field] = _b64(self.private_key.sign(canonical_json(payload)))
        return result

    def execute(
        self,
        envelope: dict[str, Any],
        *,
        operation: str,
        target: str,
        mode: str,
        actor: dict[str, str],
        action: Callable[[], Any],
        estimated_cost_usd: float = 0.0,
        payment: bool = False,
        approval_reference: str | None = None,
        request_digest: str | None = None,
        evidence: list[dict[str, Any]] | None = None,
    ):
        if actor != self.actor:
            raise SIProductionRuntimeUnavailable("execution actor differs from the locally proven AgentZ identity")
        started = _iso(datetime.now(timezone.utc))
        action_data: dict[str, Any] = {"operation": operation, "target": target, "mode": mode}
        if request_digest is not None:
            action_data["request_digest"] = request_digest
        action_digest = sha256_digest({
            "operation": operation, "target": target, "mode": mode,
            "request_digest": request_digest,
        })
        task_id = str(envelope.get("task_id", "unknown"))
        decision = AuthorizationDecision(
            str(uuid.uuid4()), task_id, False, ("remote authorization not completed",),
            started, "si-remote-policy-v1", action_digest,
        )
        local_receipt = EvidenceReceipt(
            str(uuid.uuid4()), task_id, decision.decision_id,
            str(envelope.get("requesting_principal", {}).get("subject", "unknown")),
            str(actor.get("subject", "unknown")), operation, target, action_digest,
            "denied", started, started, evidence=evidence if evidence is not None else [],
        )
        action_started = False
        try:
            now = datetime.now(timezone.utc)
            request_id = uuid.uuid4().hex
            request_body: dict[str, Any] = {
                "protocol_version": "1",
                "request_id": request_id,
                "audience": "authichain-si-broker",
                "agent_identity": dict(actor),
                "issued_at": _iso(now),
                "expires_at": _iso(now + timedelta(seconds=60)),
                "task_envelope": envelope,
                "action": action_data,
                "estimated_cost_usd": estimated_cost_usd,
                "payment": payment,
            }
            if approval_reference is not None:
                request_body["approval_reference"] = approval_reference
            signed = self._sign_request(
                "authichain-si-broker-request/1", request_body, "agent_signature"
            )
            try:
                authorized = self._post("/v1/authorize", signed)
            except PermissionError as exc:
                decision = AuthorizationDecision(
                    decision.decision_id, task_id, False, (str(exc),),
                    _iso(datetime.now(timezone.utc)), decision.policy_version, action_digest,
                )
                local_receipt.status = "denied"
                local_receipt.finished_at = _iso(datetime.now(timezone.utc))
                local_receipt.evidence.append({"kind": "si_broker_denial", "reason": str(exc)})
                self.audit.append(local_receipt)
                raise AuthorizationDenied(decision) from exc
            remote_decision = authorized.get("decision")
            signature = authorized.get("signature")
            if not isinstance(remote_decision, dict) or not isinstance(signature, str) or authorized.get("keyId") != self.broker_key_id:
                raise SIProductionRuntimeUnavailable("remote SI broker decision identity is invalid")
            if not _verify(
                self.broker_public,
                {"domain_separator": "authichain-si-broker-decision/1", "decision": remote_decision},
                signature,
            ):
                raise SIProductionRuntimeUnavailable("remote SI broker decision signature invalid")
            expected = {
                "protocol_version": "1", "request_id": request_id, "task_id": task_id,
                "operation": operation, "target": target, "mode": mode,
                "agent_subject": actor["subject"], "policy_version": "si-remote-policy-v1",
                "action_digest": action_digest, "decision": "ALLOW",
            }
            if any(remote_decision.get(k) != v for k, v in expected.items()):
                raise SIProductionRuntimeUnavailable("remote SI broker decision binding mismatch")
            expires = datetime.fromisoformat(str(remote_decision["expires_at"]).replace("Z", "+00:00"))
            evaluated_at = datetime.fromisoformat(str(remote_decision["evaluated_at"]).replace("Z", "+00:00"))
            if (expires <= datetime.now(timezone.utc) or expires > evaluated_at + timedelta(seconds=30)
                    or evaluated_at < datetime.now(timezone.utc) - timedelta(seconds=60)
                    or evaluated_at > datetime.now(timezone.utc) + timedelta(seconds=30)):

                raise SIProductionRuntimeUnavailable("remote SI broker decision expired or exceeded its 30-second validity window")
            receipt_id = str(remote_decision.get("receipt_id", ""))
            receipt_digest = str(remote_decision.get("receipt_digest", ""))
            dispatch_id = str(remote_decision.get("dispatch_id", ""))
            if (not receipt_id or not dispatch_id or len(dispatch_id) != 36 or len(receipt_digest) != 71
                    or not receipt_digest.startswith("sha256:")
                    or any(ch not in "0123456789abcdef" for ch in receipt_digest[7:])):
                raise SIProductionRuntimeUnavailable("remote SI broker decision receipt binding is incomplete")

            consume_now = datetime.now(timezone.utc)
            redemption_id = uuid.uuid4().hex
            consume_body: dict[str, Any] = {
                "protocol_version": "1", "audience": "authichain-si-broker",
                "request_id": redemption_id, "agent_identity": dict(actor),
                "issued_at": _iso(consume_now),
                "expires_at": _iso(min(expires, consume_now + timedelta(seconds=15))),
                "task_id": task_id, "action": action_data,
                "decision": remote_decision, "decision_signature": signature,
            }
            consume_signed = self._sign_request(
                "authichain-si-dispatch-consume/1", consume_body, "agent_signature"
            )
            consumed = self._post("/v1/dispatch/consume", consume_signed)
            ack, ack_signature = consumed.get("ack"), consumed.get("signature")
            if not isinstance(ack, dict) or not isinstance(ack_signature, str) or consumed.get("keyId") != self.broker_key_id:
                raise SIProductionRuntimeUnavailable("remote SI broker dispatch acknowledgement identity invalid")
            if not _verify(
                self.broker_public,
                {"domain_separator": "authichain-si-broker-dispatch-ack/1", "ack": ack},
                ack_signature,
            ):
                raise SIProductionRuntimeUnavailable("remote SI broker dispatch acknowledgement signature invalid")
            ack_expected = {
                "protocol_version": "1", "dispatch_id": dispatch_id,
                "request_id": request_id, "redemption_request_id": redemption_id,
                "agent_subject": actor["subject"], "receipt_id": receipt_id,
                "action_digest": action_digest,
            }
            if any(ack.get(k) != v for k, v in ack_expected.items()):
                raise SIProductionRuntimeUnavailable("remote SI broker dispatch acknowledgement binding mismatch")
            ack_expiry = datetime.fromisoformat(str(ack["expires_at"]).replace("Z", "+00:00"))
            ack_consumed = datetime.fromisoformat(str(ack["consumed_at"]).replace("Z", "+00:00"))
            if (ack_expiry <= datetime.now(timezone.utc) or ack_expiry > ack_consumed + timedelta(seconds=10)
                    or ack_consumed < datetime.now(timezone.utc) - timedelta(seconds=30)
                    or ack_consumed > datetime.now(timezone.utc) + timedelta(seconds=30)):

                raise SIProductionRuntimeUnavailable("remote SI broker dispatch acknowledgement expired or exceeded its 10-second validity window")

            decision = AuthorizationDecision(
                str(remote_decision["decision_id"]), task_id, True, (),
                str(remote_decision["evaluated_at"]), str(remote_decision["policy_version"]), action_digest,
            )
            local_receipt.decision_id = decision.decision_id
            local_receipt.status = "executed"
            local_receipt.evidence.extend([
                {
                    "kind": "authichain_si_broker_receipt",
                    "receipt_id": receipt_id, "receipt_digest": receipt_digest,
                    "decision_id": decision.decision_id, "dispatch_id": dispatch_id,
                    "decision_signature": signature,
                },
                {
                    "kind": "authichain_si_dispatch_ack",
                    "redemption_request_id": redemption_id, "ack_signature": ack_signature,
                    "expires_at": ack.get("expires_at"),
                },
            ])
            result = None
            error_type = None
            try:
                action_started = True
                result = action()
                local_receipt.result_digest = sha256_digest(result) if result is not None else None
                return result, decision, local_receipt
            except Exception as exc:
                error_type = type(exc).__name__
                local_receipt.status = "failed"
                local_receipt.error_type = error_type
                raise
            finally:
                local_receipt.finished_at = _iso(datetime.now(timezone.utc))
                self.audit.append(local_receipt)
        except AuthorizationDenied:
            raise
        except SIProductionRuntimeUnavailable:
            raise
        except Exception as exc:
            if action_started:
                raise
            raise SIProductionRuntimeUnavailable("remote SI authorization or dispatch redemption failed closed") from exc


class RemoteSIProductionRuntime:
    def __init__(self, broker: RemoteSIExecutionBroker, actor: dict[str, str]):
        self.broker = broker
        self.actor = dict(actor)

    def execute(self, envelope, *, operation, target, mode, action, estimated_cost_usd=0.0,
                payment=False, approval_reference=None, request_digest=None, evidence=None):
        return self.broker.execute(
            envelope, operation=operation, target=target, mode=mode, actor=self.actor,
            action=action, estimated_cost_usd=estimated_cost_usd, payment=payment,
            approval_reference=approval_reference, request_digest=request_digest, evidence=evidence,
        )

    def verify_plan_appraisal(self, *args, **kwargs) -> bool:
        # The independent broker owns the appraiser trust root and verifies the
        # signed appraisal itself. AgentZ must not self-certify this decision.
        return False

    def verify_dependency_receipt(self, *args, **kwargs) -> bool:
        # Until a remote evidence-receipt lookup endpoint exists, dependencies
        # remain HOLD rather than being accepted from local claims.
        return False

    def execute_reasoning_step(self, plan, step_id, envelope, action, **kwargs):
        from agentz.core.si_reasoner import SIExecutionAdapter
        adapter = SIExecutionAdapter(
            self.broker, self.actor,
            dependency_verifier=self.verify_dependency_receipt,
            appraisal_verifier=None,
            defer_appraisal_to_broker=True,
        )
        return adapter.execute_step(plan, step_id, envelope, action, **kwargs)


def build_remote_production_runtime() -> RemoteSIProductionRuntime:
    endpoint = os.environ.get("SI_BROKER_URL", "").strip()
    public_key = os.environ.get("SI_BROKER_PUBLIC_KEY", "").strip()
    key_dir = os.environ.get("AGENTZ_KEY_DIR", "").strip()
    if not endpoint or not public_key or not key_dir:
        raise SIProductionRuntimeUnavailable("SI_BROKER_URL, SI_BROKER_PUBLIC_KEY, and AGENTZ_KEY_DIR are required")
    status = identity_status()
    if (status.get("can_sign_as_self") is not True or status.get("trusts_own_signatures") is not True
            or status.get("did_key") != DID_KEY):
        raise SIProductionRuntimeUnavailable("AgentZ signing-key possession is not proven against its published DID")
    key_path = Path(key_dir) / KEY_FILE
    try:
        private_key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
    except Exception as exc:
        raise SIProductionRuntimeUnavailable("AgentZ signing key could not be loaded") from exc
    if not isinstance(private_key, Ed25519PrivateKey):
        raise SIProductionRuntimeUnavailable("AgentZ signing key must be Ed25519")
    if os.environ.get("SI_AUDIENCE", "agentz").strip() != "agentz":
        raise SIProductionRuntimeUnavailable("SI_AUDIENCE must remain the pinned AgentZ audience")
    actor = {"issuer": DID_WEB, "subject": AGENT_ID, "audience": "agentz", "key_id": DID_KEY}
    audit_path = Path(os.environ.get("SI_REMOTE_AUDIT_PATH", "agentz/logs/si-remote-receipts.jsonl"))
    audit = AuditRecorder(audit_path)
    broker = RemoteSIExecutionBroker(
        endpoint=endpoint, broker_public_key=public_key, actor=actor,
        private_key=private_key, audit=audit,
    )
    return RemoteSIProductionRuntime(broker, actor)
