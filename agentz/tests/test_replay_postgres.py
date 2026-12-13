"""Real Postgres race/outage tests; run with AGENTZ_TEST_DATABASE_URL set to a disposable local DB."""
import hashlib, os, threading, time
from concurrent.futures import ThreadPoolExecutor
import pytest
psycopg=pytest.importorskip('psycopg')
from agentz.replay_broker.protocol import canonical
from agentz.replay_broker.database import ReplayDatabase
DSN=os.getenv('AGENTZ_TEST_DATABASE_URL')
RUNTIME_DSN=psycopg.conninfo.make_conninfo(DSN,user='authichain_replay_runtime',password='test-runtime') if DSN else None
ADMIN_DSN=psycopg.conninfo.make_conninfo(DSN,user='authichain_replay_admin',password='test-admin') if DSN else None
SUPABASE_ADMIN_DSN=psycopg.conninfo.make_conninfo(DSN,user='supabase_admin',password='test-supabase-admin') if DSN else None
pytestmark=pytest.mark.skipif(not DSN,reason='local disposable Postgres DSN not configured')
SQL=__import__('pathlib').Path(__file__).resolve().parents[2].joinpath('supabase/migrations/20261212190000_agentz_atomic_action_authorization.sql').read_text()
LIFECYCLE_SQL=__import__('pathlib').Path(__file__).resolve().parents[2].joinpath('supabase/migrations/20261212210000_agentz_lifecycle_transition_writer.sql').read_text()
LEDGER_SQL_PATH=os.getenv('AGENTZ_LEDGER_VERIFICATION_MIGRATION')
LEDGER_SQL=__import__('pathlib').Path(LEDGER_SQL_PATH).read_text() if LEDGER_SQL_PATH else None
_LEDGER_MIGRATION_APPLIED=False
_SUPABASE_ROLE_GRAPH_READY=False
def snapshot(seq,ids=()): return {'revoked_delegation_ids':list(ids),'updated_at':1700000000,'sequence':seq}
def digest(s): return hashlib.sha256(canonical(s)).hexdigest()
CAPABILITIES={}
def claim(did,request,seq=1,sha=None):
    aid='agentz:'+hashlib.sha256(('api:api_scan'+'\0'+request).encode()).hexdigest()
    capability="test-capability-"+hashlib.sha256(did.encode()).hexdigest()[:40]
    CAPABILITIES[aid]=capability
    request_sha=hashlib.sha256(canonical({"request_id":request})).hexdigest()
    cap_sha=hashlib.sha256(capability.encode()).hexdigest()
    return (did,request,'api:api_scan','a'*40,hashlib.sha256(did.encode()).hexdigest(),time.time()+300,seq,sha,aid,request_sha,cap_sha)
