import base64, hashlib, time, threading
import httpx, pytest
from fastapi.testclient import TestClient
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from agentz.replay_broker.app import create_app
from agentz.replay_broker.protocol import canonical
from agentz.core.owner_delegation import DelegationDenied, _claim_via_broker
SHA="a"*40; TOKEN="runtime-token-"+"r"*40; ADMIN="admin-token-"+"a"*40
@pytest.fixture
def signed():
    key=Ed25519PrivateKey.generate(); pub=key.public_key().public_bytes(serialization.Encoding.Raw,serialization.PublicFormat.Raw); now=int(time.time())
    def envelope(p): return {"payload":p,"signature":base64.b64encode(key.sign(canonical(p))).decode()}
    request_sha256="b"*64
    d={"delegation_id":"delegation-0001","workflow_id":"api:api_scan","source_sha":SHA,"request_id":"request-00000001","request_sha256":request_sha256,"issued_at":now-1,"expires_at":now+300}
    r={"revoked_delegation_ids":[],"updated_at":now,"sequence":1}
    capability="c"*48
    body={"workflow_id":d["workflow_id"],"source_sha":SHA,"request_id":d["request_id"],
          "request_sha256":request_sha256,"transition_capability":capability,
          "transition_capability_sha256":hashlib.sha256(capability.encode()).hexdigest(),
          "delegation":envelope(d),"revocations":envelope(r)}
    return {"public":base64.b64encode(pub).decode(),"body":body,"envelope":envelope}
class MemoryDB:
    def __init__(self,snapshot): self.claims=set(); self.revoked=set(); self.actions={}; self.capability_digests=set(); self.sequence=1; self.snapshot=snapshot; self.lock=threading.RLock()
    def consume(self,c):
        with self.lock:
            if (c['revocation_sequence'],c['revocation_sha256'])!=(self.sequence,self.snapshot): raise RuntimeError('stale')
            if c['delegation_id'] in self.revoked or c['delegation_id'] in self.claims: raise RuntimeError('replay')
            if c['action_id'] in self.actions: raise RuntimeError('action collision')
            if c['transition_capability_sha256'] in self.capability_digests: raise RuntimeError('transition capability already claimed')
            # A single critical section models the DB transaction.
            self.actions[c['action_id']]={'state':'queued','authorization_decision':'awaiting_approval','delegation_id':c['delegation_id'],'transition_capability_sha256':c['transition_capability_sha256'],'history':[]}
            self.capability_digests.add(c['transition_capability_sha256'])
            self.claims.add(c['delegation_id'])
            self.actions[c['action_id']]['state']='authorized'
            self.actions[c['action_id']]['authorization_decision']='permitted'
    def transition(self,action_id,expected_state,next_state,reason,capability):
        allowed={
            "authorized":{"running","blocked","cancelled","denied"},
            "running":{"awaiting_external_result","succeeded","retryable_failure","permanent_failure","reconciliation_required","blocked"},
            "awaiting_external_result":{"succeeded","retryable_failure","permanent_failure","reconciliation_required"},
            "retryable_failure":{"permanent_failure","blocked","reconciliation_required"},
            "reconciliation_required":{"succeeded","permanent_failure","blocked"},
            "blocked":{"cancelled","denied"},
        }
        with self.lock:
            row=self.actions.get(action_id)
            if not row or row["state"]!=expected_state or next_state not in allowed.get(expected_state,set()):
                raise ValueError("state conflict or transition invalid")
            import hashlib
            if hashlib.sha256(capability.encode()).hexdigest()!=row["transition_capability_sha256"]:
                raise ValueError("action-scoped capability invalid")
            if row["delegation_id"] in self.revoked and next_state not in {"blocked","cancelled","denied"}:
                raise ValueError("delegation revoked")
            row["state"]=next_state
            row.setdefault("history",[]).append({"from":expected_state,"to":next_state,"actor":"agentz-runtime-transition-writer","reason":reason})
    def publish(self,*,expected_sequence,sequence,snapshot_sha256,revoked_ids):
        with self.lock:
            bootstrap=expected_sequence==0 and self.sequence==0 and self.snapshot=='0'*64 and sequence>=0 and not self.claims and not self.revoked
            if not bootstrap and (expected_sequence!=self.sequence or sequence!=self.sequence+1): raise RuntimeError('sequence conflict')
            self.revoked.update(revoked_ids); self.sequence=sequence; self.snapshot=snapshot_sha256
@pytest.fixture
def broker(signed):
    snap=signed['body']['revocations']['payload']; db=MemoryDB(hashlib.sha256(canonical(snap)).hexdigest())
    return TestClient(create_app(database=db,runtime_token=TOKEN,admin_token=ADMIN,owner_public_key=signed['public'])),db

