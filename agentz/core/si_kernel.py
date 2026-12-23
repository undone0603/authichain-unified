"""Shared SI task validation, policy evaluation and execution boundary.

This module is deliberately independent of any planner or domain. Domain
adapters must submit an exact task/action to ExecutionBroker; planning output
never constitutes authorization.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import threading
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Protocol

from jsonschema import Draft202012Validator, FormatChecker

SCHEMA_PATH = Path(__file__).resolve().parents[1] / "schemas" / "si-task-envelope.v1.schema.json"
REQUEST_DIGEST_RE = re.compile(r"^sha256:[a-fA-F0-9]{64}$")

# In-process capability passed only by the SI-gated runner into a handler context.
_BROKER_EXECUTION_TOKEN = object()
class EnvelopeError(ValueError):
    pass


class AuthorizationDenied(PermissionError):
    def __init__(self, decision: "AuthorizationDecision"):
        self.decision = decision
        super().__init__("; ".join(decision.reasons) or "authorization denied")


class ReplayStore(Protocol):
    def consume(self, key: str) -> bool: ...


class InMemoryReplayStore:
    """Test/local single-process store. Production must inject a durable atomic store."""
    def __init__(self) -> None:
        self._seen: set[str] = set()
        self._lock = threading.Lock()

    def consume(self, key: str) -> bool:
        with self._lock:
            if key in self._seen:
                return False
            self._seen.add(key)
            return True


def canonical_json(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                      allow_nan=False).encode("utf-8")


def sha256_digest(value: Any) -> str:
    return "sha256:" + hashlib.sha256(canonical_json(value)).hexdigest()


def validate_task_envelope(envelope: dict, schema_path: Path = SCHEMA_PATH) -> dict:
    if not isinstance(envelope, dict):
        raise EnvelopeError("task envelope must be an object")
    try:
        schema = json.loads(schema_path.read_text(encoding="utf-8"))
        errors = sorted(Draft202012Validator(schema, format_checker=FormatChecker()).iter_errors(envelope),
                        key=lambda e: list(e.absolute_path))
    except (OSError, json.JSONDecodeError) as exc:
        raise EnvelopeError("task schema unavailable or invalid") from exc
    if errors:
        details = "; ".join(f"{'.'.join(map(str, e.absolute_path)) or '$'}: {e.message}"
                            for e in errors[:12])
        raise EnvelopeError(details)
    issued = _parse_time(envelope["issued_at"])
    expires = _parse_time(envelope["expires_at"])
    if expires <= issued:
        raise EnvelopeError("expires_at must be after issued_at")
    if not envelope.get("replay_guard"):
        raise EnvelopeError("replay_guard is required for execution")
    guard = envelope["replay_guard"]
    if guard.get("single_use") is not True or not (guard.get("nonce") or guard.get("idempotency_key")):
        raise EnvelopeError("single-use replay guard with nonce or idempotency key required")
    return json.loads(canonical_json(envelope))


def _parse_time(value: str) -> datetime:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            raise ValueError("timezone required")
        return parsed.astimezone(timezone.utc)
    except (TypeError, ValueError) as exc:
        raise EnvelopeError("timestamps must be timezone-aware ISO-8601") from exc


@dataclass(frozen=True)
class AuthorizationDecision:
    decision_id: str
    task_id: str
    allowed: bool
    reasons: tuple[str, ...]
    evaluated_at: str
    policy_version: str
    action_digest: str


@dataclass
class EvidenceReceipt:
    receipt_id: str
    task_id: str
    decision_id: str
    principal: str
    agent: str
    operation: str
    target: str
    action_digest: str
    status: str
    started_at: str
    finished_at: str
    result_digest: str | None = None
    error_type: str | None = None
    evidence: list[dict] = field(default_factory=list)
    receipt_digest: str = ""


class AuditRecorder:
    """Append-only JSONL receipt writer with per-record content digests.

    This is a local evidence sink, not a tamper-proof or distributed ledger.
    """
    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.Lock()

    def append(self, receipt: EvidenceReceipt) -> EvidenceReceipt:
        payload = asdict(receipt)
        payload["receipt_digest"] = ""
        receipt.receipt_digest = sha256_digest(payload)
        row = {**asdict(receipt), "recorded_at": datetime.now(timezone.utc).isoformat()}
        encoded = canonical_json(row) + b"\n"
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._lock:
            fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            try:
                os.write(fd, encoded)
                os.fsync(fd)
            finally:
                os.close(fd)
        return receipt


class PolicyEvaluator:
    def __init__(self, audience: str, *, principal_trusted: Callable[[dict], bool],
                 delegation_active: Callable[[dict], bool], approval_valid: Callable[[str, dict], bool],
                 task_authorized: Callable[[dict], bool] | None = None,
                 appraisal_valid: Callable[[dict, str, str, str, str | None], bool] | None = None,
                 policy_version: str = "si-policy-v1"):
        self.audience = audience
        self.principal_trusted = principal_trusted
        self.delegation_active = delegation_active
        self.approval_valid = approval_valid
        self.task_authorized = task_authorized
        self.appraisal_valid = appraisal_valid
        self.policy_version = policy_version

    def evaluate(self, envelope: dict, *, operation: str, target: str, mode: str,
                 actor: dict, estimated_cost_usd: float = 0.0,
                 payment: bool = False, approval_reference: str | None = None,
                 request_digest: str | None = None,
                 now: datetime | None = None) -> AuthorizationDecision:
        reasons: list[str] = []
        evaluated = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
        digest = sha256_digest({
            "operation": operation, "target": target, "mode": mode,
            "request_digest": request_digest,
        })
        try:
            task = validate_task_envelope(envelope)
        except EnvelopeError as exc:
            task = envelope if isinstance(envelope, dict) else {}
            reasons.append(f"invalid envelope: {exc}")
        if not reasons and self.task_authorized is not None:
            try:
                owner_authorized = self.task_authorized(task) is True
            except Exception:
                owner_authorized = False
            if not owner_authorized:
                reasons.append("owner-signed task envelope invalid or unavailable")
        if not reasons:
            issued, expires = _parse_time(task["issued_at"]), _parse_time(task["expires_at"])
            if evaluated < issued or evaluated >= expires:
                reasons.append("task is not currently valid")
            if task["requesting_principal"]["audience"] != self.audience:
                reasons.append("requesting principal audience mismatch")
            if task["executing_agent"]["audience"] != self.audience:
                reasons.append("executing agent audience mismatch")
            if actor != task["executing_agent"]:
                reasons.append("executing actor mismatch")
            try:
                principal_ok = self.principal_trusted(task["requesting_principal"]) is True
                agent_ok = self.principal_trusted(task["executing_agent"]) is True
            except Exception:
                principal_ok = agent_ok = False
            if not principal_ok:
                reasons.append("requesting principal is not trusted or trust status unavailable")
            if not agent_ok:
                reasons.append("executing agent is not trusted or trust status unavailable")
            delegation = task.get("delegation", {})
            chain = delegation.get("chain", [])
            if len(chain) > 1 and delegation.get("redelegation_allowed") is not True:
                reasons.append("redelegation is not authorized")
            if task["requesting_principal"] != task["executing_agent"] and not chain:
                reasons.append("delegation chain required")
            expected_delegator = task["requesting_principal"]
            required_scope = f"{operation}|{target}|{mode}"
            for link in chain:
                if link["delegator"] != expected_delegator:
                    reasons.append("delegation chain is not continuous")
                    break
                if required_scope not in link["scope"]:
                    reasons.append("delegation scope does not cover requested action")
                    break
                try:
                    link_expiry = _parse_time(link["expires_at"])
                    active = self.delegation_active(link) is True
                except Exception:
                    active = False
                    link_expiry = evaluated
                if not active or evaluated >= link_expiry:
                    reasons.append("delegation inactive, revoked, expired, or unknown")
                    break
                expected_delegator = link["delegate"]
            if chain and expected_delegator != task["executing_agent"]:
                reasons.append("delegation chain does not terminate at executing agent")
            payment_action = payment or any(token in operation.lower()
                for token in ("payment", "charge", "transfer", "purchase", "refund"))
            if mode in {"write", "execute"} or payment_action:
                if self.appraisal_valid is None:
                    reasons.append("independent AuthiChain appraisal verifier unavailable")
                else:
                    try:
                        appraisal_ok = self.appraisal_valid(
                            task, operation, target, mode, request_digest
                        ) is True
                    except Exception:
                        appraisal_ok = False
                    if not appraisal_ok:
                        reasons.append("independent AuthiChain appraisal missing or invalid")
            if (isinstance(estimated_cost_usd, bool) or not isinstance(estimated_cost_usd, (int, float))
                    or not math.isfinite(estimated_cost_usd) or estimated_cost_usd < 0
                    or estimated_cost_usd > float(task["spend_limit_usd"])):
                reasons.append("spend limit exceeded or cost is invalid")
            if payment_action and (not task["payment_authorized"] or estimated_cost_usd <= 0):
                reasons.append("payment not explicitly authorized")
            matching = [a for a in task["permitted_actions"]
                        if a["operation"] == operation and a["target"] == target and a["mode"] == mode]
            if len(matching) != 1:
                reasons.append("operation, target, and mode must match exactly one permitted action")
            if mode in {"write", "execute"} or payment_action:
                guard_digest = task.get("replay_guard", {}).get("request_digest")
                if not isinstance(request_digest, str) or not REQUEST_DIGEST_RE.fullmatch(request_digest):
                    reasons.append("high-consequence action requires a canonical request SHA-256 digest")
                if len(matching) != 1 or matching[0].get("request_digest") != request_digest:
                    reasons.append("request digest does not match the owner-permitted action")
                if guard_digest != request_digest:
                    reasons.append("request digest does not match the single-use replay guard")
            scope = set(task["human_approval"].get("approval_scope", []))
            required_scope_name = ("payment" if payment_action else
                "data_mutation" if mode == "write" else "other" if mode == "execute" else None)
            required = bool(task["human_approval"].get("required")) or required_scope_name is not None
            if required:
                if required_scope_name and required_scope_name not in scope:
                    reasons.append(f"human approval scope {required_scope_name} absent")
                if not approval_reference or approval_reference != task["human_approval"].get("approval_reference"):
                    reasons.append("scoped human approval reference missing")
                else:
                    try:
                        approval_ok = self.approval_valid(approval_reference, task) is True
                    except Exception:
                        approval_ok = False
                    if not approval_ok:
                        reasons.append("human approval is invalid or unverified")
        return AuthorizationDecision(str(uuid.uuid4()), str(task.get("task_id", "invalid")),
                                     not reasons, tuple(reasons), evaluated.isoformat(),
                                     self.policy_version, digest)


class ExecutionBroker:
    """Re-evaluates policy at dispatch, consumes replay guard, invokes, then receipts."""
    def __init__(self, evaluator: PolicyEvaluator, replay_store: ReplayStore, audit: AuditRecorder):
        self.evaluator, self.replay_store, self.audit = evaluator, replay_store, audit

    def execute(self, envelope: dict, *, operation: str, target: str, mode: str,
                actor: dict, action: Callable[[], Any], estimated_cost_usd: float = 0.0,
                payment: bool = False, approval_reference: str | None = None,
                request_digest: str | None = None,
                evidence: list[dict] | None = None) -> tuple[Any, AuthorizationDecision, EvidenceReceipt]:
        decision = self.evaluator.evaluate(
            envelope, operation=operation, target=target, mode=mode, actor=actor,
            estimated_cost_usd=estimated_cost_usd, payment=payment,
            approval_reference=approval_reference, request_digest=request_digest,
        )
        started = datetime.now(timezone.utc).isoformat()
        task = envelope if isinstance(envelope, dict) else {}
        guard = task.get("replay_guard", {})
        replay_key = canonical_json({
            "task_id": str(task.get("task_id", "")),
            "jti": str(guard.get("jti", "")),
            "nonce": str(guard.get("nonce") or guard.get("idempotency_key", "")),
        }).decode("utf-8")
        if decision.allowed and not self.replay_store.consume(replay_key):
            decision = AuthorizationDecision(decision.decision_id, decision.task_id, False,
                ("replayed task/action rejected",), decision.evaluated_at,
                decision.policy_version, decision.action_digest)
        result = None
        error_type = None
        status = "denied"
        if decision.allowed:
            intent_receipt = None
            # The production Supabase sink opts into write-ahead evidence. If
            # the intent cannot be durably sealed, the action is never invoked.
            if getattr(self.audit, "supports_write_ahead", False):
                intent_receipt = EvidenceReceipt(
                    str(uuid.uuid4()), decision.task_id, decision.decision_id,
                    str(envelope["requesting_principal"]["subject"]),
                    str(envelope["executing_agent"]["subject"]), operation, target,
                    decision.action_digest, "dispatching", started, started,
                    evidence=list(evidence or []),
                )
                self.audit.append(intent_receipt)
            try:
                result = action()
                # A handler returning an explicit failed/blocked outcome did
                # not complete successfully, even though the broker dispatched it.
                if isinstance(result, dict) and result.get("status") in {"failed", "blocked"}:
                    status = "failed"
                    error_type = "HandlerOutcome:" + str(result.get("status"))
                else:
                    status = "executed"
            except Exception as exc:
                error_type, status = type(exc).__name__, "failed"
                raise
            finally:
                finished = datetime.now(timezone.utc).isoformat()
                receipt_evidence = list(evidence or [])
                if intent_receipt is not None:
                    receipt_evidence.append({
                        "kind": "si_dispatch_intent_receipt",
                        "receipt_id": intent_receipt.receipt_id,
                        "receipt_digest": intent_receipt.receipt_digest,
                    })
                receipt = EvidenceReceipt(
                    str(uuid.uuid4()), decision.task_id, decision.decision_id,
                    str(envelope["requesting_principal"]["subject"]),
                    str(envelope["executing_agent"]["subject"]), operation, target,
                    decision.action_digest, status, started, finished,
                    sha256_digest(result) if result is not None else None, error_type,
                    receipt_evidence,
                )
                self.audit.append(receipt)
        else:
            receipt = EvidenceReceipt(
                str(uuid.uuid4()), decision.task_id, decision.decision_id,
                str(task.get("requesting_principal", {}).get("subject", "unknown")),
                str(task.get("executing_agent", {}).get("subject", "unknown")),
                operation, target, decision.action_digest, "denied", started,
                datetime.now(timezone.utc).isoformat(), evidence=evidence or [],
            )
            self.audit.append(receipt)
            raise AuthorizationDenied(decision)
        return result, decision, receipt