def setup_db():
    global _LEDGER_MIGRATION_APPLIED, _SUPABASE_ROLE_GRAPH_READY
    with psycopg.connect(DSN,autocommit=True) as c:
        if not _SUPABASE_ROLE_GRAPH_READY:
            # Provision the managed role graph as the bootstrap superuser;
            # the DSN's postgres role is a CREATEROLE non-superuser.
            with psycopg.connect(SUPABASE_ADMIN_DSN,autocommit=True) as bootstrap:
                bootstrap.execute("CREATE ROLE service_role NOLOGIN BYPASSRLS")
                bootstrap.execute("CREATE ROLE authenticator LOGIN NOINHERIT")
                bootstrap.execute("CREATE ROLE authichain_replay_owner NOLOGIN NOINHERIT")
                bootstrap.execute("CREATE ROLE authichain_replay_runtime LOGIN NOINHERIT")
                bootstrap.execute("CREATE ROLE authichain_replay_admin LOGIN NOINHERIT")
                bootstrap.execute('GRANT service_role TO authenticator WITH SET TRUE, INHERIT FALSE')
                bootstrap.execute('GRANT service_role TO postgres WITH ADMIN TRUE, INHERIT TRUE, SET TRUE')
                bootstrap.execute('GRANT authichain_replay_owner TO postgres WITH ADMIN TRUE, INHERIT FALSE, SET FALSE')
                bootstrap.execute('GRANT authichain_replay_runtime TO postgres WITH ADMIN TRUE, INHERIT FALSE, SET FALSE')
                bootstrap.execute('GRANT authichain_replay_admin TO postgres WITH ADMIN TRUE, INHERIT FALSE, SET FALSE')
            _SUPABASE_ROLE_GRAPH_READY=True
        c.execute("DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$")
        c.execute("""CREATE TABLE IF NOT EXISTS public.founder_exit_actions (
          action_id text PRIMARY KEY,idempotency_key text NOT NULL UNIQUE,action_type text NOT NULL,
          agent_id text NOT NULL,agent_identity_version text NOT NULL,delegation_chain jsonb NOT NULL DEFAULT '[]',
          created_at timestamptz NOT NULL,updated_at timestamptz NOT NULL,state text NOT NULL,
          authorization_decision text NOT NULL,policy_version text NOT NULL,input_evidence_refs jsonb NOT NULL DEFAULT '[]',
          output_evidence_refs jsonb NOT NULL DEFAULT '[]',parent_action_id text,economic_event_refs jsonb NOT NULL DEFAULT '[]',retry_count integer NOT NULL DEFAULT 0,
          measurement_definition text NOT NULL,measurement_result text,verification_status text NOT NULL,
          supersedes_action_id text,correlation_id text NOT NULL,trace_id text,request_submitted boolean NOT NULL DEFAULT false,
          request_accepted boolean NOT NULL DEFAULT false,external_completed boolean NOT NULL DEFAULT false,
          result_independently_verified boolean NOT NULL DEFAULT false,result_reconciled boolean NOT NULL DEFAULT false,
          history jsonb NOT NULL,verification_receipt jsonb,output_evidence_hashes jsonb NOT NULL DEFAULT '[]')""")
        if LEDGER_SQL and not _LEDGER_MIGRATION_APPLIED:
            c.execute(LEDGER_SQL)
            _LEDGER_MIGRATION_APPLIED=True
        elif not LEDGER_SQL:
            c.execute('ALTER TABLE public.founder_exit_actions DROP CONSTRAINT IF EXISTS test_output_hashes_array')
            c.execute('ALTER TABLE public.founder_exit_actions DROP CONSTRAINT IF EXISTS test_verification_receipt_consistency')
            c.execute("ALTER TABLE public.founder_exit_actions ADD CONSTRAINT test_output_hashes_array CHECK (jsonb_typeof(output_evidence_hashes)='array')")
            c.execute("ALTER TABLE public.founder_exit_actions ADD CONSTRAINT test_verification_receipt_consistency CHECK ((result_independently_verified=(verification_receipt IS NOT NULL)) AND (result_independently_verified=(verification_status='verified')) AND (verification_receipt IS NULL OR jsonb_typeof(verification_receipt)='object'))")
        c.execute('ALTER TABLE public.founder_exit_actions ENABLE ROW LEVEL SECURITY')
        c.execute('GRANT authichain_replay_owner TO postgres WITH SET TRUE, INHERIT FALSE')
        c.execute('SET ROLE authichain_replay_owner')
        c.execute('DROP SCHEMA IF EXISTS agentz_authz CASCADE')
        c.execute('RESET ROLE')
        c.execute('REVOKE authichain_replay_owner FROM postgres')
        # Reset the public trigger function to the migration-role owner for
        # each fixture rebuild; the disposable bootstrap superuser does this
        # because the previous migration deliberately transferred ownership.
        if c.execute("SELECT to_regprocedure('public.founder_exit_actions_guard()') IS NOT NULL").fetchone()[0]:
            with psycopg.connect(SUPABASE_ADMIN_DSN,autocommit=True) as bootstrap:
                bootstrap.execute('ALTER FUNCTION public.founder_exit_actions_guard() OWNER TO postgres')
                bootstrap.execute('GRANT EXECUTE ON FUNCTION public.founder_exit_actions_guard() TO postgres')
        try:
            c.execute(SQL)
        except psycopg.Error as exc:
            position = int(exc.diag.statement_position or 0)
            if position:
                print("AGENTZ_MIGRATION_ERROR_POSITION", position)
                print("AGENTZ_MIGRATION_ERROR_SQL", SQL[max(0,position-180):position+180])
            print("AGENTZ_MIGRATION_ERROR_CONTEXT", exc.diag.context)
            raise
        try:
            c.execute(LIFECYCLE_SQL)
        except psycopg.Error as exc:
            position = int(exc.diag.statement_position or 0)
            if position:
                print("AGENTZ_LIFECYCLE_ERROR_POSITION", position)
                print("AGENTZ_LIFECYCLE_ERROR_SQL", LIFECYCLE_SQL[max(0,position-180):position+180])
            print("AGENTZ_LIFECYCLE_ERROR_CONTEXT", exc.diag.context)
            raise
        c.execute("ALTER ROLE authichain_replay_runtime PASSWORD 'test-runtime'")
        c.execute("ALTER ROLE authichain_replay_admin PASSWORD 'test-admin'")
        c.execute('GRANT SELECT,INSERT,UPDATE ON public.founder_exit_actions TO service_role')
        c.execute('GRANT authichain_replay_owner TO postgres WITH SET TRUE, INHERIT FALSE')
        c.execute('SET ROLE authichain_replay_owner')
        c.execute('TRUNCATE agentz_authz.claims, agentz_authz.revoked_delegations')
        c.execute("UPDATE agentz_authz.control_state SET revocation_sequence=0,snapshot_sha256=repeat('0',64) WHERE singleton=true")
        c.execute('RESET ROLE')
        c.execute('REVOKE authichain_replay_owner FROM postgres')
        c.execute('ALTER TABLE public.founder_exit_actions DISABLE TRIGGER founder_exit_actions_atomic_guard')
        c.execute('DELETE FROM public.founder_exit_actions')
        c.execute('ALTER TABLE public.founder_exit_actions ENABLE TRIGGER founder_exit_actions_atomic_guard')
    snap=snapshot(1)
    with psycopg.connect(ADMIN_DSN,autocommit=True) as c:
        c.execute('SELECT agentz_authz.publish_revocations(%s,%s,%s,%s)',(0,1,digest(snap),[]))
    return digest(snap)