def test_valid_signed_claim(signed,broker):
    c,db=broker; r=c.post('/v1/claims',json=signed['body'],headers={'Authorization':'Bearer '+TOKEN})
    assert r.status_code==200 and 'delegation-0001' in db.claims
    action_id='agentz:'+hashlib.sha256((signed['body']['workflow_id']+'\0'+signed['body']['request_id']).encode()).hexdigest()
    assert (db.actions[action_id]['state'],db.actions[action_id]['authorization_decision']) == ('authorized','permitted')

def test_runtime_transition_route_is_authenticated_and_state_bound(signed,broker):
    c,db=broker
    assert c.post('/v1/claims',json=signed['body'],headers={'Authorization':'Bearer '+TOKEN}).status_code==200
    action_id=next(iter(db.actions))
    body={"expected_state":"authorized","next_state":"running","reason":"worker accepted execution"}
    assert c.post(f'/v1/actions/{action_id}/transition',json=body).status_code==401
    # The shared runtime bearer alone is not enough to mutate a known action.
    assert c.post(f'/v1/actions/{action_id}/transition',json=body,headers={'Authorization':'Bearer '+TOKEN}).status_code==409
    capability=signed["body"]["transition_capability"]
    response=c.post(f'/v1/actions/{action_id}/transition',json=body,headers={'Authorization':'Bearer '+capability})
    assert response.status_code==200 and response.json()["state"]=="running"
    assert db.actions[action_id]["history"][-1]=={
        "from":"authorized","to":"running","actor":"agentz-runtime-transition-writer","reason":"worker accepted execution"
    }
    assert c.post(f'/v1/actions/{action_id}/transition',json=body,headers={'Authorization':'Bearer '+capability}).status_code==409
    invalid={"expected_state":"running","next_state":"authorized","reason":"attempt rollback"}
    assert c.post(f'/v1/actions/{action_id}/transition',json=invalid,headers={'Authorization':'Bearer '+capability}).status_code==409


def test_transition_capability_is_bound_to_exact_claimed_action(signed,broker):
    c,db=broker
    first=c.post('/v1/claims',json=signed["body"],headers={"Authorization":"Bearer "+TOKEN})
    assert first.status_code==200
    second_body=dict(signed["body"])
    second_request="request-00000002"
    second_request_sha="d"*64
    second_capability="z"*48
    second_delegation=dict(
        signed["body"]["delegation"]["payload"],
        delegation_id="delegation-0002",
        request_id=second_request,
        request_sha256=second_request_sha,
    )
    second_body.update({
        "request_id":second_request,
        "request_sha256":second_request_sha,
        "transition_capability":second_capability,
        "transition_capability_sha256":hashlib.sha256(second_capability.encode()).hexdigest(),
        "delegation":signed["envelope"](second_delegation),
    })
    second=c.post('/v1/claims',json=second_body,headers={"Authorization":"Bearer "+TOKEN})
    assert second.status_code==200
    first_id=first.json()["action_id"]
    second_id=second.json()["action_id"]
    action={"expected_state":"authorized","next_state":"running","reason":"cross-action attempt"}
    assert c.post(f"/v1/actions/{second_id}/transition",json=action,
                  headers={"Authorization":"Bearer "+signed["body"]["transition_capability"]}).status_code==409
    assert db.actions[second_id]["state"]=="authorized"
    assert c.post(f"/v1/actions/{second_id}/transition",json=action,
                  headers={"Authorization":"Bearer "+second_capability}).status_code==200
    assert first_id!=second_id


def test_transition_capability_cannot_be_reused_across_claims(signed,broker):
    c,db=broker
    first=c.post('/v1/claims',json=signed["body"],headers={"Authorization":"Bearer "+TOKEN})
    assert first.status_code==200
    reused=dict(signed["body"])
    second_request="request-00000009"
    second_request_sha="e"*64
    second_delegation=dict(
        signed["body"]["delegation"]["payload"],
        delegation_id="delegation-reuse-0009",
        request_id=second_request,
        request_sha256=second_request_sha,
    )
    reused.update({
        "request_id":second_request,
        "request_sha256":second_request_sha,
        # Deliberately reuse the first action's bearer and digest.
        "delegation":signed["envelope"](second_delegation),
    })
    rejected=c.post('/v1/claims',json=reused,headers={"Authorization":"Bearer "+TOKEN})
    assert rejected.status_code==503
    assert len(db.actions)==1


def test_revoked_delegation_cannot_start_after_claim(signed,broker):
    c,db=broker
    assert c.post('/v1/claims',json=signed['body'],headers={'Authorization':'Bearer '+TOKEN}).status_code==200
    snap={"revoked_delegation_ids":["delegation-0001"],"updated_at":int(time.time()),"sequence":2}
    publish={"expected_sequence":1,"snapshot":signed["envelope"](snap)}
    assert c.post('/v1/revocations',json=publish,headers={'Authorization':'Bearer '+ADMIN}).status_code==200
    action_id=next(iter(db.actions))
    body={"expected_state":"authorized","next_state":"running","reason":"start after revocation"}
    capability=signed["body"]["transition_capability"]
    assert c.post(f'/v1/actions/{action_id}/transition',json=body,headers={'Authorization':'Bearer '+capability}).status_code==409


