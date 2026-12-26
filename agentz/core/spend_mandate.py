"""Signed, owner-issued spending mandates for AgentZ.

The module only grants bounded, auditable reservations. It never performs a
payment. A provider-specific executor must consume the reservation and return
a verified settlement receipt before a reservation can be marked settled.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import sqlite3
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

SCHEMA = "authichain.agent-spend-mandate.v1"
AGENT_ID = "did:web:authichain.com:agents:agentz"
MAX_LIFETIME = timedelta(days=7)
MAX_TOTAL_MINOR = 100_000  # USD 1,000 absolute software ceiling
MAX_PER_TX_MINOR = 25_000  # USD 250 absolute per-transaction ceiling
MAX_TX_COUNT = 100
SUPPORTED_CURRENCIES = frozenset({"USD"})
ALLOWED_PURPOSES = frozenset({
    "acquisition_research",
    "checkout_verification",
    "lead_enrichment",
    "technical_qa",
    "protocol_testing",
})
_DOMAIN_RE = re.compile(r"^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
_HEX_64_RE = re.compile(r"^[0-9a-f]{64}$")


class SpendMandateError(ValueError):
    """Malformed mandate, reservation or receipt evidence."""


class SpendDenied(PermissionError):
    """A spend request is outside the active owner-signed mandate."""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat()


def _parse_time(value: Any, name: str) -> datetime:
    if not isinstance(value, str) or not value:
        raise SpendMandateError(f"{name} must be an ISO-8601 timestamp")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise SpendMandateError(f"{name} must be an ISO-8601 timestamp") from None
    if parsed.tzinfo is None:
        raise SpendMandateError(f"{name} must include a timezone")
    return parsed.astimezone(timezone.utc)


def canonical_payload(payload: dict[str, Any]) -> bytes:
    """Canonical bytes the owner signs. Floats are forbidden by validation."""
    return json.dumps(
        payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
        allow_nan=False,
    ).encode("utf-8")


def _trusted_owner_key() -> tuple[Ed25519PublicKey, bytes, str]:
    raw = os.environ.get("AGENTZ_SPEND_OWNER_PUBLIC_KEY_PEM", "").replace("\\n", "\n")
    if not raw.strip():
        raise SpendMandateError("AGENTZ_SPEND_OWNER_PUBLIC_KEY_PEM is not configured")
    try:
        key = serialization.load_pem_public_key(raw.encode("utf-8"))
    except (TypeError, ValueError):
        raise SpendMandateError("owner public key is not valid PEM") from None
    if not isinstance(key, Ed25519PublicKey):
        raise SpendMandateError("owner public key must be Ed25519")
    der = key.public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    return key, der, hashlib.sha256(der).hexdigest()


def _trusted_executor_key() -> Ed25519PublicKey:
    raw = os.environ.get("AGENTZ_SPEND_EXECUTOR_PUBLIC_KEY_PEM", "").replace("\\n", "\n")
    if not raw.strip():
        raise SpendMandateError("AGENTZ_SPEND_EXECUTOR_PUBLIC_KEY_PEM is not configured")
    try:
        key = serialization.load_pem_public_key(raw.encode("utf-8"))
    except (TypeError, ValueError):
        raise SpendMandateError("executor public key is not valid PEM") from None
    if not isinstance(key, Ed25519PublicKey):
        raise SpendMandateError("executor public key must be Ed25519")
    return key


def executor_attestation_payload(
    reservation: dict[str, Any],
    *,
    outcome: str,
    verified_at: str,
    provider_transaction_ref: str | None = None,
    receipt_sha256: str | None = None,
    settled_amount_minor: int | None = None,
    reason: str | None = None,
) -> dict[str, Any]:
    """Exact claims a separately operated executor must sign after provider verification."""
    if outcome not in {"settled", "not_charged"}:
        raise SpendMandateError("executor outcome must be settled or not_charged")
    return {
        "schema": "authichain.agent-spend-executor-attestation.v1",
        "outcome": outcome,
        "reservation_id": reservation["reservation_id"],
        "mandate_id": reservation["mandate_id"],
        "funding_account_ref": reservation["funding_account_ref"],
        "provider": reservation["provider"],
        "purpose": reservation["purpose"],
        "amount_minor": reservation["amount_minor"],
        "currency": reservation["currency"],
        "idempotency_key": reservation["idempotency_key"],
        "execution_claim_id": reservation.get("execution_claim_id"),
        "provider_run_id": reservation.get("provider_run_id"),
        "provider_transaction_ref": provider_transaction_ref,
        "receipt_sha256": receipt_sha256,
        "settled_amount_minor": settled_amount_minor,
        "reason": reason,
        "verified_at": verified_at,
    }


def _verify_executor_attestation(
    reservation: dict[str, Any],
    *,
    outcome: str,
    verified_at: str,
    signature_b64: str,
    provider_transaction_ref: str | None = None,
    receipt_sha256: str | None = None,
    settled_amount_minor: int | None = None,
    reason: str | None = None,
) -> tuple[str, str]:
    verified_dt = _parse_time(verified_at, "verified_at")
    created_dt = _parse_time(reservation["created_at"], "reservation.created_at")
    if verified_dt < created_dt or verified_dt > _now() + timedelta(minutes=5):
        raise SpendDenied("executor attestation timestamp is outside the reservation window")
    if len(signature_b64) > 256 or not signature_b64:
        raise SpendMandateError("executor_signature_b64 is required")
    payload = executor_attestation_payload(
        reservation,
        outcome=outcome,
        verified_at=verified_at,
        provider_transaction_ref=provider_transaction_ref,
        receipt_sha256=receipt_sha256,
        settled_amount_minor=settled_amount_minor,
        reason=reason,
    )
    try:
        signature = base64.b64decode(signature_b64, validate=True)
        _trusted_executor_key().verify(signature, canonical_payload(payload))
    except SpendMandateError:
        raise
    except Exception:
        raise SpendDenied("independent executor signature verification failed") from None
    attestation_hash = hashlib.sha256(canonical_payload(payload)).hexdigest()
    return _iso(verified_dt), attestation_hash


def validate_mandate(payload: dict[str, Any]) -> dict[str, Any]:
    required = {
        "schema", "mandate_id", "issuer", "agent_id", "currency",
        "funding_account_ref", "max_total_minor", "max_daily_minor", "max_per_transaction_minor",
        "max_transactions", "provider_allowlist", "purpose_allowlist",
        "not_before", "expires_at", "funding_mode", "allow_auto_reload",
        "allow_recurring", "allow_transfers", "allow_credit",
    }
    if not isinstance(payload, dict) or set(payload) != required:
        raise SpendMandateError("mandate fields must exactly match the v1 schema")
    if payload["schema"] != SCHEMA:
        raise SpendMandateError("unsupported mandate schema")
    mandate_id = payload["mandate_id"]
    if not isinstance(mandate_id, str) or not 16 <= len(mandate_id) <= 80:
        raise SpendMandateError("mandate_id must be 16-80 characters")
    if payload["issuer"] != "owner":
        raise SpendMandateError("issuer must be owner")
    if payload["agent_id"] != AGENT_ID:
        raise SpendMandateError("mandate audience must be the canonical AgentZ identity")
    currency = payload["currency"]
    if not isinstance(currency, str) or currency not in SUPPORTED_CURRENCIES:
        raise SpendMandateError("currency must be USD in v1")
    funding_ref = payload["funding_account_ref"]
    if (
        not isinstance(funding_ref, str)
        or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}", funding_ref)
    ):
        raise SpendMandateError("funding_account_ref must identify one exact pre-existing provider account")
    limits = (
        ("max_total_minor", MAX_TOTAL_MINOR),
        ("max_daily_minor", MAX_TOTAL_MINOR),
        ("max_per_transaction_minor", MAX_PER_TX_MINOR),
    )
    for name, ceiling in limits:
        value = payload[name]
        if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= ceiling:
            raise SpendMandateError(f"{name} must be a positive integer within its safety ceiling")
    if payload["max_daily_minor"] > payload["max_total_minor"]:
        raise SpendMandateError("daily limit cannot exceed total mandate limit")
    if payload["max_per_transaction_minor"] > payload["max_daily_minor"]:
        raise SpendMandateError("per-transaction limit cannot exceed daily limit")
    count = payload["max_transactions"]
    if isinstance(count, bool) or not isinstance(count, int) or not 1 <= count <= MAX_TX_COUNT:
        raise SpendMandateError(f"max_transactions must be 1-{MAX_TX_COUNT}")
    providers = payload["provider_allowlist"]
    if not isinstance(providers, list) or not providers:
        raise SpendMandateError("provider_allowlist must contain exact provider domains")
    normalized = []
    for provider in providers:
        if not isinstance(provider, str) or provider != provider.lower() or not _DOMAIN_RE.fullmatch(provider):
            raise SpendMandateError("provider_allowlist entries must be lowercase exact domains")
        normalized.append(provider)
    if len(set(normalized)) != len(normalized):
        raise SpendMandateError("provider_allowlist cannot contain duplicates")
    purposes = payload["purpose_allowlist"]
    if (
        not isinstance(purposes, list)
        or not purposes
        or any(not isinstance(purpose, str) for purpose in purposes)
    ):
        raise SpendMandateError("purpose_allowlist must contain approved purpose strings")
    if len(set(purposes)) != len(purposes) or any(purpose not in ALLOWED_PURPOSES for purpose in purposes):
        raise SpendMandateError("purpose_allowlist contains duplicates or an unsupported purpose")
    start = _parse_time(payload["not_before"], "not_before")
    expiry = _parse_time(payload["expires_at"], "expires_at")
    now = _now()
    if start > now + timedelta(minutes=5):
        raise SpendMandateError("not_before cannot be more than five minutes in the future")
    if expiry <= now or expiry <= start or expiry > now + MAX_LIFETIME:
        raise SpendMandateError("expiry must be in the future and within seven days")
    if payload["funding_mode"] != "prepaid_balance":
        raise SpendMandateError("only existing prepaid balances may fund autonomous spend")
    for flag in ("allow_auto_reload", "allow_recurring", "allow_transfers", "allow_credit"):
        if payload[flag] is not False:
            raise SpendMandateError(f"{flag} must remain false")
    return payload


class SpendMandateStore:
    """SQLite authority ledger. Reserves atomically and fails closed on policy gaps."""

    def __init__(self, path: str | os.PathLike[str] | None = None):
        raw_path = str(path or os.environ.get(
            "AGENTZ_SPEND_DB", "agentz/logs/spend-authority.sqlite3"
        ))
        if raw_path != ":memory:":
            target = Path(raw_path)
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        self._lock = threading.RLock()
        self._db = sqlite3.connect(
            raw_path, timeout=10, isolation_level=None, check_same_thread=False
        )
        self._db.row_factory = sqlite3.Row
        with self._lock:
            self._db.execute("PRAGMA busy_timeout=10000")
            self._db.executescript(
                """
                CREATE TABLE IF NOT EXISTS spend_mandates (
                    mandate_id TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    signature_b64 TEXT NOT NULL,
                    owner_key_fingerprint TEXT NOT NULL,
                    owner_public_key_pem TEXT NOT NULL,
                    active INTEGER NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS spend_reservations (
                    reservation_id TEXT PRIMARY KEY,
                    mandate_id TEXT NOT NULL,
                    idempotency_key TEXT NOT NULL,
                    funding_account_ref TEXT NOT NULL,
                    provider TEXT NOT NULL,
                    purpose TEXT NOT NULL,
                    amount_minor INTEGER NOT NULL,
                    currency TEXT NOT NULL,
                    state TEXT NOT NULL CHECK (state IN ('reserved','settled','released')),
                    created_at TEXT NOT NULL,
                    settled_at TEXT,
                    provider_transaction_ref TEXT,
                    provider_receipt_sha256 TEXT,
                    executor_attestation_sha256 TEXT,
                    execution_claim_id TEXT,
                    execution_claimed_at TEXT,
                    provider_run_id TEXT,
                    wallet_before_balance TEXT,
                    wallet_before_as_of TEXT,
                    wallet_step_rate_usd TEXT,
                    settled_amount_minor INTEGER,
                    UNIQUE(mandate_id,idempotency_key),
                    FOREIGN KEY(mandate_id) REFERENCES spend_mandates(mandate_id)
                );
                CREATE INDEX IF NOT EXISTS idx_spend_reservations_mandate_state
                    ON spend_reservations(mandate_id,state,created_at);
                CREATE TABLE IF NOT EXISTS spend_audit (
                    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    mandate_id TEXT,
                    reservation_id TEXT,
                    event_type TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    details_json TEXT NOT NULL
                );
                """
            )
            reservation_columns = {
                row["name"] for row in self._db.execute(
                    "PRAGMA table_info(spend_reservations)"
                ).fetchall()
            }
            if "funding_account_ref" not in reservation_columns:
                self._db.execute(
                    "ALTER TABLE spend_reservations ADD COLUMN funding_account_ref TEXT NOT NULL DEFAULT 'legacy-unbound'"
                )
            if "executor_attestation_sha256" not in reservation_columns:
                self._db.execute(
                    "ALTER TABLE spend_reservations ADD COLUMN executor_attestation_sha256 TEXT"
                )
            for column, declaration in (
                ("execution_claim_id", "TEXT"),
                ("execution_claimed_at", "TEXT"),
                ("provider_run_id", "TEXT"),
                ("wallet_before_balance", "TEXT"),
                ("wallet_before_as_of", "TEXT"),
                ("wallet_step_rate_usd", "TEXT"),
                ("settled_amount_minor", "INTEGER"),
            ):
                if column not in reservation_columns:
                    self._db.execute(
                        f"ALTER TABLE spend_reservations ADD COLUMN {column} {declaration}"
                    )
        if raw_path != ":memory:":
            try:
                os.chmod(raw_path, 0o600)
            except OSError:
                pass

    def close(self) -> None:
        with self._lock:
            self._db.close()

    def __enter__(self) -> "SpendMandateStore":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def _audit(
        self, mandate_id: str | None, reservation_id: str | None,
        event_type: str, details: dict[str, Any],
    ) -> None:
        self._db.execute(
            """INSERT INTO spend_audit(
                mandate_id,reservation_id,event_type,created_at,details_json
            ) VALUES(?,?,?,?,?)""",
            (mandate_id, reservation_id, event_type, _iso(_now()),
             json.dumps(details, sort_keys=True, separators=(",", ":"))),
        )

    def activate(self, payload: dict[str, Any], signature_b64: str) -> dict[str, Any]:
        payload = validate_mandate(payload)
        key, der, fingerprint = _trusted_owner_key()
        if not isinstance(signature_b64, str) or not signature_b64 or len(signature_b64) > 256:
            raise SpendMandateError("signature_b64 is required")
        try:
            signature = base64.b64decode(signature_b64, validate=True)
            key.verify(signature, canonical_payload(payload))
        except (ValueError, TypeError):
            raise SpendMandateError("owner signature is not valid base64") from None
        except Exception:
            raise SpendDenied("owner Ed25519 signature verification failed") from None
        public_pem = key.public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        ).decode("ascii")
        payload_json = canonical_payload(payload).decode("utf-8")
        now = _iso(_now())
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                self._db.execute("UPDATE spend_mandates SET active=0 WHERE active=1")
                self._db.execute(
                    """INSERT INTO spend_mandates(
                        mandate_id,payload_json,signature_b64,owner_key_fingerprint,
                        owner_public_key_pem,active,created_at
                    ) VALUES(?,?,?,?,?,1,?)""",
                    (payload["mandate_id"], payload_json, signature_b64,
                     fingerprint, public_pem, now),
                )
                self._audit(payload["mandate_id"], None, "mandate_activated", {
                    "owner_key_fingerprint": fingerprint,
                    "max_total_minor": payload["max_total_minor"],
                    "max_daily_minor": payload["max_daily_minor"],
                    "max_per_transaction_minor": payload["max_per_transaction_minor"],
                    "provider_allowlist": payload["provider_allowlist"],
                    "expires_at": payload["expires_at"],
                })
                self._db.execute("COMMIT")
            except Exception:
                self._db.execute("ROLLBACK")
                raise
        return self.get_active()

    def revoke(self) -> None:
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                active = self._db.execute(
                    "SELECT mandate_id FROM spend_mandates WHERE active=1"
                ).fetchone()
                self._db.execute("UPDATE spend_mandates SET active=0 WHERE active=1")
                self._audit(
                    active["mandate_id"] if active else None, None,
                    "mandate_revoked", {},
                )
                self._db.execute("COMMIT")
            except Exception:
                self._db.execute("ROLLBACK")
                raise

    def get_active(self) -> dict[str, Any] | None:
        with self._lock:
            row = self._db.execute(
                "SELECT * FROM spend_mandates WHERE active=1 ORDER BY created_at DESC LIMIT 1"
            ).fetchone()
        if row is None:
            return None
        payload = json.loads(row["payload_json"])
        now = _now()
        effective_active = bool(row["active"])
        try:
            validate_mandate(payload)
            key, _, fingerprint = _trusted_owner_key()
            effective_active = (
                effective_active
                and fingerprint == row["owner_key_fingerprint"]
                and _parse_time(payload["not_before"], "not_before") <= now
                and _parse_time(payload["expires_at"], "expires_at") > now
            )
            key.verify(
                base64.b64decode(row["signature_b64"], validate=True),
                canonical_payload(payload),
            )
        except Exception:
            effective_active = False
        return {
            "mandate": payload,
            "signature_b64": row["signature_b64"],
            "owner_key_fingerprint": row["owner_key_fingerprint"],
            "active": effective_active,
            "created_at": row["created_at"],
        }

    def _verified_active_row(self) -> tuple[sqlite3.Row, dict[str, Any]]:
        with self._lock:
            row = self._db.execute(
                "SELECT * FROM spend_mandates WHERE active=1 ORDER BY created_at DESC LIMIT 1"
            ).fetchone()
        if row is None:
            raise SpendDenied("no active owner-issued spend mandate")
        payload = json.loads(row["payload_json"])
        try:
            validate_mandate(payload)
            key, der, fingerprint = _trusted_owner_key()
            if fingerprint != row["owner_key_fingerprint"]:
                raise SpendDenied("trusted owner key changed; mandate must be reissued")
            key.verify(
                base64.b64decode(row["signature_b64"], validate=True),
                canonical_payload(payload),
            )
        except SpendDenied:
            raise
        except Exception:
            raise SpendDenied("stored mandate signature or payload is invalid") from None
        if payload["mandate_id"] != row["mandate_id"]:
            raise SpendDenied("mandate identity mismatch")
        return row, payload

    def reserve(
        self, *, provider: str, purpose: str, amount_minor: int,
        currency: str, idempotency_key: str,
    ) -> dict[str, Any]:
        if not isinstance(provider, str) or provider != provider.lower() or not _DOMAIN_RE.fullmatch(provider):
            raise SpendMandateError("provider must be an exact lowercase domain")
        if not isinstance(purpose, str) or purpose not in ALLOWED_PURPOSES:
            raise SpendMandateError("unsupported spend purpose")
        if isinstance(amount_minor, bool) or not isinstance(amount_minor, int) or amount_minor <= 0:
            raise SpendMandateError("amount_minor must be a positive integer")
        if not isinstance(currency, str) or currency not in SUPPORTED_CURRENCIES:
            raise SpendMandateError("currency must be USD")
        if not isinstance(idempotency_key, str) or not 16 <= len(idempotency_key) <= 128:
            raise SpendMandateError("idempotency_key must be 16-128 characters")
        mandate_row, payload = self._verified_active_row()
        now = _now()
        if _parse_time(payload["not_before"], "not_before") > now:
            raise SpendDenied("mandate is not active yet")
        if _parse_time(payload["expires_at"], "expires_at") <= now:
            raise SpendDenied("mandate has expired")
        if currency != payload["currency"]:
            raise SpendDenied("currency differs from the mandate")
        if provider not in payload["provider_allowlist"]:
            raise SpendDenied("provider is outside the owner allowlist")
        if purpose not in payload["purpose_allowlist"]:
            raise SpendDenied("purpose is outside the owner allowlist")
        if amount_minor > payload["max_per_transaction_minor"]:
            raise SpendDenied("transaction exceeds the per-transaction cap")
        now_iso = _iso(now)
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                current = self._db.execute(
                    "SELECT active FROM spend_mandates WHERE mandate_id=?",
                    (mandate_row["mandate_id"],),
                ).fetchone()
                if current is None or not current["active"]:
                    raise SpendDenied("mandate was revoked before reservation")
                current_row, current_payload = self._verified_active_row()
                if current_row["mandate_id"] != mandate_row["mandate_id"]:
                    raise SpendDenied("a different mandate replaced the requested authority")
                payload = current_payload
                now = _now()
                day_start = now.date().isoformat() + "T00:00:00+00:00"
                if _parse_time(payload["not_before"], "not_before") > now:
                    raise SpendDenied("mandate is not active yet")
                if _parse_time(payload["expires_at"], "expires_at") <= now:
                    raise SpendDenied("mandate has expired")
                existing = self._db.execute(
                    """SELECT * FROM spend_reservations
                    WHERE mandate_id=? AND idempotency_key=?""",
                    (mandate_row["mandate_id"], idempotency_key),
                ).fetchone()
                if existing:
                    same = (
                        existing["provider"] == provider
                        and existing["purpose"] == purpose
                        and existing["amount_minor"] == amount_minor
                        and existing["currency"] == currency
                    )
                    if not same or existing["funding_account_ref"] != payload["funding_account_ref"]:
                        raise SpendDenied("idempotency key was reused with different spend parameters")
                    if existing["state"] == "released":
                        raise SpendDenied("released reservation idempotency key cannot be reused; create a new key")
                    self._db.execute("COMMIT")
                    return dict(existing)
                totals = self._db.execute(
                    """SELECT
                        COALESCE(SUM(CASE WHEN state='settled' THEN settled_amount_minor ELSE amount_minor END),0) AS total_minor,
                        COALESCE(SUM(CASE WHEN created_at>=? THEN CASE WHEN state='settled' THEN settled_amount_minor ELSE amount_minor END ELSE 0 END),0) AS daily_minor,
                        COUNT(*) AS tx_count
                    FROM spend_reservations
                    WHERE mandate_id=? AND state IN ('reserved','settled')""",
                    (day_start, mandate_row["mandate_id"]),
                ).fetchone()
                if totals["total_minor"] + amount_minor > payload["max_total_minor"]:
                    raise SpendDenied("mandate total budget would be exceeded")
                if totals["daily_minor"] + amount_minor > payload["max_daily_minor"]:
                    raise SpendDenied("mandate daily budget would be exceeded")
                if totals["tx_count"] >= payload["max_transactions"]:
                    raise SpendDenied("mandate transaction count is exhausted")
                reservation_id = uuid.uuid4().hex
                self._db.execute(
                    """INSERT INTO spend_reservations(
                        reservation_id,mandate_id,idempotency_key,funding_account_ref,
                        provider,purpose,amount_minor,currency,state,created_at
                    ) VALUES(?,?,?,?,?,?,?,?,'reserved',?)""",
                    (reservation_id, mandate_row["mandate_id"], idempotency_key,
                     payload["funding_account_ref"], provider, purpose,
                     amount_minor, currency, now_iso),
                )
                self._audit(mandate_row["mandate_id"], reservation_id, "spend_reserved", {
                    "provider": provider, "purpose": purpose,
                    "amount_minor": amount_minor, "currency": currency,
                })
                result = dict(self._db.execute(
                    "SELECT * FROM spend_reservations WHERE reservation_id=?",
                    (reservation_id,),
                ).fetchone())
                self._db.execute("COMMIT")
                return result
            except Exception:
                self._db.execute("ROLLBACK")
                raise

    def get_reservation(self, reservation_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._db.execute(
                "SELECT * FROM spend_reservations WHERE reservation_id=?",
                (reservation_id,),
            ).fetchone()
            if row is None:
                return None
        active_mandate = self.get_active()
        active = (
            active_mandate
            if active_mandate and active_mandate["mandate"]["mandate_id"] == row["mandate_id"]
            else None
        )
        return {
            "reservation": dict(row),
            "mandate_active": bool(
                active is not None
                and active_mandate
                and active_mandate["active"]
                and active_mandate["mandate"]["mandate_id"] == row["mandate_id"]
            ),
        }

    def claim_execution(
        self, reservation_id: str, *, claim_id: str,
    ) -> dict[str, Any]:
        """Atomically grant exactly one provider invocation for this reservation."""
        if not isinstance(claim_id, str) or not 16 <= len(claim_id) <= 128:
            raise SpendMandateError("claim_id must be 16-128 characters")
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                row = self._db.execute(
                    "SELECT * FROM spend_reservations WHERE reservation_id=?",
                    (reservation_id,),
                ).fetchone()
                if row is None:
                    raise SpendMandateError("reservation not found")
                if row["state"] != "reserved":
                    raise SpendDenied("only a reserved transaction can be claimed")
                if row["execution_claim_id"] is not None:
                    # Never grant a second provider call. The caller can inspect
                    # and reconcile an existing claim but cannot retry the run.
                    raise SpendDenied("reservation already claimed; automatic retry is forbidden")
                now = _iso(_now())
                self._db.execute(
                    """UPDATE spend_reservations SET execution_claim_id=?,
                    execution_claimed_at=? WHERE reservation_id=?
                    AND state='reserved' AND execution_claim_id IS NULL""",
                    (claim_id, now, reservation_id),
                )
                self._audit(row["mandate_id"], reservation_id, "execution_claimed", {
                    "claim_id": claim_id,
                })
                result = dict(self._db.execute(
                    "SELECT * FROM spend_reservations WHERE reservation_id=?",
                    (reservation_id,),
                ).fetchone())
                self._db.execute("COMMIT")
                return result
            except Exception:
                self._db.execute("ROLLBACK")
                raise

    def bind_provider_run(
        self, reservation_id: str, *, claim_id: str, provider_run_id: str,
        wallet_before_balance: str, wallet_before_as_of: str,
        wallet_step_rate_usd: str,
    ) -> dict[str, Any]:
        """Persist run ID and pre-call wallet evidence before polling."""
        if not isinstance(claim_id, str) or not 16 <= len(claim_id) <= 128:
            raise SpendMandateError("claim_id must be 16-128 characters")
        if not isinstance(provider_run_id, str) or not 1 <= len(provider_run_id) <= 200:
            raise SpendMandateError("provider_run_id is required")
        for name, value in (
            ("wallet_before_balance", wallet_before_balance),
            ("wallet_step_rate_usd", wallet_step_rate_usd),
        ):
            if not isinstance(value, str) or not re.fullmatch(r"-?\d+(?:\.\d{1,9})?", value):
                raise SpendMandateError(f"{name} must be a canonical decimal string")
        _parse_time(wallet_before_as_of, "wallet_before_as_of")
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                row = self._db.execute(
                    "SELECT * FROM spend_reservations WHERE reservation_id=?",
                    (reservation_id,),
                ).fetchone()
                if row is None:
                    raise SpendMandateError("reservation not found")
                if row["state"] != "reserved":
                    raise SpendDenied("only a reserved transaction can bind a provider run")
                if not row["execution_claim_id"] or row["execution_claim_id"] != claim_id:
                    raise SpendDenied("provider run does not match the reservation execution claim")
                snapshot = (
                    wallet_before_balance,
                    wallet_before_as_of,
                    wallet_step_rate_usd,
                )
                if row["provider_run_id"] and row["provider_run_id"] != provider_run_id:
                    raise SpendDenied("provider run ID is already bound and cannot be replaced")
                if row["provider_run_id"]:
                    stored = (
                        row["wallet_before_balance"],
                        row["wallet_before_as_of"],
                        row["wallet_step_rate_usd"],
                    )
                    if stored != snapshot:
                        raise SpendDenied("wallet pre-run evidence is immutable once bound")
                else:
                    self._db.execute(
                        """UPDATE spend_reservations SET provider_run_id=?,
                        wallet_before_balance=?,wallet_before_as_of=?,wallet_step_rate_usd=?
                        WHERE reservation_id=? AND state='reserved'
                        AND execution_claim_id=? AND provider_run_id IS NULL""",
                        (
                            provider_run_id, wallet_before_balance, wallet_before_as_of,
                            wallet_step_rate_usd, reservation_id, claim_id,
                        ),
                    )
                    self._audit(row["mandate_id"], reservation_id, "provider_run_bound", {
                        "provider_run_id": provider_run_id,
                        "wallet_before_balance": wallet_before_balance,
                        "wallet_before_as_of": wallet_before_as_of,
                        "wallet_step_rate_usd": wallet_step_rate_usd,
                    })
                result = dict(self._db.execute(
                    "SELECT * FROM spend_reservations WHERE reservation_id=?",
                    (reservation_id,),
                ).fetchone())
                self._db.execute("COMMIT")
                return result
            except Exception:
                self._db.execute("ROLLBACK")
                raise

    def settle(
        self, reservation_id: str, *, provider_transaction_ref: str,
        receipt_sha256: str, settled_amount_minor: int,
        verified_at: str, executor_signature_b64: str,
    ) -> dict[str, Any]:
        if not isinstance(provider_transaction_ref, str) or not 1 <= len(provider_transaction_ref) <= 200:
            raise SpendMandateError("provider transaction reference is required")
        if not isinstance(receipt_sha256, str) or not _HEX_64_RE.fullmatch(receipt_sha256):
            raise SpendMandateError("receipt_sha256 must be a lowercase SHA-256 hash")
        if (
            isinstance(settled_amount_minor, bool)
            or not isinstance(settled_amount_minor, int)
            or settled_amount_minor <= 0
        ):
            raise SpendMandateError("settled_amount_minor must be a positive integer")
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                row = self._db.execute(
                    "SELECT * FROM spend_reservations WHERE reservation_id=?",
                    (reservation_id,),
                ).fetchone()
                if row is None:
                    raise SpendMandateError("reservation not found")
                if row["state"] != "reserved":
                    raise SpendDenied("only a reserved transaction can be settled")
                if not row["execution_claim_id"] or not row["provider_run_id"]:
                    raise SpendDenied("reservation has no claimed and bound TinyFish run")
                if settled_amount_minor > row["amount_minor"]:
                    raise SpendDenied("actual provider cost exceeded the reserved amount")
                settlement_time, attestation_hash = _verify_executor_attestation(
                    dict(row),
                    outcome="settled",
                    verified_at=verified_at,
                    signature_b64=executor_signature_b64,
                    provider_transaction_ref=provider_transaction_ref,
                    receipt_sha256=receipt_sha256,
                    settled_amount_minor=settled_amount_minor,
                )
                self._db.execute(
                    """UPDATE spend_reservations SET state='settled',settled_at=?,
                    provider_transaction_ref=?,provider_receipt_sha256=?,
                    settled_amount_minor=?,executor_attestation_sha256=?
                    WHERE reservation_id=? AND state='reserved'""",
                    (
                        settlement_time, provider_transaction_ref, receipt_sha256,
                        settled_amount_minor, attestation_hash, reservation_id,
                    ),
                )
                self._audit(row["mandate_id"], reservation_id, "spend_settled", {
                    "provider_transaction_ref": provider_transaction_ref,
                    "receipt_sha256": receipt_sha256,
                    "settled_amount_minor": settled_amount_minor,
                    "executor_attestation_sha256": attestation_hash,
                })
                result = dict(self._db.execute(
                    "SELECT * FROM spend_reservations WHERE reservation_id=?",
                    (reservation_id,),
                ).fetchone())
                self._db.execute("COMMIT")
                return result
            except Exception:
                self._db.execute("ROLLBACK")
                raise

    def release(
        self, reservation_id: str, *, reason: str,
        verified_at: str, executor_signature_b64: str,
    ) -> dict[str, Any]:
        if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300:
            raise SpendMandateError("release reason is required")
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                row = self._db.execute(
                    "SELECT * FROM spend_reservations WHERE reservation_id=?",
                    (reservation_id,),
                ).fetchone()
                if row is None:
                    raise SpendMandateError("reservation not found")
                if row["state"] != "reserved":
                    raise SpendDenied("only an unspent reservation can be released")
                if row["execution_claim_id"] is not None and row["provider_run_id"] is None:
                    raise SpendDenied("claimed execution has no provider run ID; outcome is ambiguous and cannot be released")
                settlement_time, attestation_hash = _verify_executor_attestation(
                    dict(row),
                    outcome="not_charged",
                    verified_at=verified_at,
                    signature_b64=executor_signature_b64,
                    reason=reason.strip(),
                )
                self._db.execute(
                    """UPDATE spend_reservations SET state='released',
                    settled_at=?,executor_attestation_sha256=?
                    WHERE reservation_id=? AND state='reserved'""",
                    (settlement_time, attestation_hash, reservation_id),
                )
                self._audit(row["mandate_id"], reservation_id, "spend_released", {
                    "reason": reason.strip(),
                    "executor_attestation_sha256": attestation_hash,
                })
                result = dict(self._db.execute(
                    "SELECT * FROM spend_reservations WHERE reservation_id=?",
                    (reservation_id,),
                ).fetchone())
                self._db.execute("COMMIT")
                return result
            except Exception:
                self._db.execute("ROLLBACK")
                raise

    def summary(self) -> dict[str, Any]:
        active = self.get_active()
        if active is None or not active["active"]:
            return {"active": False, "reserved_or_settled_minor": 0, "today_minor": 0}
        mandate = active["mandate"]
        day_start = _now().date().isoformat() + "T00:00:00+00:00"
        with self._lock:
            row = self._db.execute(
                """SELECT
                    COALESCE(SUM(CASE WHEN state='settled' THEN settled_amount_minor ELSE amount_minor END),0) AS total_minor,
                    COALESCE(SUM(CASE WHEN created_at>=? THEN CASE WHEN state='settled' THEN settled_amount_minor ELSE amount_minor END ELSE 0 END),0) AS daily_minor,
                    COUNT(*) AS tx_count
                FROM spend_reservations
                WHERE mandate_id=? AND state IN ('reserved','settled')""",
                (day_start, mandate["mandate_id"]),
            ).fetchone()
        return {
            "active": True,
            "mandate_id": mandate["mandate_id"],
            "currency": mandate["currency"],
            "funding_account_ref": mandate["funding_account_ref"],
            "max_total_minor": mandate["max_total_minor"],
            "max_daily_minor": mandate["max_daily_minor"],
            "max_per_transaction_minor": mandate["max_per_transaction_minor"],
            "reserved_or_settled_minor": row["total_minor"],
            "today_minor": row["daily_minor"],
            "transactions": row["tx_count"],
            "expires_at": mandate["expires_at"],
            "provider_allowlist": mandate["provider_allowlist"],
            "purpose_allowlist": mandate["purpose_allowlist"],
        }