def reset_db(sha):
    with psycopg.connect(DSN,autocommit=True) as c:
        c.execute('GRANT authichain_replay_owner TO postgres WITH SET TRUE, INHERIT FALSE')
        c.execute('SET ROLE authichain_replay_owner')
        c.execute('TRUNCATE agentz_authz.claims, agentz_authz.revoked_delegations')
        c.execute('UPDATE agentz_authz.control_state SET revocation_sequence=1,snapshot_sha256=%s WHERE singleton=true',(sha,))
        c.execute('RESET ROLE')
        c.execute('REVOKE authichain_replay_owner FROM postgres')
        c.execute('ALTER TABLE public.founder_exit_actions DISABLE TRIGGER founder_exit_actions_atomic_guard')
        c.execute('DELETE FROM public.founder_exit_actions')
        c.execute('ALTER TABLE public.founder_exit_actions ENABLE TRIGGER founder_exit_actions_atomic_guard')
def call_claim(values):
    with psycopg.connect(RUNTIME_DSN) as c:
        with c.cursor() as cur: cur.execute('SELECT agentz_authz.authorize_action_once(%s,%s,%s,%s,%s,to_timestamp(%s),%s,%s,%s,%s,%s)',values)

def call_transition(action_id,expected_state,next_state,reason="integration test transition"):
    ReplayDatabase(RUNTIME_DSN).transition(action_id,expected_state,next_state,reason,CAPABILITIES[action_id])


def test_atomic_migration_rejects_role_granted_membership_in_service_role():
    setup_db()
    member="agentz_service_role_member_test"
    with psycopg.connect(DSN,autocommit=True) as c:
        c.execute(f'CREATE ROLE {member} NOLOGIN')
        c.execute(f'GRANT service_role TO {member}')
    try:
        with psycopg.connect(DSN) as c:
            with pytest.raises(psycopg.Error,match="service_role has an unmanaged role membership"):
                c.execute(SQL)
    finally:
        with psycopg.connect(DSN,autocommit=True) as c:
            c.execute(f'REVOKE service_role FROM {member}')
            c.execute(f'DROP ROLE {member}')


def test_postgres_concurrent_duplicate_claim_exactly_one_wins():
    sha=setup_db(); reset_db(sha); values=claim('delegation-concurrent-001','request-concurrent-001',1,sha)
    def attempt(_):
        try: call_claim(values); return 'accepted'
        except Exception: return 'denied'
    with ThreadPoolExecutor(max_workers=12) as pool: outcomes=list(pool.map(attempt,range(12)))
    assert outcomes.count('accepted')==1 and outcomes.count('denied')==11
    with psycopg.connect(DSN) as c:
        row=c.execute("SELECT state,authorization_decision FROM public.founder_exit_actions WHERE action_id=%s",(values[8],)).fetchone()
    assert row==('authorized','permitted')