def test_duplicate_and_bad_signature_rejected(signed,broker):
    c,_=broker; h={'Authorization':'Bearer '+TOKEN}
    assert c.post('/v1/claims',json=signed['body'],headers=h).status_code==200
    assert c.post('/v1/claims',json=signed['body'],headers=h).status_code==503
    bad=dict(signed['body']); bad['delegation']=dict(bad['delegation'],signature=base64.b64encode(b'x'*64).decode())
    assert c.post('/v1/claims',json=bad,headers=h).status_code==403

def test_broker_db_outage_and_missing_runtime_auth(signed):
    class Down:
        def consume(self,c): raise OSError('database offline')
    c=TestClient(create_app(database=Down(),runtime_token=TOKEN,owner_public_key=signed['public']))
    assert c.post('/v1/claims',json=signed['body'],headers={'Authorization':'Bearer '+TOKEN}).status_code==503
    assert c.post('/v1/claims',json=signed['body']).status_code==401

def test_admin_revocation_is_monotonic_and_separate(signed,broker):
    c,db=broker; snap={'revoked_delegation_ids':['delegation-0001'],'updated_at':int(time.time()),'sequence':2}
    body={'expected_sequence':1,'snapshot':signed['envelope'](snap)}
    r=c.post('/v1/revocations',json=body,headers={'Authorization':'Bearer '+ADMIN})
    assert r.status_code==200 and db.sequence==2 and 'delegation-0001' in db.revoked
    stale=c.post('/v1/revocations',json=body,headers={'Authorization':'Bearer '+ADMIN})
    assert stale.status_code==503

def test_ambiguous_timeout_is_single_attempt_no_fallback(signed,monkeypatch,tmp_path):
    calls=[]
    def lost(*a,**kw): calls.append(1); raise httpx.ReadTimeout('response lost after commit')
    monkeypatch.setattr(httpx,'post',lost)
    env={'AGENTZ_REPLAY_BROKER_URL':'https://broker.example','AGENTZ_REPLAY_BROKER_TOKEN':TOKEN}
    with pytest.raises(DelegationDenied,match='indeterminate'):
        _claim_via_broker(env,'api:api_scan',SHA,signed['body']['delegation'],signed['body']['revocations'],
                          'request-00000001',signed['body']['request_sha256'],signed['body']['transition_capability'])
    assert calls==[1] and not list(tmp_path.iterdir())


def test_initial_signed_revocation_snapshot_can_bootstrap_empty_store(signed):
    db=MemoryDB('0'*64); db.sequence=0
    c=TestClient(create_app(database=db,runtime_token=TOKEN,admin_token=ADMIN,owner_public_key=signed['public']))
    snap={'revoked_delegation_ids':['delegation-0001'],'updated_at':int(time.time()),'sequence':7}
    body={'expected_sequence':0,'snapshot':signed['envelope'](snap)}
    result=c.post('/v1/revocations',json=body,headers={'Authorization':'Bearer '+ADMIN})
    assert result.status_code==200 and db.sequence==7 and 'delegation-0001' in db.revoked
    stale=c.post('/v1/revocations',json=body,headers={'Authorization':'Bearer '+ADMIN})
    assert stale.status_code==503


def test_sequence_zero_revocation_snapshot_must_be_empty(signed):
    db=MemoryDB('0'*64); db.sequence=0
    c=TestClient(create_app(database=db,runtime_token=TOKEN,admin_token=ADMIN,owner_public_key=signed['public']))
    snap={'revoked_delegation_ids':['delegation-0001'],'updated_at':int(time.time()),'sequence':0}
    result=c.post('/v1/revocations',json={'expected_sequence':0,'snapshot':signed['envelope'](snap)},headers={'Authorization':'Bearer '+ADMIN})
    assert result.status_code==403 and db.sequence==0 and not db.revoked


def test_lost_claim_response_retains_private_action_capability(signed, monkeypatch):
    from agentz.core.owner_delegation import ClaimIndeterminate

    calls = []
    def lost_response(*args, **kwargs):
        calls.append((args, kwargs))
        raise httpx.ReadTimeout("broker committed claim, response lost")

    monkeypatch.setattr(httpx, "post", lost_response)
    body = signed["body"]
    env = {
        "AGENTZ_REPLAY_BROKER_URL": "https://broker.example.test",
        "AGENTZ_REPLAY_BROKER_TOKEN": TOKEN,
    }
    with pytest.raises(ClaimIndeterminate) as caught:
        _claim_via_broker(
            env, body["workflow_id"], body["source_sha"], body["delegation"],
            body["revocations"], body["request_id"], body["request_sha256"],
            body["transition_capability"],
        )
    expected_id = "agentz:" + hashlib.sha256(
        (body["workflow_id"] + "\0" + body["request_id"]).encode()
    ).hexdigest()
    assert caught.value.authorization.action_id == expected_id
    assert caught.value.authorization.transition_capability == body["transition_capability"]
    assert len(calls) == 1
