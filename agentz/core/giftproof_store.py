"""Durable, tenant-isolated, actor-authenticated store for GiftProof.

Preserves `agentz/core/giftproof.py` untouched while adding:
  - HMAC-SHA256 actor authentication & agent quarantine/revocation (`ActorRegistry`)
  - Append-only SQLite persistence with hash chaining and unique `idempotency_key`
  - Strict separation of all 4 funding origins (never relabeling contributions as earned revenue)
  - Full support for all 14 lifecycle & failure/refund scenarios
  - Canonical audit bundle export verifiable offline by `scripts/verification/giftproof_verifier.py`

Zero real payment credentials or private keys are accepted or stored here.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import sqlite3
from datetime import datetime, timezone
from typing import Any

GENESIS = "0" * 64

FUNDING_ORIGINS = frozenset({
    "earned_service",
    "voluntary_contribution",
    "owner_provided",
    "merchant_incentive",
})

FORBIDDEN_CREDENTIAL_KEYS = frozenset({
    "card_number",
    "cvv",
    "cvc",
    "pan",
    "bank_account",
    "routing_number",
    "reusable_payment_token",
    "stripe_secret",
    "private_key",
})

MAX_PER_PURCHASE_MINOR = 100_000  # USD 1,000.00
MAX_CUMULATIVE_MINOR = 500_000  # USD 5,000.00


class GiftProofStoreError(ValueError):
    """Lifecycle, authorization, integrity, or funding-origin invariant violated."""


def canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def compute_event_hash(
    *,
    sequence: int,
    event_type: str,
    actor_role: str,
    actor_id: str,
    amount_minor: int | None,
    evidence: dict[str, Any],
    occurred_at: str,
    previous_hash: str,
) -> str:
    payload = {
        "sequence": sequence,
        "event_type": event_type,
        "actor_role": actor_role,
        "actor_id": actor_id,
        "amount_minor": amount_minor,
        "evidence": evidence,
        "occurred_at": occurred_at,
        "previous_hash": previous_hash,
    }
    return sha256_hex(canonical_json(payload))


def _find_forbidden_keys(obj: Any) -> list[str]:
    hits: list[str] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            if str(k).strip().lower() in FORBIDDEN_CREDENTIAL_KEYS:
                hits.append(str(k))
            hits.extend(_find_forbidden_keys(v))
    elif isinstance(obj, list):
        for item in obj:
            hits.extend(_find_forbidden_keys(item))
    return hits


def _parse_iso(ts: str) -> datetime | None:
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


class ActorRegistry:
    """Authenticates actors via detached HMAC-SHA256 envelopes and supports quarantine."""

    def __init__(self) -> None:
        self._actors: dict[str, tuple[str, bytes]] = {}
        self._revoked: set[str] = set()

    def register(self, actor_id: str, role: str, secret: bytes) -> None:
        if not actor_id.strip() or not role.strip():
            raise GiftProofStoreError("actor_id and role are required")
        if not isinstance(secret, (bytes, bytearray)) or len(secret) < 16:
            raise GiftProofStoreError("actor secret must be at least 16 bytes")
        self._actors[actor_id] = (role, bytes(secret))

    def revoke_actor(self, actor_id: str) -> None:
        self._revoked.add(actor_id)

    def quarantine_agent(self, agent_id: str) -> None:
        self._revoked.add(agent_id)

    def is_revoked(self, actor_id: str) -> bool:
        return actor_id in self._revoked

    def sign_envelope(self, actor_id: str, event_type: str, evidence: dict[str, Any]) -> str:
        if actor_id not in self._actors:
            raise GiftProofStoreError("unknown_actor")
        _, secret = self._actors[actor_id]
        msg = canonical_json({"actor_id": actor_id, "event_type": event_type, "evidence": evidence}).encode("utf-8")
        return hmac.new(secret, msg, hashlib.sha256).hexdigest()

    def verify_envelope(self, actor_id: str, expected_role: str, event_type: str, evidence: dict[str, Any], signature: str) -> None:
        if actor_id in self._revoked:
            raise PermissionError(f"actor_revoked_or_quarantined:{actor_id}")
        entry = self._actors.get(actor_id)
        if entry is None:
            raise PermissionError(f"unknown_actor:{actor_id}")
        role, secret = entry
        if role != expected_role:
            raise PermissionError(f"role_mismatch:{role}!={expected_role}")
        expected = self.sign_envelope(actor_id, event_type, evidence)
        if not isinstance(signature, str) or not hmac.compare_digest(expected, signature.lower()):
            raise PermissionError("invalid_actor_signature")


ALLOWED_TRANSITIONS: dict[str | None, frozenset[str]] = {
    None: frozenset({"work_accepted", "work_rejected"}),
    "work_accepted": frozenset({"payment_settled"}),
    "work_rejected": frozenset(),
    "payment_settled": frozenset({"gift_fund_allocated"}),
    "gift_fund_allocated": frozenset({"gift_proposed", "authorization_revoked"}),
    "gift_proposed": frozenset({"gift_approved", "authorization_revoked"}),
    "gift_approved": frozenset({"purchase_settled", "authorization_revoked"}),
    "authorization_revoked": frozenset(),
    "purchase_settled": frozenset({
        "fulfillment_confirmed",
        "order_creation_failed",
        "fulfillment_failed",
        "purchase_partially_refunded",
        "purchase_refunded",
    }),
    "order_creation_failed": frozenset({"purchase_partially_refunded", "purchase_refunded"}),
    "fulfillment_failed": frozenset({"purchase_partially_refunded", "purchase_refunded"}),
    "fulfillment_confirmed": frozenset({"purchase_partially_refunded", "purchase_refunded"}),
    "purchase_partially_refunded": frozenset({"purchase_partially_refunded", "purchase_refunded"}),
    "purchase_refunded": frozenset(),
}

EVENT_ROLES: dict[str, str] = {
    "work_accepted": "buyer",
    "work_rejected": "buyer",
    "payment_settled": "independent_verifier",
    "gift_fund_allocated": "owner",
    "gift_proposed": "agent",
    "gift_approved": "owner",
    "authorization_revoked": "owner",
    "purchase_settled": "commerce_adapter",
    "order_creation_failed": "commerce_adapter",
    "fulfillment_confirmed": "fulfillment_verifier",
    "fulfillment_failed": "fulfillment_verifier",
    "purchase_partially_refunded": "payment_provider",
    "purchase_refunded": "payment_provider",
}


class DurableGiftProofStore:
    """Append-only SQLite GiftProof store with tenant isolation and 14 lifecycle scenarios."""

    def __init__(self, db_path: str = ":memory:", *, registry: ActorRegistry | None = None) -> None:
        self.conn = sqlite3.connect(db_path)
        self.conn.row_factory = sqlite3.Row
        self.registry = registry or ActorRegistry()
        self._init_schema()

    def close(self) -> None:
        self.conn.close()

    def _init_schema(self) -> None:
        self.conn.executescript("""
            CREATE TABLE IF NOT EXISTS giftproof_cases (
                case_id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                funding_origin TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS giftproof_events (
                case_id TEXT NOT NULL,
                sequence INTEGER NOT NULL,
                event_type TEXT NOT NULL,
                actor_role TEXT NOT NULL,
                actor_id TEXT NOT NULL,
                amount_minor INTEGER,
                evidence_json TEXT NOT NULL,
                occurred_at TEXT NOT NULL,
                previous_hash TEXT NOT NULL,
                event_hash TEXT NOT NULL,
                idempotency_key TEXT NOT NULL UNIQUE,
                PRIMARY KEY (case_id, sequence)
            );
        """)
        self.conn.commit()

    def _now_iso(self) -> str:
        return datetime.now(timezone.utc).isoformat()

    def create_case(self, case_id: str, owner_id: str, agent_id: str, funding_origin: str = "earned_service") -> dict[str, Any]:
        if funding_origin not in FUNDING_ORIGINS:
            raise GiftProofStoreError(f"invalid_funding_origin:{funding_origin}")
        if owner_id == agent_id:
            raise GiftProofStoreError("agent_cannot_be_owner")
        ts = self._now_iso()
        self.conn.execute(
            "INSERT INTO giftproof_cases (case_id, owner_id, agent_id, funding_origin, created_at) VALUES (?, ?, ?, ?, ?)",
            (case_id, owner_id, agent_id, funding_origin, ts),
        )
        self.conn.commit()
        return {"case_id": case_id, "owner_id": owner_id, "agent_id": agent_id, "funding_origin": funding_origin}

    def _get_case(self, case_id: str, requesting_owner_id: str | None = None) -> sqlite3.Row:
        row = self.conn.execute("SELECT * FROM giftproof_cases WHERE case_id = ?", (case_id,)).fetchone()
        if row is None:
            raise KeyError(f"case_not_found:{case_id}")
        if requesting_owner_id is not None and row["owner_id"] != requesting_owner_id:
            raise PermissionError("cross_tenant_access_denied")
        return row

    def _load_events(self, case_id: str) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            "SELECT * FROM giftproof_events WHERE case_id = ? ORDER BY sequence ASC",
            (case_id,),
        ).fetchall()
        return [
            {
                "sequence": r["sequence"],
                "event_type": r["event_type"],
                "actor_role": r["actor_role"],
                "actor_id": r["actor_id"],
                "amount_minor": r["amount_minor"],
                "evidence": json.loads(r["evidence_json"]),
                "occurred_at": r["occurred_at"],
                "previous_hash": r["previous_hash"],
                "event_hash": r["event_hash"],
            }
            for r in rows
        ]

    def _latest(self, events: list[dict[str, Any]], event_type: str) -> dict[str, Any] | None:
        for ev in reversed(events):
            if ev["event_type"] == event_type:
                return ev
        return None

    def append_event(
        self,
        case_id: str,
        event_type: str,
        *,
        actor_role: str,
        actor_id: str,
        actor_signature: str,
        evidence: dict[str, Any],
        idempotency_key: str,
        amount_minor: int | None = None,
        occurred_at: str | None = None,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        case = self._get_case(case_id)
        if _find_forbidden_keys(evidence):
            raise GiftProofStoreError("forbidden_credential_field_present")
        if event_type not in EVENT_ROLES:
            raise GiftProofStoreError(f"unknown_event_type:{event_type}")
        expected_role = EVENT_ROLES[event_type]
        if actor_role != expected_role:
            raise PermissionError(f"role_mismatch:{actor_role}!={expected_role}")

        # Authenticate actor & check quarantine/revocation.
        self.registry.verify_envelope(actor_id, expected_role, event_type, evidence, actor_signature)
        if self.registry.is_revoked(case["agent_id"]) and actor_role == "agent":
            raise PermissionError("agent_quarantined")
        if actor_role == "owner" and actor_id != case["owner_id"]:
            raise PermissionError("owner_mismatch")

        events = self._load_events(case_id)
        current_state = events[-1]["event_type"] if events else None
        if event_type not in ALLOWED_TRANSITIONS.get(current_state, frozenset()):
            raise GiftProofStoreError(f"invalid_transition:{current_state}->{event_type}")

        ts_now = now or datetime.now(timezone.utc)
        if ts_now.tzinfo is None:
            ts_now = ts_now.replace(tzinfo=timezone.utc)

        # Scenario-specific fail-closed validations.
        if event_type == "payment_settled":
            if evidence.get("settlement_status") != "settled":
                raise GiftProofStoreError("payment_not_settled")
            if evidence.get("verification_passed") is not True:
                raise GiftProofStoreError("settlement_verification_failed")
            if evidence.get("source_type") != case["funding_origin"]:
                raise GiftProofStoreError("funding_origin_mismatch")
            if not isinstance(amount_minor, int) or amount_minor <= 0:
                raise GiftProofStoreError("invalid_settlement_amount")

        elif event_type == "gift_fund_allocated":
            settled = self._latest(events, "payment_settled")
            if not isinstance(amount_minor, int) or amount_minor <= 0:
                raise GiftProofStoreError("invalid_allocation_amount")
            if settled and amount_minor > (settled["amount_minor"] or 0):
                raise GiftProofStoreError("allocation_exceeds_settled_funds")
            if amount_minor > MAX_CUMULATIVE_MINOR:
                raise GiftProofStoreError("allocation_exceeds_global_cap")

        elif event_type == "gift_proposed":
            alloc = self._latest(events, "gift_fund_allocated")
            if not isinstance(amount_minor, int) or amount_minor <= 0:
                raise GiftProofStoreError("invalid_proposal_amount")
            if amount_minor > MAX_PER_PURCHASE_MINOR:
                raise GiftProofStoreError("proposal_exceeds_per_purchase_cap")
            if alloc and amount_minor > (alloc["amount_minor"] or 0):
                raise GiftProofStoreError("proposal_exceeds_allocation")

        elif event_type == "gift_approved":
            proposed = self._latest(events, "gift_proposed")
            if proposed is None or amount_minor != proposed["amount_minor"]:
                raise GiftProofStoreError("approval_price_mismatch")
            for k in ("merchant", "product_snapshot_sha256"):
                if evidence.get(k) != proposed["evidence"].get(k):
                    raise GiftProofStoreError(f"approval_{k}_mismatch")
            exp_raw = evidence.get("approval_expires_at")
            if exp_raw:
                exp_dt = _parse_iso(str(exp_raw))
                if exp_dt is None or exp_dt <= ts_now:
                    raise GiftProofStoreError("approval_expired")

        elif event_type == "purchase_settled":
            approved = self._latest(events, "gift_approved")
            if approved is None:
                raise GiftProofStoreError("missing_owner_approval")
            exp_raw = approved["evidence"].get("approval_expires_at")
            if exp_raw:
                exp_dt = _parse_iso(str(exp_raw))
                if exp_dt is None or exp_dt <= ts_now:
                    raise GiftProofStoreError("owner_approval_expired")
            if amount_minor != approved["amount_minor"]:
                raise GiftProofStoreError("purchase_price_changed_after_approval")
            for k in ("merchant", "product_snapshot_sha256"):
                if evidence.get(k) != approved["evidence"].get(k):
                    raise GiftProofStoreError(f"merchant_or_product_substitution:{k}")

        elif event_type in ("purchase_partially_refunded", "purchase_refunded"):
            purchased = self._latest(events, "purchase_settled")
            if purchased is None or not isinstance(amount_minor, int) or amount_minor <= 0:
                raise GiftProofStoreError("invalid_refund")
            prior_refunds = sum(
                ev["amount_minor"] or 0
                for ev in events
                if ev["event_type"] in ("purchase_partially_refunded", "purchase_refunded")
            )
            total_refunded = prior_refunds + amount_minor
            orig = purchased["amount_minor"] or 0
            if total_refunded > orig:
                raise GiftProofStoreError("refund_exceeds_purchase")
            if event_type == "purchase_partially_refunded" and total_refunded >= orig:
                raise GiftProofStoreError("use_full_refund_event_type")
            if event_type == "purchase_refunded" and total_refunded != orig:
                raise GiftProofStoreError("full_refund_must_equal_remaining_balance")

        seq = len(events) + 1
        prev_hash = events[-1]["event_hash"] if events else GENESIS
        ts = occurred_at or ts_now.isoformat()
        ev_hash = compute_event_hash(
            sequence=seq,
            event_type=event_type,
            actor_role=actor_role,
            actor_id=actor_id,
            amount_minor=amount_minor,
            evidence=evidence,
            occurred_at=ts,
            previous_hash=prev_hash,
        )
        try:
            self.conn.execute(
                """INSERT INTO giftproof_events
                   (case_id, sequence, event_type, actor_role, actor_id, amount_minor,
                    evidence_json, occurred_at, previous_hash, event_hash, idempotency_key)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    case_id, seq, event_type, actor_role, actor_id, amount_minor,
                    json.dumps(evidence, sort_keys=True), ts, prev_hash, ev_hash, idempotency_key,
                ),
            )
            self.conn.commit()
        except sqlite3.IntegrityError as exc:
            raise GiftProofStoreError("duplicate_idempotency_key") from exc

        return {
            "sequence": seq,
            "event_type": event_type,
            "actor_role": actor_role,
            "actor_id": actor_id,
            "amount_minor": amount_minor,
            "evidence": evidence,
            "occurred_at": ts,
            "previous_hash": prev_hash,
            "event_hash": ev_hash,
        }

    def export_audit_bundle(self, owner_id: str, case_id: str) -> dict[str, Any]:
        case = self._get_case(case_id, requesting_owner_id=owner_id)
        events = self._load_events(case_id)
        head = events[-1]["event_hash"] if events else GENESIS
        bundle: dict[str, Any] = {
            "protocol": "giftproof/v1",
            "case_id": case["case_id"],
            "owner_id": case["owner_id"],
            "agent_id": case["agent_id"],
            "funding_origin": case["funding_origin"],
            "event_count": len(events),
            "head_hash": head,
            "events": events,
            "live_checkout_enabled": False,
            "independent_verification": False,
        }
        bundle["bundle_sha256"] = sha256_hex(canonical_json(bundle))
        return bundle