def test_postgres_revocation_race_linearizes_after_inflight_claim():
    sha=setup_db(); reset_db(sha); values=claim('delegation-race-0001','request-race-00001',1,sha)
    first=psycopg.connect(RUNTIME_DSN)
    first.execute('SELECT agentz_authz.authorize_action_once(%s,%s,%s,%s,%s,to_timestamp(%s),%s,%s,%s,%s,%s)',values)
    new=snapshot(2,['delegation-race-0001']); new_sha=digest(new); started=threading.Event(); result=[]
    def publish():
        try:
            with psycopg.connect(ADMIN_DSN) as c:
                started.set()
                c.execute('SELECT agentz_authz.publish_revocations(%s,%s,%s,%s)',(1,2,new_sha,new['revoked_delegation_ids']))
            result.append('published')
        except Exception as e: result.append(type(e).__name__)
    t=threading.Thread(target=publish); t.start(); assert started.wait(2); time.sleep(.2); assert t.is_alive()
    first.commit(); first.close(); t.join(5); assert result==['published']
    with pytest.raises(Exception): call_claim(claim('delegation-race-0001','request-race-00002',2,new_sha))

def test_postgres_runtime_role_cannot_read_or_publish():
    sha=setup_db(); reset_db(sha)
    with psycopg.connect(RUNTIME_DSN) as c:
        with pytest.raises(psycopg.Error): c.execute('SELECT * FROM agentz_authz.claims')
    with psycopg.connect(RUNTIME_DSN) as c:
        with pytest.raises(psycopg.Error): c.execute("SELECT agentz_authz.publish_revocations(1,2,%s,%s)",(digest(snapshot(2)),[]))
    with psycopg.connect(ADMIN_DSN) as c:
        with pytest.raises(psycopg.Error): c.execute('SELECT agentz_authz.authorize_action_once(%s,%s,%s,%s,%s,to_timestamp(%s),%s,%s,%s,%s,%s)',claim('delegation-role-001','request-role-0001',1,sha))
        with pytest.raises(psycopg.Error):
            c.execute("SELECT agentz_authz.transition_action(%s,%s,%s,%s,%s)",('agentz:'+'0'*64,'authorized','running','admin must not transition','0'*64))
    with psycopg.connect(DSN) as c:
        with pytest.raises(psycopg.Error):
            c.execute("SELECT agentz_authz.transition_action(%s,%s,%s,%s,%s)",('agentz:'+'0'*64,'authorized','running','migration session must not transition','0'*64))

def test_postgres_database_outage_fails_closed():
    from agentz.replay_broker.app import create_app
    from fastapi.testclient import TestClient
    # A closed loopback port simulates a broker DB outage without touching the live DB.
    db=ReplayDatabase('postgresql://postgres@127.0.0.1:1/unavailable')
    with pytest.raises(Exception): db.consume({'delegation_id':'delegation-outage-01','request_id':'request-outage-001','action_scope':'api:api_scan','source_sha':'a'*40,'delegation_sha256':'b'*64,'request_sha256':'d'*64,'transition_capability_sha256':'e'*64,'expires_at':int(time.time())+60,'revocation_sequence':1,'revocation_sha256':'c'*64,'action_id':'agentz:'+'f'*64})

def test_ambiguous_timeout_after_commit_leaves_grant_consumed(monkeypatch):
    import base64, httpx
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from agentz.replay_broker.protocol import validate_claim
    from agentz.core.owner_delegation import _claim_via_broker, DelegationDenied
    sha=setup_db(); reset_db(sha); key=Ed25519PrivateKey.generate(); now=int(time.time())
    def envelope(p): return {'payload':p,'signature':base64.b64encode(key.sign(canonical(p))).decode()}
    request_sha=hashlib.sha256(canonical({'method':'POST','path':'/api/scan','query':'','body_sha256':'0'*64})).hexdigest()
    d={'delegation_id':'delegation-timeout-001','workflow_id':'api:api_scan','source_sha':'a'*40,'request_id':'request-timeout-001','request_sha256':request_sha,'issued_at':now-1,'expires_at':now+300}
    capability='t'*48
    r=snapshot(1); body={'workflow_id':d['workflow_id'],'source_sha':d['source_sha'],'request_id':d['request_id'],'request_sha256':request_sha,
      'transition_capability':capability,'transition_capability_sha256':hashlib.sha256(capability.encode()).hexdigest(),
      'delegation':envelope(d),'revocations':envelope(r)}
    claim_data=validate_claim(body,key.public_key()); db=ReplayDatabase(RUNTIME_DSN); calls=[]
    def commit_then_lose(*args,**kwargs):
        calls.append(1); db.consume(claim_data); raise httpx.ReadTimeout('response lost after database commit')
    monkeypatch.setattr(httpx,'post',commit_then_lose)
    env={'AGENTZ_REPLAY_BROKER_URL':'https://broker.example','AGENTZ_REPLAY_BROKER_TOKEN':'r'*40}
    with pytest.raises(DelegationDenied,match='indeterminate'):
        _claim_via_broker(env,d['workflow_id'],d['source_sha'],body['delegation'],body['revocations'],d['request_id'],request_sha,capability)
    assert calls==[1]
    with pytest.raises(Exception): db.consume(claim_data)


