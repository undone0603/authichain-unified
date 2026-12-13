"""Static safeguards for same-database atomic AgentZ authorization."""
from pathlib import Path
import pytest
from agentz.replay_broker.database import ReplayDatabase
import base64, hashlib, time
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from agentz.replay_broker.protocol import canonical, validate_claim
SQL = (Path(__file__).resolve().parents[2] / "supabase/migrations/20261212190000_agentz_atomic_action_authorization.sql").read_text()
def _function(name):
    start = SQL.index(f"CREATE OR REPLACE FUNCTION agentz_authz.{name}")
    end = SQL.index("$$;", start) + 3
    return SQL[start:end]
def test_atomic_authorization_binds_claim_and_action_transition():
    body = _function("authorize_action_once")
    assert "FOR SHARE" in body
    assert "p_expected_revocation_sequence IS NULL" in body
    assert "p_expected_revocation_sha256 IS NULL" in body
    assert "current_sequence<>p_expected_revocation_sequence" in body
    assert "current_snapshot<>p_expected_revocation_sha256" in body
    assert "p_expires_at>now_at+interval '1 hour'" in body
    assert body.index("INSERT INTO agentz_authz.claims") < body.index("INSERT INTO public.founder_exit_actions") < body.index("UPDATE public.founder_exit_actions")
    assert "DEFERRABLE INITIALLY DEFERRED" in SQL
    assert "claimed_txid" in body and "txid_current()" in body
    assert "state='authorized'" in body and "authorization_decision='permitted'" in body
def test_revocation_publisher_serializes_against_claims():
    body = _function("publish_revocations")
    assert "FOR UPDATE" in body
    assert "p_expected_sequence IS NULL" in body
    assert "p_new_sequence<>current_sequence+1" in body
    assert "p_revoked_ids IS NULL" in body
    assert "bootstrap := current_sequence=0" in body
    assert "p_new_sequence>=0" in body
    assert "sequence zero must be an empty revocation snapshot" in body
    assert "ledger verification-receipt migration must be applied" in SQL
    assert "session_user<>'authichain_replay_runtime'" in SQL
    assert "session_user<>'authichain_replay_admin'" in SQL
    assert "pg_get_constraintdef(oid) ILIKE '%verification_receipt%'" in SQL
    assert "NOT EXISTS(SELECT 1 FROM agentz_authz.claims)" in body
    assert "NOT EXISTS(SELECT 1 FROM agentz_authz.revoked_delegations)" in body
def test_service_role_cannot_bypass_agentz_authorization_or_forge_success():
    guard_start = SQL.index("CREATE OR REPLACE FUNCTION public.founder_exit_actions_guard")
    guard = SQL[guard_start:SQL.index("END $$;", guard_start)+7]
    assert "agentz_action_must_begin_queued" in guard
    assert "NOT claim_in_tx" in guard
    assert "REVOKE DELETE,TRUNCATE,TRIGGER,REFERENCES ON public.founder_exit_actions" in SQL
    assert "has_table_privilege('service_role','public.founder_exit_actions','TRUNCATE')" in SQL
    assert "NEW.state IS DISTINCT FROM OLD.state OR NEW.history IS DISTINCT FROM OLD.history" in guard
    assert "agentz_authorization_requires_same_transaction_claim" in guard
    assert "agentz_success_requires_independent_verification" in guard
    assert "agentz_action_binding_immutable" in guard
    assert "agentz_history_must_match_state_transition" in guard
    assert "NEW.verification_status<>'unknown'" in guard
    assert "NEW.verification_receipt IS NOT NULL" in guard
    assert "NEW.result_independently_verified IS NOT FALSE" in guard
    assert "CREATE TRIGGER founder_exit_actions_atomic_guard BEFORE INSERT OR UPDATE OR DELETE" in SQL
    assert "REVOKE ALL ON ALL TABLES IN SCHEMA agentz_authz FROM PUBLIC,service_role" in SQL
    assert "REVOKE ALL ON ALL FUNCTIONS IN SCHEMA agentz_authz FROM PUBLIC,service_role" in SQL
    assert "TO service_role" not in SQL
    assert "TO authichain_replay_runtime" in SQL
    assert "TO authichain_replay_admin" in SQL
    assert "DROP FUNCTION IF EXISTS agentz_authz.consume_delegation_once" in SQL


def test_protocol_binds_deterministic_action_id_to_signed_request():
    key=Ed25519PrivateKey.generate(); now=int(time.time())
    request_sha=hashlib.sha256(canonical({"request_id":"request-atomic-001"})).hexdigest()
    capability="action-capability-"+("c"*40)
    delegation={"delegation_id":"delegation-atomic-001","workflow_id":"api:api_scan","source_sha":"a"*40,
                "request_id":"request-atomic-001","request_sha256":request_sha,"issued_at":now-1,"expires_at":now+300}
    revocations={"revoked_delegation_ids":[],"updated_at":now,"sequence":1}
    def envelope(payload):
        return {"payload":payload,"signature":base64.b64encode(key.sign(canonical(payload))).decode()}
    body={"workflow_id":delegation["workflow_id"],"source_sha":delegation["source_sha"],
          "request_id":delegation["request_id"],"request_sha256":request_sha,
          "transition_capability":capability,
          "transition_capability_sha256":hashlib.sha256(capability.encode()).hexdigest(),
          "delegation":envelope(delegation),"revocations":envelope(revocations)}
    claim=validate_claim(body,key.public_key())
    expected="agentz:"+hashlib.sha256((delegation["workflow_id"]+"\0"+delegation["request_id"]).encode()).hexdigest()
    assert claim["action_id"]==expected


def test_runtime_and_admin_database_credentials_are_separate():
    db=ReplayDatabase("postgresql://runtime@localhost/ledger","postgresql://admin@localhost/ledger")
    assert db.runtime_dsn.startswith("postgresql://runtime@")
    assert db.admin_dsn.startswith("postgresql://admin@")
    runtime_only=ReplayDatabase("postgresql://runtime@localhost/ledger")
    with pytest.raises(RuntimeError,match="ADMIN_DATABASE_URL is required"):
        runtime_only.publish(expected_sequence=0,sequence=1,snapshot_sha256="a"*64,revoked_ids=[])


def test_zero_sequence_signed_snapshot_is_valid_for_initial_empty_state():
    key=Ed25519PrivateKey.generate(); now=int(time.time())
    request_sha=hashlib.sha256(canonical({"request_id":"request-seqzero-001"})).hexdigest()
    capability="action-capability-"+("z"*40)
    delegation={"delegation_id":"delegation-seqzero-001","workflow_id":"api:api_scan","source_sha":"a"*40,"request_id":"request-seqzero-001","request_sha256":request_sha,"issued_at":now-1,"expires_at":now+300}
    revocations={"revoked_delegation_ids":[],"updated_at":now,"sequence":0}
    def envelope(payload): return {"payload":payload,"signature":base64.b64encode(key.sign(canonical(payload))).decode()}
    body={"workflow_id":delegation["workflow_id"],"source_sha":delegation["source_sha"],"request_id":delegation["request_id"],"request_sha256":request_sha,
          "transition_capability":capability,"transition_capability_sha256":hashlib.sha256(capability.encode()).hexdigest(),
          "delegation":envelope(delegation),"revocations":envelope(revocations)}
    assert validate_claim(body,key.public_key())["revocation_sequence"]==0
    revocations["revoked_delegation_ids"]=["delegation-seqzero-001"]
    body["revocations"]=envelope(revocations)
    with pytest.raises(ValueError): validate_claim(body,key.public_key())
