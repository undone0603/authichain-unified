"""Static safeguards for the unprovisioned Postgres replay-store reference."""
from pathlib import Path
SQL = (Path(__file__).resolve().parents[2] / "docs/security/agentz-replay-store/schema.sql").read_text()
def _function(name):
    start = SQL.index(f"CREATE OR REPLACE FUNCTION agentz_authz.{name}")
    end = SQL.index("$$;", start) + 3
    return SQL[start:end]
def test_claim_is_atomic_and_parallel_but_checks_current_revocation_sequence():
    body = _function("consume_delegation_once")
    assert "FOR SHARE" in body
    assert "p_expected_revocation_sequence IS NULL" in body
    assert "p_expected_revocation_sha256 IS NULL" in body
    assert "current_sequence <> p_expected_revocation_sequence" in body
    assert "current_snapshot <> p_expected_revocation_sha256" in body
    assert "ON CONFLICT DO NOTHING" in body and "GET DIAGNOSTICS inserted_rows = ROW_COUNT" in body
    assert "p_expires_at > clock_timestamp() + interval '1 hour'" in body
def test_revocation_publisher_is_monotonic_and_exclusive():
    body = _function("publish_revocations")
    assert "FOR UPDATE" in body
    assert "p_expected_sequence IS NULL" in body
    assert "p_new_sequence <> current_sequence + 1" in body
    assert "p_revoked_ids IS NULL" in body
def test_runtime_and_admin_have_function_only_grants():
    assert "REVOKE ALL ON ALL TABLES IN SCHEMA agentz_authz FROM PUBLIC, authichain_replay_runtime, authichain_replay_admin" in SQL
    assert "TO authichain_replay_runtime" in SQL
    assert "TO authichain_replay_admin" in SQL
    assert "GRANT SELECT" not in SQL and "GRANT INSERT" not in SQL