def test_service_role_cannot_bypass_agentz_authorization():
    sha=setup_db(); reset_db(sha)
    action_id='agentz:'+('f'*64)
    with psycopg.connect(DSN) as c:
        allowed=c.execute("SELECT has_function_privilege('service_role',(SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='agentz_authz' AND p.proname='authorize_action_once'),'EXECUTE')").fetchone()[0]
        assert allowed is False
        assert c.execute("SELECT has_table_privilege('service_role','public.founder_exit_actions','DELETE')").fetchone()[0] is False
        assert c.execute("SELECT has_table_privilege('service_role','public.founder_exit_actions','TRUNCATE')").fetchone()[0] is False
        assert c.execute("SELECT has_table_privilege('service_role','public.founder_exit_actions','TRIGGER')").fetchone()[0] is False
        assert c.execute("SELECT has_schema_privilege('service_role','public','CREATE')").fetchone()[0] is False
        c.execute('SET ROLE service_role')
        with pytest.raises(psycopg.Error):
            with c.transaction(): c.execute('TRUNCATE public.founder_exit_actions')
        with pytest.raises(psycopg.Error):
            c.execute("""INSERT INTO public.founder_exit_actions
              (action_id,idempotency_key,action_type,agent_id,agent_identity_version,created_at,updated_at,state,
               authorization_decision,policy_version,measurement_definition,verification_status,correlation_id,history)
              VALUES(%s,'manual-forgery','api:api_scan','agentz-runtime',%s,now(),now(),'authorized','permitted',
               'test','test','unknown','manual-request',jsonb_build_array(jsonb_build_object('from',NULL,'to','queued','actor','agentz-replay-broker','reason','test seed')))""",(action_id,'a'*40))
    with psycopg.connect(DSN) as c:
        c.execute('SET ROLE service_role')
        with pytest.raises(psycopg.Error):
            c.execute("""INSERT INTO public.founder_exit_actions
              (action_id,idempotency_key,action_type,agent_id,agent_identity_version,created_at,updated_at,state,
               authorization_decision,policy_version,measurement_definition,verification_status,correlation_id,history)
              VALUES(%s,'manual-queued','api:api_scan','agentz-runtime',%s,now(),now(),'queued','awaiting_approval',
               'test','test','unknown','manual-request',jsonb_build_array(jsonb_build_object('from',NULL,'to','queued','actor','agentz-replay-broker','reason','test seed')))""",(action_id,'a'*40))


def test_initial_signed_revocation_snapshot_bootstraps_only_empty_store():
    setup_db()
    revoked=['delegation-bootstrap-001']
    snap=snapshot(7,revoked)
    # This bootstrap test deliberately resets private tables; use the isolated
    # test-only superuser instead of granting schema access to the app migrator.
    with psycopg.connect(SUPABASE_ADMIN_DSN,autocommit=True) as c:
        c.execute('TRUNCATE agentz_authz.claims,agentz_authz.revoked_delegations,public.founder_exit_actions')
        c.execute("UPDATE agentz_authz.control_state SET revocation_sequence=0,snapshot_sha256=repeat('0',64) WHERE singleton=true")
    with psycopg.connect(ADMIN_DSN,autocommit=True) as c:
        c.execute('SELECT agentz_authz.publish_revocations(%s,%s,%s,%s)',(0,7,digest(snap),revoked))
    with psycopg.connect(SUPABASE_ADMIN_DSN) as c:
        row=c.execute('SELECT revocation_sequence,snapshot_sha256 FROM agentz_authz.control_state WHERE singleton=true').fetchone()
        assert row==(7,digest(snap))
        assert c.execute('SELECT delegation_id FROM agentz_authz.revoked_delegations').fetchall()==[(revoked[0],)]
    with psycopg.connect(ADMIN_DSN,autocommit=True) as c:
        with pytest.raises(psycopg.Error):
            c.execute('SELECT agentz_authz.publish_revocations(%s,%s,%s,%s)',(0,8,digest(snapshot(8)),[]))


