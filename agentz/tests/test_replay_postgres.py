"""Real Postgres race/outage tests; run with AGENTZ_TEST_DATABASE_URL set to a disposable local DB."""
import hashlib, os, threading, time
from concurrent.futures import ThreadPoolExecutor
import pytest
psycopg=pytest.importorskip('psycopg')
from agentz.replay_broker.protocol import canonical
from agentz.replay_broker.database import ReplayDatabase
DSN=os.getenv('AGENTZ_TEST_DATABASE_URL')
pytestmark=pytest.mark.skipif(not DSN,reason='local disposable Postgres DSN not configured')
SQL=__import__('pathlib').Path(__file__).resolve().parents[2].joinpath('docs/security/agentz-replay-store/schema.sql').read_text()
def snapshot(seq,ids=()): return {'revoked_delegation_ids':list(ids),'updated_at':1700000000,'sequence':seq}
def digest(s): return hashlib.sha256(canonical(s)).hexdigest()
def claim(did,request,seq=1,sha=None):
    return (did,request,'api:api_scan','a'*40,hashlib.sha256(did.encode()).hexdigest(),time.time()+300,seq,sha)
def setup_db():
    with psycopg.connect(DSN,autocommit=True) as c:
        c.execute("DO $$ BEGIN CREATE ROLE authichain_replay_owner NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$")
        c.execute("DO $$ BEGIN CREATE ROLE authichain_replay_runtime LOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$")
        c.execute("DO $$ BEGIN CREATE ROLE authichain_replay_admin LOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$")
        c.execute(SQL)
        c.execute('TRUNCATE agentz_authz.claims, agentz_authz.revoked_delegations')
        c.execute("UPDATE agentz_authz.control_state SET revocation_sequence=0,snapshot_sha256=repeat('0',64) WHERE singleton=true")
        s=snapshot(1); c.execute('SELECT agentz_authz.publish_revocations(%s,%s,%s,%s)',(0,1,digest(s),[]))
    return digest(snapshot(1))
def reset_db(sha):
    with psycopg.connect(DSN,autocommit=True) as c:
        c.execute('TRUNCATE agentz_authz.claims, agentz_authz.revoked_delegations')
        c.execute('UPDATE agentz_authz.control_state SET revocation_sequence=1,snapshot_sha256=%s WHERE singleton=true',(sha,))
def call_claim(values):
    with psycopg.connect(DSN) as c:
        c.execute('SET ROLE authichain_replay_runtime')
        with c.cursor() as cur: cur.execute('SELECT agentz_authz.consume_delegation_once(%s,%s,%s,%s,%s,to_timestamp(%s),%s,%s)',values)

def test_postgres_concurrent_duplicate_claim_exactly_one_wins():
    sha=setup_db(); reset_db(sha); values=claim('delegation-concurrent-001','request-concurrent-001',1,sha)
    def attempt(_):
        try: call_claim(values); return 'accepted'
        except Exception: return 'denied'
    with ThreadPoolExecutor(max_workers=12) as pool: outcomes=list(pool.map(attempt,range(12)))
    assert outcomes.count('accepted')==1 and outcomes.count('denied')==11

def test_postgres_revocation_race_linearizes_after_inflight_claim():
    sha=setup_db(); reset_db(sha); values=claim('delegation-race-0001','request-race-00001',1,sha)
    first=psycopg.connect(DSN); first.execute('SET ROLE authichain_replay_runtime')
    first.execute('SELECT agentz_authz.consume_delegation_once(%s,%s,%s,%s,%s,to_timestamp(%s),%s,%s)',values)
    new=snapshot(2,['delegation-race-0001']); new_sha=digest(new); started=threading.Event(); result=[]
    def publish():
        try:
            with psycopg.connect(DSN) as c:
                c.execute('SET ROLE authichain_replay_admin'); started.set()
                c.execute('SELECT agentz_authz.publish_revocations(%s,%s,%s,%s)',(1,2,new_sha,new['revoked_delegation_ids']))
            result.append('published')
        except Exception as e: result.append(type(e).__name__)
    t=threading.Thread(target=publish); t.start(); assert started.wait(2); time.sleep(.2); assert t.is_alive()
    first.commit(); first.close(); t.join(5); assert result==['published']
    with pytest.raises(Exception): call_claim(claim('delegation-race-0001','request-race-00002',2,new_sha))

def test_postgres_runtime_role_cannot_read_or_publish():
    sha=setup_db(); reset_db(sha)
    with psycopg.connect(DSN) as c:
        c.execute('SET ROLE authichain_replay_runtime')
        with pytest.raises(psycopg.Error): c.execute('SELECT * FROM agentz_authz.claims')
    with psycopg.connect(DSN) as c:
        c.execute('SET ROLE authichain_replay_runtime')
        with pytest.raises(psycopg.Error): c.execute("SELECT agentz_authz.publish_revocations(1,2,%s,%s)",(digest(snapshot(2)),[]))
    with psycopg.connect(DSN) as c:
        c.execute('SET ROLE authichain_replay_admin')
        with pytest.raises(psycopg.Error): c.execute('SELECT agentz_authz.consume_delegation_once(%s,%s,%s,%s,%s,to_timestamp(%s),%s,%s)',claim('delegation-role-001','request-role-0001',1,sha))

def test_postgres_database_outage_fails_closed():
    from agentz.replay_broker.app import create_app
    from fastapi.testclient import TestClient
    # A closed loopback port simulates a broker DB outage without touching the live DB.
    db=ReplayDatabase('postgresql://postgres@127.0.0.1:1/unavailable')
    with pytest.raises(Exception): db.consume({'delegation_id':'delegation-outage-01','request_id':'request-outage-001','action_scope':'api:api_scan','source_sha':'a'*40,'delegation_sha256':'b'*64,'expires_at':int(time.time())+60,'revocation_sequence':1,'revocation_sha256':'c'*64})

def test_ambiguous_timeout_after_commit_leaves_grant_consumed(monkeypatch):
    import base64, httpx
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from agentz.replay_broker.protocol import validate_claim
    from agentz.core.owner_delegation import _claim_via_broker, DelegationDenied
    sha=setup_db(); reset_db(sha); key=Ed25519PrivateKey.generate(); now=int(time.time())
    def envelope(p): return {'payload':p,'signature':base64.b64encode(key.sign(canonical(p))).decode()}
    d={'delegation_id':'delegation-timeout-001','workflow_id':'api:api_scan','source_sha':'a'*40,'request_id':'request-timeout-001','issued_at':now-1,'expires_at':now+300}
    r=snapshot(1); body={'workflow_id':d['workflow_id'],'source_sha':d['source_sha'],'request_id':d['request_id'],'delegation':envelope(d),'revocations':envelope(r)}
    claim_data=validate_claim(body,key.public_key()); db=ReplayDatabase(DSN); calls=[]
    def commit_then_lose(*args,**kwargs):
        calls.append(1); db.consume(claim_data); raise httpx.ReadTimeout('response lost after database commit')
    monkeypatch.setattr(httpx,'post',commit_then_lose)
    env={'AGENTZ_REPLAY_BROKER_URL':'https://broker.example','AGENTZ_REPLAY_BROKER_TOKEN':'r'*40}
    with pytest.raises(DelegationDenied,match='indeterminate'):
        _claim_via_broker(env,d['workflow_id'],d['source_sha'],body['delegation'],body['revocations'],d['request_id'])
    assert calls==[1]
    with pytest.raises(Exception): db.consume(claim_data)
