"""GiftProof: proof-carrying earned-work-to-gift lifecycle reference model.

This module validates the order and evidence shape of a single gift case.
It does not authenticate callers, verify provider signatures, custody funds,
or prove that a referenced external event is true. Those checks belong to
AuthiChain policy enforcement and independently operated provider verifiers.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import Any


GENESIS = "0" * 64


class GiftProofError(ValueError):
    """A lifecycle transition or evidence requirement was not satisfied."""


@dataclass(frozen=True)
class GiftProofEvent:
    sequence: int
    event_type: str
    actor_role: str
    actor_id: str
    amount_minor: int | None
    evidence: dict[str, Any]
    occurred_at: str
    previous_hash: str
    event_hash: str


_TRANSITIONS = {
    None: ("work_accepted",),
    "work_accepted": ("payment_settled",),
    "payment_settled": ("gift_fund_allocated",),
    "gift_fund_allocated": ("gift_proposed",),
    "gift_proposed": ("gift_approved",),
    "gift_approved": ("purchase_settled",),
    "purchase_settled": ("fulfillment_confirmed", "purchase_refunded"),
    "fulfillment_confirmed": ("purchase_refunded",),
}

_ROLES = {
    "work_accepted": "buyer",
    "payment_settled": "independent_verifier",
    "gift_fund_allocated": "owner",
    "gift_proposed": "agent",
    "gift_approved": "owner",
    "purchase_settled": "commerce_adapter",
    "fulfillment_confirmed": "fulfillment_verifier",
    "purchase_refunded": "payment_provider",
}


def _canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _required(evidence: dict[str, Any], fields: tuple[str, ...], event_type: str) -> None:
    missing = [field for field in fields if not isinstance(evidence.get(field), str) or not evidence[field].strip()]
    if missing:
        raise GiftProofError(f"{event_type} missing evidence: {', '.join(missing)}")


class GiftProofLedger:
    """Append-only, hash-linked lifecycle for one earned-work-funded gift.

    Amounts are integer minor units. Each event records the actor role and
    source references; production callers must authenticate those actors
    independently before invoking this model.
    """

    def __init__(self) -> None:
        self.events: list[GiftProofEvent] = []

    @property
    def state(self) -> str | None:
        return self.events[-1].event_type if self.events else None

    def _last_amount(self, event_type: str) -> int:
        for event in reversed(self.events):
            if event.event_type == event_type and event.amount_minor is not None:
                return event.amount_minor
        raise GiftProofError(f"missing prior amount for {event_type}")

    def append(
        self,
        event_type: str,
        *,
        actor_role: str,
        actor_id: str,
        evidence: dict[str, Any],
        amount_minor: int | None = None,
        occurred_at: str | None = None,
    ) -> GiftProofEvent:
        allowed = _TRANSITIONS.get(self.state, ())
        if event_type not in allowed:
            raise GiftProofError(f"transition {self.state!r} -> {event_type!r} is not allowed")
        if _ROLES.get(event_type) != actor_role:
            raise GiftProofError(f"{event_type} requires actor role {_ROLES[event_type]!r}")
        if not isinstance(actor_id, str) or not actor_id.strip():
            raise GiftProofError("actor_id is required")
        if not isinstance(evidence, dict):
            raise GiftProofError("evidence must be an object")
        if amount_minor is not None and (not isinstance(amount_minor, int) or isinstance(amount_minor, bool) or amount_minor <= 0):
            raise GiftProofError("amount_minor must be a positive integer")

        requirements = {
            "work_accepted": ("work_reference", "acceptance_reference", "deliverable_sha256"),
            "payment_settled": ("source_type", "job_reference", "provider", "transaction_reference", "proof_sha256", "verifier_id", "verification_method"),
            "gift_fund_allocated": ("owner_authorization_reference", "allocation_policy_sha256"),
            "gift_proposed": ("product_url", "product_snapshot_sha256", "return_policy_sha256"),
            "gift_approved": ("owner_approval_reference",),
            "purchase_settled": ("merchant_order_reference", "payment_reference", "idempotency_key"),
            "fulfillment_confirmed": ("fulfillment_reference", "fulfillment_evidence_sha256"),
            "purchase_refunded": ("provider_refund_reference", "refund_proof_sha256"),
        }
        _required(evidence, requirements[event_type], event_type)

        if event_type == "payment_settled":
            if evidence["source_type"] != "earned_service":
                raise GiftProofError("this GiftProof flow only credits accepted earned-service revenue")
            if evidence.get("settlement_status") != "settled":
                raise GiftProofError("payment must be independently verified as settled")
            if amount_minor is None:
                raise GiftProofError("settled payment amount is required")
        elif event_type == "gift_fund_allocated":
            settled = self._last_amount("payment_settled")
            if amount_minor is None or amount_minor > settled:
                raise GiftProofError("gift allocation must be positive and no greater than settled earned revenue")
        elif event_type == "gift_proposed":
            if amount_minor is None:
                raise GiftProofError("proposed gift total is required")
            allocation = self._last_amount("gift_fund_allocated")
            if amount_minor > allocation:
                raise GiftProofError("proposed gift exceeds the allocated gift fund")
        elif event_type == "gift_approved":
            proposed = self._last_amount("gift_proposed")
            if amount_minor != proposed:
                raise GiftProofError("owner approval must bind the exact proposed total")
        elif event_type == "purchase_settled":
            approved = self._last_amount("gift_approved")
            if amount_minor != approved:
                raise GiftProofError("purchase settlement must match the exact owner-approved total")
        elif event_type == "purchase_refunded":
            purchased = self._last_amount("purchase_settled")
            if amount_minor is None or amount_minor > purchased:
                raise GiftProofError("refund amount must be positive and no greater than purchase settlement")

        timestamp = occurred_at or datetime.now(timezone.utc).isoformat()
        previous_hash = self.events[-1].event_hash if self.events else GENESIS
        payload = {
            "sequence": len(self.events) + 1,
            "event_type": event_type,
            "actor_role": actor_role,
            "actor_id": actor_id,
            "amount_minor": amount_minor,
            "evidence": evidence,
            "occurred_at": timestamp,
            "previous_hash": previous_hash,
        }
        event_hash = _sha256(_canonical(payload))
        event = GiftProofEvent(**payload, event_hash=event_hash)
        self.events.append(event)
        return event

    def verify_chain(self) -> dict[str, Any]:
        previous_hash = GENESIS
        for index, event in enumerate(self.events, start=1):
            payload = asdict(event)
            event_hash = payload.pop("event_hash")
            if event.sequence != index or event.previous_hash != previous_hash:
                return {"valid": False, "event_count": len(self.events), "failed_sequence": index}
            if _sha256(_canonical(payload)) != event_hash:
                return {"valid": False, "event_count": len(self.events), "failed_sequence": index}
            previous_hash = event_hash
        return {
            "valid": True,
            "event_count": len(self.events),
            "head_sha256": previous_hash,
            "state": self.state,
            "claim_limit": "Hash linkage detects alteration; it does not independently authenticate source events or actor identities.",
        }

    def export(self) -> dict[str, Any]:
        return {
            "schema": "giftproof.lifecycle.v1",
            "events": [asdict(event) for event in self.events],
            "verification": self.verify_chain(),
        }