def test_service_role_cannot_forge_agentz_evidence_or_success():
    sha=setup_db()
    values=claim('delegation-success-guard-001','request-success-guard-001',1,sha)
    call_claim(values)
    action_id=values[8]
    forged_id='agentz:'+('e'*64)
    with psycopg.connect(DSN) as c:
        c.execute('SET ROLE service_role')
        with pytest.raises(psycopg.Error):
            c.execute("""INSERT INTO public.founder_exit_actions
              (action_id,idempotency_key,action_type,agent_id,agent_identity_version,created_at,updated_at,state,
               authorization_decision,policy_version,measurement_definition,verification_status,verification_receipt,
               result_independently_verified,correlation_id,history)
              VALUES(%s,'forged-evidence','api:api_scan','agentz-runtime',%s,now(),now(),'queued','awaiting_approval',
               'test','test','verified','{}'::jsonb,true,'forged-request',
               jsonb_build_array(jsonb_build_object('from',NULL,'to','queued','actor','agentz-replay-broker')))""",(forged_id,'a'*40))
    with psycopg.connect(DSN) as c:
        assert c.execute("SELECT has_function_privilege('service_role',(SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='agentz_authz' AND p.proname='transition_action'),'EXECUTE')").fetchone()[0] is False
        assert c.execute("SELECT has_function_privilege('authichain_replay_runtime',(SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='agentz_authz' AND p.proname='transition_action'),'EXECUTE')").fetchone()[0] is True
    with psycopg.connect(DSN) as c:
        c.execute('SET ROLE service_role')
        with pytest.raises(psycopg.Error):
            with c.transaction():
                c.execute("UPDATE public.founder_exit_actions SET state='running' WHERE action_id=%s",(action_id,))
        with pytest.raises(psycopg.Error):
            with c.transaction():
                c.execute("""UPDATE public.founder_exit_actions SET state='running',
                  history=history||jsonb_build_array(jsonb_build_object('from','authorized','to','running','actor','service-role'))
                  WHERE action_id=%s""",(action_id,))
        with pytest.raises(psycopg.Error):
            with c.transaction():
                c.execute("UPDATE public.founder_exit_actions SET started_at=now() WHERE action_id=%s",(action_id,))
    call_transition(action_id,"authorized","running","worker acknowledged")
    with psycopg.connect(DSN) as c:
        row=c.execute("SELECT state,history->-1->>'actor' FROM public.founder_exit_actions WHERE action_id=%s",(action_id,)).fetchone()
        assert row==("running","agentz-runtime-transition-writer")
        with pytest.raises(psycopg.Error):
            with c.transaction():
                c.execute("""UPDATE public.founder_exit_actions SET state='succeeded',
                  history=history||jsonb_build_array(jsonb_build_object('from','running','to','succeeded','actor','service-role'))
                  WHERE action_id=%s""",(action_id,))
    with psycopg.connect(DSN) as c:
        c.execute('SET ROLE service_role')
        with pytest.raises(psycopg.Error):
            with c.transaction(): c.execute('DELETE FROM public.founder_exit_actions WHERE action_id=%s',(action_id,))
        with pytest.raises(psycopg.Error):
            c.execute("""UPDATE public.founder_exit_actions SET verification_status='verified',
              verification_receipt='{}'::jsonb,result_independently_verified=true WHERE action_id=%s""",(action_id,))


def test_revoked_delegation_cannot_advance_after_authorization():
    sha=setup_db(); reset_db(sha)
    values=claim('delegation-lifecycle-revoke-01','request-lifecycle-revoke-001',1,sha)
    call_claim(values)
    snap=snapshot(2,['delegation-lifecycle-revoke-01']); new_sha=digest(snap)
    with psycopg.connect(ADMIN_DSN) as c:
        c.execute('SELECT agentz_authz.publish_revocations(%s,%s,%s,%s)',(1,2,new_sha,snap['revoked_delegation_ids']))
    with pytest.raises(ValueError,match="lifecycle transition rejected"):
        call_transition(values[8],"authorized","running","must be blocked by revocation")
    with psycopg.connect(DSN) as c:
        row=c.execute("SELECT state FROM public.founder_exit_actions WHERE action_id=%s",(values[8],)).fetchone()
        assert row==("authorized",)


