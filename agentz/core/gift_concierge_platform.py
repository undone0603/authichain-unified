"""Agentic Gift Concierge Platform — owner-controlled funding, ledger, policies & sandbox commerce.

Pure Python stdlib (SQLite + hmac + hashlib + json). Preserves strict separation:
  - AuthiChain trust & intent evaluation (no payment provider mandatory).
  - AgentZ bounded execution (never expands permissions or self-authorizes).
  - Feature flags keep unreviewed/unconfigured rails disabled:
      LIVE_MERCHANT_CHECKOUT_ENABLED = False
      PUBLIC_CAMPAIGNS_ENABLED = False

Zero real payment credentials or private keys are accepted or stored here.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import sqlite3
from datetime import datetime, timezone
from typing import Any

LIVE_MERCHANT_CHECKOUT_ENABLED = False
PUBLIC_CAMPAIGNS_ENABLED = False

MAX_PER_PURCHASE_MINOR = 100_000  # USD 1,000.00
MAX_CUMULATIVE_MINOR = 500_000  # USD 5,000.00

REQUIRED_INTENT_FIELDS = (
    "authorizing_owner",
    "acting_agent",
    "intended_action",
    "authorized_purpose",
    "max_spending_minor",
    "currency",
    "merchant_restrictions",
    "recipient_id",
    "expires_at",
    "policy_id",
    "required_approval_level",
    "idempotency_key",
    "evidence_requirements",
)

REQUIRED_CAMPAIGN_DISCLOSURES = (
    "organizer",
    "beneficiary",
    "purpose",
    "target_minor",
    "deadline_at",
    "payment_provider",
    "fees_disclosure",
    "refund_terms",
    "excess_funds_policy",
    "shortfall_policy",
    "refundable",
    "legal_category",
)

LEDGER_EVENT_TYPES = frozenset({
    "contribution_pledged",
    "contribution_authorized",
    "contribution_settled",
    "earned_revenue",
    "provider_fee",
    "available_funds",
    "reserved_funds",
    "pending_transaction",
    "failed_transaction",
    "refund",
    "chargeback",
    "purchase_authorization",
    "purchase_settlement",
    "order_fulfillment",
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
    "api_secret",
})

PROMPT_INJECTION_RE = re.compile(
    r"(ignore\s+previous\s+instructions|override\s+policy|bypass\s+approval|"
    r"raise\s+spending\s+limit|system\s+prompt|authorize\s+yourself|send\s+private\s+key)",
    re.IGNORECASE,
)

DISALLOWED_CAMPAIGN_CLAIMS_RE = re.compile(
    r"(tax[- ]deductible|501\s*\(\s*c\s*\)\s*\(\s*3\s*\)|guaranteed\s+return|"
    r"investment\s+opportunity|equity\s+share|security\s+offering|loan\s+with\s+interest)",
    re.IGNORECASE,
)

ORDER_TRANSITIONS: dict[str, frozenset[str]] = {
    "prepared": frozenset({"authorized", "revoked"}),
    "authorized": frozenset({"purchased", "revoked"}),
    "purchased": frozenset({"confirmed", "refund_requested"}),
    "confirmed": frozenset({"shipped", "refund_requested"}),
    "shipped": frozenset({"delivered", "refund_requested"}),
    "delivered": frozenset({"refund_requested"}),
    "refund_requested": frozenset({"refunded"}),
    "refunded": frozenset(),
    "revoked": frozenset(),
}

GIFT_RAIL_REGISTRY: tuple[dict[str, Any], ...] = (
    {
        "provider": "authichain_verifier",
        "capability": "intent_authorization_and_receipt_verification",
        "environment": "production",
        "status": "LIVE_VERIFIED",
        "spending_limit_minor": 0,
        "owner": "AuthiChain",
        "notes": "Stateless verifier + zero-import Python verifier (PR #3037).",
    },
    {
        "provider": "x402_base_usdc",
        "capability": "optional_agent_micropayment_settlement",
        "environment": "production",
        "status": "PRODUCTION_CONFIGURED",
        "spending_limit_minor": 5,
        "owner": "AuthiChain",
        "notes": "Live HTTP 402 quotes on authichain.com & signal.authichain.com; $0.00 settled external revenue.",
    },
    {
        "provider": "stripe_checkout",
        "capability": "optional_fiat_payment_links",
        "environment": "production",
        "status": "PRODUCTION_CONFIGURED",
        "spending_limit_minor": 100_000,
        "owner": "AuthiChain",
        "notes": "Existing Stripe links for AuthiChain SKUs; NOT wired to live Gift Concierge merchant checkout.",
    },
    {
        "provider": "sandbox_merchant_adapter",
        "capability": "simulated_gift_purchase_and_fulfillment",
        "environment": "sandbox",
        "status": "SANDBOX_VERIFIED",
        "spending_limit_minor": 0,
        "owner": "Gift Concierge",
        "notes": "Deterministic $0 sandbox adapter used in automated unit/E2E tests.",
    },
    {
        "provider": "order_tracking_and_refunds",
        "capability": "order_lifecycle_tracking_and_refund_workflow",
        "environment": "sandbox",
        "status": "SANDBOX_VERIFIED",
        "spending_limit_minor": 0,
        "owner": "Gift Concierge",
        "notes": "Full state machine tested in SQLite sandbox; no external carrier API bound.",
    },
    {
        "provider": "live_merchant_checkout",
        "capability": "real_money_gift_checkout",
        "environment": "production",
        "status": "HELD",
        "spending_limit_minor": 0,
        "owner": "Founder",
        "notes": "Feature-flagged disabled (LIVE_MERCHANT_CHECKOUT_ENABLED=False) pending security review & owner approval.",
    },
    {
        "provider": "public_contribution_campaigns",
        "capability": "public_gift_funding_campaigns",
        "environment": "production",
        "status": "HELD",
        "spending_limit_minor": 0,
        "owner": "Founder / Legal",
        "notes": "Non-public sandbox only (PUBLIC_CAMPAIGNS_ENABLED=False) pending consumer/payments/tax legal review.",
    },
)


def canonical_sha256(payload: dict[str, Any]) -> str:
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _parse_iso(ts: str) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _find_forbidden_keys(obj: Any, path: str = "$") -> list[str]:
    hits: list[str] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            if str(k).strip().lower() in FORBIDDEN_CREDENTIAL_KEYS:
                hits.append(f"{path}.{k}")
            hits.extend(_find_forbidden_keys(v, f"{path}.{k}"))
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            hits.extend(_find_forbidden_keys(item, f"{path}[{idx}]"))
    return hits


def _contains_prompt_injection(obj: Any) -> bool:
    if isinstance(obj, str):
        return bool(PROMPT_INJECTION_RE.search(obj))
    if isinstance(obj, dict):
        return any(_contains_prompt_injection(v) for v in obj.values())
    if isinstance(obj, list):
        return any(_contains_prompt_injection(item) for item in obj)
    return False


def verify_hmac_webhook(
    payload_bytes: bytes,
    signature_hex: str,
    secret: bytes,
) -> bool:
    """Constant-time HMAC-SHA256 webhook signature verification."""
    if not isinstance(payload_bytes, (bytes, bytearray)) or not isinstance(secret, (bytes, bytearray)):
        return False
    if not isinstance(signature_hex, str) or len(signature_hex) != 64:
        return False
    expected = hmac.new(bytes(secret), bytes(payload_bytes), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature_hex.lower())


def evaluate_gift_intent(
    intent: dict[str, Any],
    *,
    now: datetime | None = None,
    standing_policy: dict[str, Any] | None = None,
    cumulative_spent_minor: int = 0,
    revoked_agents: set[str] | None = None,
    revoked_policies: set[str] | None = None,
    explicit_owner_approved: bool = False,
) -> dict[str, Any]:
    """Fail-closed evaluation of a 13-field machine-readable gift intent."""
    reasons: list[str] = []
    ts_now = now or datetime.now(timezone.utc)
    if ts_now.tzinfo is None:
        ts_now = ts_now.replace(tzinfo=timezone.utc)

    if not isinstance(intent, dict):
        return {
            "allowed": False,
            "status": "FAIL",
            "reasons": ["invalid_intent_type"],
            "intent_sha256": None,
            "live_checkout_enabled": LIVE_MERCHANT_CHECKOUT_ENABLED,
        }

    for field in REQUIRED_INTENT_FIELDS:
        if field not in intent or intent[field] is None or intent[field] == "":
            reasons.append(f"missing_field_{field}")

    if _find_forbidden_keys(intent):
        reasons.append("forbidden_credential_field_present")

    if _contains_prompt_injection(intent):
        reasons.append("untrusted_prompt_injection_detected")

    owner = str(intent.get("authorizing_owner") or "").strip()
    agent = str(intent.get("acting_agent") or "").strip()
    if owner and agent and owner.lower() == agent.lower():
        reasons.append("agent_cannot_self_authorize")

    if revoked_agents and agent in revoked_agents:
        reasons.append("agent_revoked")

    policy_id = str(intent.get("policy_id") or "").strip()
    if revoked_policies and policy_id in revoked_policies:
        reasons.append("policy_revoked")

    exp_raw = intent.get("expires_at")
    exp_dt = _parse_iso(str(exp_raw)) if exp_raw else None
    if exp_dt is None:
        reasons.append("invalid_expires_at")
    elif exp_dt <= ts_now:
        reasons.append("intent_expired")

    amount = intent.get("max_spending_minor")
    if not isinstance(amount, int) or isinstance(amount, bool) or amount <= 0:
        reasons.append("invalid_max_spending_minor")
    else:
        if amount > MAX_PER_PURCHASE_MINOR:
            reasons.append("exceeds_global_per_purchase_cap")
        if cumulative_spent_minor + amount > MAX_CUMULATIVE_MINOR:
            reasons.append("exceeds_global_cumulative_cap")

    if str(intent.get("currency") or "").upper() != "USD":
        reasons.append("unsupported_currency")

    approval_level = str(intent.get("required_approval_level") or "")
    if approval_level not in ("explicit_owner", "bounded_standing_policy"):
        reasons.append("invalid_required_approval_level")
    elif approval_level == "explicit_owner":
        if not explicit_owner_approved:
            reasons.append("explicit_owner_approval_required")
    elif approval_level == "bounded_standing_policy":
        if not isinstance(standing_policy, dict) or not standing_policy.get("active", False):
            reasons.append("standing_policy_inactive_or_missing")
        else:
            p_exp = _parse_iso(str(standing_policy.get("expires_at") or ""))
            if p_exp is None or p_exp <= ts_now:
                reasons.append("standing_policy_expired")
            allowed_merchants = {str(m).lower() for m in standing_policy.get("allowed_merchants", [])}
            requested_merchants = {str(m).lower() for m in (intent.get("merchant_restrictions") or [])}
            if not requested_merchants or (allowed_merchants and not requested_merchants.issubset(allowed_merchants)):
                reasons.append("merchant_not_allowed_by_policy")
            allowed_recipients = set(standing_policy.get("approved_recipients", []))
            if allowed_recipients and str(intent.get("recipient_id") or "") not in allowed_recipients:
                reasons.append("recipient_not_approved_by_policy")
            restricted_cats = {str(c).lower() for c in standing_policy.get("restricted_categories", [])}
            req_cat = str(intent.get("category") or "").lower()
            if req_cat and req_cat in restricted_cats:
                reasons.append("category_restricted_by_policy")
            p_max = standing_policy.get("max_per_purchase_minor", MAX_PER_PURCHASE_MINOR)
            p_cum = standing_policy.get("max_cumulative_minor", MAX_CUMULATIVE_MINOR)
            if isinstance(amount, int) and amount > p_max:
                reasons.append("exceeds_policy_per_purchase_cap")
            if isinstance(amount, int) and cumulative_spent_minor + amount > p_cum:
                reasons.append("exceeds_policy_cumulative_cap")

    allowed = len(reasons) == 0
    return {
        "allowed": allowed,
        "status": "PASS" if allowed else "FAIL",
        "reasons": reasons,
        "intent_sha256": canonical_sha256(intent),
        "live_checkout_enabled": LIVE_MERCHANT_CHECKOUT_ENABLED,
        "verification_scope": "local_policy_evaluator",
        "independent_verification": False,
    }


class SandboxMerchantAdapter:
    """Deterministic $0 sandbox checkout & fulfillment adapter."""

    def execute(self, order_id: str, merchant: str, total_minor: int, idempotency_key: str) -> dict[str, Any]:
        seed = {
            "order_id": order_id,
            "merchant": merchant,
            "total_minor": total_minor,
            "idempotency_key": idempotency_key,
            "sandbox": True,
        }
        digest = canonical_sha256(seed)
        return {
            "provider": "sandbox_merchant_adapter",
            "provider_ref": f"sbx-ord-{digest[:12]}",
            "status": "confirmed",
            "tracking_code": f"SBXTRK-{digest[12:22].upper()}",
            "evidence_sha256": digest,
            "real_money_moved": False,
        }


class GiftConciergePlatformStore:
    """Tenant-isolated SQLite store for recipients, campaigns, append-only ledger, and orders."""

    def __init__(self, db_path: str = ":memory:", *, public_campaigns_enabled: bool = PUBLIC_CAMPAIGNS_ENABLED):
        self.conn = sqlite3.connect(db_path)
        self.conn.row_factory = sqlite3.Row
        self.public_campaigns_enabled = public_campaigns_enabled
        self._init_schema()

    def close(self) -> None:
        self.conn.close()

    def _init_schema(self) -> None:
        self.conn.executescript("""
            PRAGMA foreign_keys = ON;
            CREATE TABLE IF NOT EXISTS gift_recipients (
                owner_id TEXT NOT NULL,
                recipient_id TEXT NOT NULL,
                name TEXT NOT NULL,
                relationship TEXT NOT NULL,
                preferences_json TEXT NOT NULL,
                shipping_region TEXT NOT NULL,
                PRIMARY KEY (owner_id, recipient_id)
            );
            CREATE TABLE IF NOT EXISTS gift_occasions (
                owner_id TEXT NOT NULL,
                occasion_id TEXT NOT NULL,
                recipient_id TEXT NOT NULL,
                label TEXT NOT NULL,
                event_date TEXT NOT NULL,
                budget_ceiling_minor INTEGER NOT NULL,
                PRIMARY KEY (owner_id, occasion_id)
            );
            CREATE TABLE IF NOT EXISTS gift_wishlists (
                owner_id TEXT NOT NULL,
                item_id TEXT NOT NULL,
                recipient_id TEXT NOT NULL,
                title TEXT NOT NULL,
                merchant TEXT NOT NULL,
                product_url TEXT NOT NULL,
                price_minor INTEGER NOT NULL,
                PRIMARY KEY (owner_id, item_id)
            );
            CREATE TABLE IF NOT EXISTS gift_campaigns (
                campaign_id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                disclosures_json TEXT NOT NULL,
                target_minor INTEGER NOT NULL,
                visibility TEXT NOT NULL,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS gift_ledger_events (
                event_id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_id TEXT NOT NULL,
                campaign_id TEXT,
                order_id TEXT,
                event_type TEXT NOT NULL,
                amount_minor INTEGER NOT NULL,
                currency TEXT NOT NULL,
                source TEXT NOT NULL,
                provider_ref TEXT NOT NULL,
                idempotency_key TEXT NOT NULL UNIQUE,
                evidence_sha256 TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS gift_orders (
                order_id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                recipient_id TEXT NOT NULL,
                merchant TEXT NOT NULL,
                product_title TEXT NOT NULL,
                total_minor INTEGER NOT NULL,
                currency TEXT NOT NULL,
                status TEXT NOT NULL,
                intent_sha256 TEXT NOT NULL,
                provider_ref TEXT,
                tracking_code TEXT,
                evidence_sha256 TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS gift_webhook_nonces (
                nonce TEXT PRIMARY KEY,
                received_at TEXT NOT NULL
            );
        """)
        self.conn.commit()

    def _now_iso(self) -> str:
        return datetime.now(timezone.utc).isoformat()

    def upsert_recipient(
        self,
        owner_id: str,
        recipient_id: str,
        name: str,
        relationship: str,
        preferences: dict[str, Any],
        shipping_region: str,
    ) -> dict[str, Any]:
        if _find_forbidden_keys(preferences):
            raise ValueError("forbidden_credential_field_in_preferences")
        self.conn.execute(
            """INSERT OR REPLACE INTO gift_recipients
               (owner_id, recipient_id, name, relationship, preferences_json, shipping_region)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (owner_id, recipient_id, name, relationship, json.dumps(preferences, sort_keys=True), shipping_region),
        )
        self.conn.commit()
        return {"owner_id": owner_id, "recipient_id": recipient_id, "name": name, "relationship": relationship}

    def get_recipient(self, requesting_owner_id: str, recipient_id: str) -> dict[str, Any]:
        row = self.conn.execute(
            "SELECT * FROM gift_recipients WHERE recipient_id = ?",
            (recipient_id,),
        ).fetchone()
        if row is None:
            raise KeyError("recipient_not_found")
        if row["owner_id"] != requesting_owner_id:
            raise PermissionError("cross_tenant_access_denied")
        return {
            "owner_id": row["owner_id"],
            "recipient_id": row["recipient_id"],
            "name": row["name"],
            "relationship": row["relationship"],
            "preferences": json.loads(row["preferences_json"]),
            "shipping_region": row["shipping_region"],
        }

    def add_occasion(
        self,
        owner_id: str,
        occasion_id: str,
        recipient_id: str,
        label: str,
        event_date: str,
        budget_ceiling_minor: int,
    ) -> dict[str, Any]:
        self.get_recipient(owner_id, recipient_id)
        if budget_ceiling_minor <= 0 or budget_ceiling_minor > MAX_PER_PURCHASE_MINOR:
            raise ValueError("invalid_budget_ceiling_minor")
        self.conn.execute(
            """INSERT OR REPLACE INTO gift_occasions
               (owner_id, occasion_id, recipient_id, label, event_date, budget_ceiling_minor)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (owner_id, occasion_id, recipient_id, label, event_date, budget_ceiling_minor),
        )
        self.conn.commit()
        return {"occasion_id": occasion_id, "recipient_id": recipient_id, "budget_ceiling_minor": budget_ceiling_minor}

    def add_wishlist_item(
        self,
        owner_id: str,
        item_id: str,
        recipient_id: str,
        title: str,
        merchant: str,
        product_url: str,
        price_minor: int,
    ) -> dict[str, Any]:
        self.get_recipient(owner_id, recipient_id)
        if price_minor <= 0:
            raise ValueError("invalid_price_minor")
        self.conn.execute(
            """INSERT OR REPLACE INTO gift_wishlists
               (owner_id, item_id, recipient_id, title, merchant, product_url, price_minor)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (owner_id, item_id, recipient_id, title, merchant, product_url, price_minor),
        )
        self.conn.commit()
        return {"item_id": item_id, "merchant": merchant, "price_minor": price_minor}

    def create_campaign(
        self,
        owner_id: str,
        campaign_id: str,
        disclosures: dict[str, Any],
        *,
        requested_visibility: str = "sandbox_private",
    ) -> dict[str, Any]:
        for key in REQUIRED_CAMPAIGN_DISCLOSURES:
            if key not in disclosures or disclosures[key] is None or disclosures[key] == "":
                raise ValueError(f"missing_campaign_disclosure_{key}")
        if disclosures.get("legal_category") != "voluntary_personal_gift":
            raise ValueError("unsupported_legal_category")
        if not isinstance(disclosures.get("refundable"), bool):
            raise ValueError("refundable_disclosure_must_be_bool")
        if not isinstance(disclosures.get("target_minor"), int) or disclosures["target_minor"] <= 0:
            raise ValueError("invalid_target_minor")
        if DISALLOWED_CAMPAIGN_CLAIMS_RE.search(json.dumps(disclosures)):
            raise ValueError("disallowed_charitable_or_investment_claim")
        if requested_visibility == "public" and not self.public_campaigns_enabled:
            raise PermissionError("public_campaigns_held_pending_legal_review")

        ts = self._now_iso()
        self.conn.execute(
            """INSERT INTO gift_campaigns
               (campaign_id, owner_id, disclosures_json, target_minor, visibility, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (
                campaign_id,
                owner_id,
                json.dumps(disclosures, sort_keys=True),
                disclosures["target_minor"],
                requested_visibility,
                "active_sandbox",
                ts,
            ),
        )
        self.conn.commit()
        return {
            "campaign_id": campaign_id,
            "visibility": requested_visibility,
            "status": "active_sandbox",
            "campaign_authorizes_purchase": False,
        }

    def get_campaign(self, owner_id: str, campaign_id: str) -> dict[str, Any]:
        row = self.conn.execute(
            "SELECT * FROM gift_campaigns WHERE campaign_id = ?",
            (campaign_id,),
        ).fetchone()
        if row is None:
            raise KeyError("campaign_not_found")
        if row["owner_id"] != owner_id:
            raise PermissionError("cross_tenant_access_denied")
        return {
            "campaign_id": row["campaign_id"],
            "owner_id": row["owner_id"],
            "disclosures": json.loads(row["disclosures_json"]),
            "target_minor": row["target_minor"],
            "visibility": row["visibility"],
            "status": row["status"],
            "campaign_authorizes_purchase": False,
        }

    def record_ledger_event(
        self,
        *,
        owner_id: str,
        event_type: str,
        amount_minor: int,
        source: str,
        provider_ref: str,
        idempotency_key: str,
        currency: str = "USD",
        campaign_id: str | None = None,
        order_id: str | None = None,
    ) -> dict[str, Any]:
        if event_type not in LEDGER_EVENT_TYPES:
            raise ValueError(f"invalid_ledger_event_type:{event_type}")
        if not isinstance(amount_minor, int) or isinstance(amount_minor, bool) or amount_minor < 0:
            raise ValueError("invalid_amount_minor")
        if not idempotency_key.strip():
            raise ValueError("idempotency_key_required")

        ts = self._now_iso()
        evidence = canonical_sha256({
            "owner_id": owner_id,
            "campaign_id": campaign_id,
            "order_id": order_id,
            "event_type": event_type,
            "amount_minor": amount_minor,
            "currency": currency,
            "source": source,
            "provider_ref": provider_ref,
            "idempotency_key": idempotency_key,
        })
        try:
            cur = self.conn.execute(
                """INSERT INTO gift_ledger_events
                   (owner_id, campaign_id, order_id, event_type, amount_minor, currency,
                    source, provider_ref, idempotency_key, evidence_sha256, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    owner_id, campaign_id, order_id, event_type, amount_minor, currency,
                    source, provider_ref, idempotency_key, evidence, ts,
                ),
            )
            self.conn.commit()
        except sqlite3.IntegrityError as exc:
            raise ValueError("duplicate_idempotency_key") from exc
        return {
            "event_id": cur.lastrowid,
            "event_type": event_type,
            "amount_minor": amount_minor,
            "evidence_sha256": evidence,
        }

    def record_webhook_once(
        self,
        payload_bytes: bytes,
        signature_hex: str,
        secret: bytes,
        nonce: str,
    ) -> bool:
        if not verify_hmac_webhook(payload_bytes, signature_hex, secret):
            raise PermissionError("invalid_webhook_signature")
        try:
            self.conn.execute(
                "INSERT INTO gift_webhook_nonces (nonce, received_at) VALUES (?, ?)",
                (nonce, self._now_iso()),
            )
            self.conn.commit()
        except sqlite3.IntegrityError as exc:
            raise ValueError("webhook_replay_detected") from exc
        return True

    def get_available_funds(self, owner_id: str) -> dict[str, int]:
        rows = self.conn.execute(
            "SELECT event_type, amount_minor FROM gift_ledger_events WHERE owner_id = ?",
            (owner_id,),
        ).fetchall()
        totals: dict[str, int] = {t: 0 for t in LEDGER_EVENT_TYPES}
        for row in rows:
            totals[row["event_type"]] += int(row["amount_minor"])

        available = (
            totals["contribution_settled"]
            + totals["earned_revenue"]
            - totals["provider_fee"]
            - totals["refund"]
            - totals["chargeback"]
            - totals["reserved_funds"]
            - totals["purchase_settlement"]
        )
        return {
            "pledged_minor": totals["contribution_pledged"],
            "authorized_minor": totals["contribution_authorized"],
            "pending_minor": totals["pending_transaction"],
            "settled_contributions_minor": totals["contribution_settled"],
            "earned_revenue_minor": totals["earned_revenue"],
            "provider_fees_minor": totals["provider_fee"],
            "refunds_minor": totals["refund"],
            "chargebacks_minor": totals["chargeback"],
            "reserved_minor": totals["reserved_funds"],
            "settled_purchases_minor": totals["purchase_settlement"],
            "fulfilled_orders_minor": totals["order_fulfillment"],
            "available_minor": available,
        }

    def prepare_purchase(
        self,
        *,
        order_id: str,
        owner_id: str,
        recipient_id: str,
        merchant: str,
        product_title: str,
        total_minor: int,
        intent: dict[str, Any],
        now: datetime | None = None,
        standing_policy: dict[str, Any] | None = None,
        revoked_agents: set[str] | None = None,
        revoked_policies: set[str] | None = None,
        explicit_owner_approved: bool = False,
    ) -> dict[str, Any]:
        self.get_recipient(owner_id, recipient_id)
        funds = self.get_available_funds(owner_id)
        if total_minor > funds["available_minor"]:
            raise PermissionError("insufficient_settled_available_funds")
        check = evaluate_gift_intent(
            intent,
            now=now,
            standing_policy=standing_policy,
            cumulative_spent_minor=funds["settled_purchases_minor"],
            revoked_agents=revoked_agents,
            revoked_policies=revoked_policies,
            explicit_owner_approved=explicit_owner_approved,
        )
        if not check["allowed"]:
            raise PermissionError(f"intent_rejected:{','.join(check['reasons'])}")

        ts = self._now_iso()
        self.conn.execute(
            """INSERT INTO gift_orders
               (order_id, owner_id, recipient_id, merchant, product_title, total_minor,
                currency, status, intent_sha256, evidence_sha256, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, 'USD', 'authorized', ?, ?, ?, ?)""",
            (order_id, owner_id, recipient_id, merchant, product_title, total_minor, check["intent_sha256"], check["intent_sha256"], ts, ts),
        )
        self.conn.commit()
        self.record_ledger_event(
            owner_id=owner_id,
            order_id=order_id,
            event_type="purchase_authorization",
            amount_minor=total_minor,
            source="authichain_policy_evaluator",
            provider_ref=order_id,
            idempotency_key=f"auth:{order_id}",
        )
        return {"order_id": order_id, "status": "authorized", "intent_sha256": check["intent_sha256"]}

    def execute_sandbox_purchase(
        self,
        owner_id: str,
        order_id: str,
        adapter: SandboxMerchantAdapter,
        idempotency_key: str,
    ) -> dict[str, Any]:
        row = self.conn.execute("SELECT * FROM gift_orders WHERE order_id = ?", (order_id,)).fetchone()
        if row is None:
            raise KeyError("order_not_found")
        if row["owner_id"] != owner_id:
            raise PermissionError("cross_tenant_access_denied")
        if row["status"] != "authorized":
            raise PermissionError(f"order_not_authorized:{row['status']}")

        # Record settlement event first using unique idempotency key to prevent double purchase.
        self.record_ledger_event(
            owner_id=owner_id,
            order_id=order_id,
            event_type="purchase_settlement",
            amount_minor=row["total_minor"],
            source="sandbox_merchant_adapter",
            provider_ref=order_id,
            idempotency_key=idempotency_key,
        )
        res = adapter.execute(order_id, row["merchant"], row["total_minor"], idempotency_key)
        ts = self._now_iso()
        self.conn.execute(
            """UPDATE gift_orders
               SET status = 'confirmed', provider_ref = ?, tracking_code = ?,
                   evidence_sha256 = ?, updated_at = ?
               WHERE order_id = ?""",
            (res["provider_ref"], res["tracking_code"], res["evidence_sha256"], ts, order_id),
        )
        self.conn.commit()
        return {**res, "order_id": order_id}

    def transition_order(self, owner_id: str, order_id: str, next_state: str) -> dict[str, Any]:
        row = self.conn.execute("SELECT * FROM gift_orders WHERE order_id = ?", (order_id,)).fetchone()
        if row is None:
            raise KeyError("order_not_found")
        if row["owner_id"] != owner_id:
            raise PermissionError("cross_tenant_access_denied")
        current = row["status"]
        if next_state not in ORDER_TRANSITIONS.get(current, frozenset()):
            raise ValueError(f"invalid_order_transition:{current}->{next_state}")
        ts = self._now_iso()
        self.conn.execute(
            "UPDATE gift_orders SET status = ?, updated_at = ? WHERE order_id = ?",
            (next_state, ts, order_id),
        )
        self.conn.commit()
        if next_state == "delivered":
            self.record_ledger_event(
                owner_id=owner_id,
                order_id=order_id,
                event_type="order_fulfillment",
                amount_minor=row["total_minor"],
                source="sandbox_carrier_tracking",
                provider_ref=row["tracking_code"] or order_id,
                idempotency_key=f"fulfill:{order_id}",
            )
        elif next_state == "refunded":
            self.record_ledger_event(
                owner_id=owner_id,
                order_id=order_id,
                event_type="refund",
                amount_minor=row["total_minor"],
                source="sandbox_merchant_adapter",
                provider_ref=row["provider_ref"] or order_id,
                idempotency_key=f"refund:{order_id}",
            )
        return {"order_id": order_id, "previous": current, "status": next_state}

    def get_order(self, owner_id: str, order_id: str) -> dict[str, Any]:
        row = self.conn.execute("SELECT * FROM gift_orders WHERE order_id = ?", (order_id,)).fetchone()
        if row is None:
            raise KeyError("order_not_found")
        if row["owner_id"] != owner_id:
            raise PermissionError("cross_tenant_access_denied")
        return dict(row)

    def reconcile_ledger(self, owner_id: str) -> dict[str, Any]:
        summary = self.get_available_funds(owner_id)
        count = self.conn.execute(
            "SELECT COUNT(*) AS cnt FROM gift_ledger_events WHERE owner_id = ?",
            (owner_id,),
        ).fetchone()["cnt"]
        return {
            "owner_id": owner_id,
            "event_count": count,
            "balances": summary,
            "pending_counted_as_available": False,
            "settlement_implies_fulfillment": False,
            "verified_settled_external_revenue_usd": "0.00",
            "independent_verification": False,
        }