def test_action_insert_failure_rolls_back_the_preinserted_claim():
    sha=setup_db(); reset_db(sha)
    values=claim('delegation-rollback-001','request-rollback-001',1,sha)
    with psycopg.connect(DSN) as c:
        c.execute("""INSERT INTO public.founder_exit_actions
          (action_id,idempotency_key,action_type,agent_id,agent_identity_version,created_at,updated_at,state,
           authorization_decision,policy_version,measurement_definition,verification_status,correlation_id,history)
          VALUES('other-action','agentz-owner-delegation:delegation-rollback-001','api:api_scan','test-agent',%s,
           now(),now(),'queued','awaiting_approval','test','test','unknown','other-request',
           jsonb_build_array(jsonb_build_object('from',NULL,'to','queued','actor','test')))""",('b'*40,))
    with pytest.raises(psycopg.Error): call_claim(values)
    with psycopg.connect(SUPABASE_ADMIN_DSN) as c:
        assert c.execute('SELECT count(*) FROM agentz_authz.claims WHERE delegation_id=%s',(values[0],)).fetchone()[0]==0
    with psycopg.connect(DSN) as c:
        assert c.execute('SELECT count(*) FROM public.founder_exit_actions WHERE action_id=%s',(values[8],)).fetchone()[0]==0


def test_ledger_migration_refuses_replay_after_atomic_guard():
    setup_db()
    with psycopg.connect(SUPABASE_ADMIN_DSN) as c:
        with pytest.raises(psycopg.Error, match="migration_order_conflict"):
            c.execute(LEDGER_SQL)


def test_postgres_transition_capability_digest_is_unique_across_claims():
    sha=setup_db(); reset_db(sha)
    first=claim("delegation-capability-unique-a01","request-capability-unique-a01",1,sha)
    second=list(claim("delegation-capability-unique-b01","request-capability-unique-b01",1,sha))
    # Simulate reuse of the exact same bearer: both claims carry one digest.
    second[10]=first[10]
    CAPABILITIES[second[8]]=CAPABILITIES[first[8]]
    call_claim(first)
    with pytest.raises(psycopg.Error):
        call_claim(tuple(second))
    with psycopg.connect(SUPABASE_ADMIN_DSN) as c:
        assert c.execute("SELECT count(*) FROM agentz_authz.claims").fetchone()[0]==1
    with psycopg.connect(DSN) as c:
        assert c.execute("SELECT count(*) FROM public.founder_exit_actions").fetchone()[0]==1


def test_postgres_transition_capability_cannot_cross_action_boundaries():
    sha=setup_db(); reset_db(sha)
    first=claim("delegation-capability-a001","request-capability-a001",1,sha)
    second=claim("delegation-capability-b001","request-capability-b001",1,sha)
    call_claim(first); call_claim(second)
    db=ReplayDatabase(RUNTIME_DSN)
    with pytest.raises(ValueError,match="lifecycle transition rejected"):
        db.transition(first[8],"authorized","running","wrong action bearer",CAPABILITIES[second[8]])
    with psycopg.connect(DSN) as c:
        rows=c.execute(
            "SELECT action_id,state FROM public.founder_exit_actions WHERE action_id IN (%s,%s) ORDER BY action_id",
            (first[8],second[8]),
        ).fetchall()
    assert rows==[(first[8],"authorized"),(second[8],"authorized")]
    call_transition(first[8],"authorized","running","correct scoped capability")
    call_transition(second[8],"authorized","running","second scoped capability")


def test_postgres_authorized_action_can_be_reconciled_after_lost_claim_reply():
    sha = setup_db()
    reset_db(sha)
    values = claim("delegation-claim-indeterminate-001", "request-claim-indeterminate-001", 1, sha)
    call_claim(values)
    call_transition(
        values[8], "authorized", "reconciliation_required",
        "claim commit response lost; handler was not dispatched",
    )
    with psycopg.connect(DSN) as c:
        row = c.execute(
            "SELECT state,history->-1->>'to' FROM public.founder_exit_actions WHERE action_id=%s",
            (values[8],),
        ).fetchone()
    assert row == ("reconciliation_required", "reconciliation_required")
