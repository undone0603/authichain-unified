from __future__ import annotations
import hashlib, hmac, os, re, time
from fastapi import FastAPI, Header, HTTPException, Request
from .database import ReplayDatabase
from .protocol import ID_RE, canonical, pinned_key, validate_claim, verify_envelope
class UnconfiguredDatabase:
    def consume(self, claim): raise RuntimeError("database not configured")
    def transition(self, *args, **kwargs): raise RuntimeError("database not configured")
    def publish(self, **kwargs): raise RuntimeError("database not configured")
def create_app(*, database=None, runtime_token=None, admin_token=None, owner_public_key=None, response_delay=0.0):
    runtime_token=os.getenv("AGENTZ_REPLAY_RUNTIME_TOKEN","") if runtime_token is None else runtime_token
    admin_token=os.getenv("AGENTZ_REPLAY_ADMIN_TOKEN","") if admin_token is None else admin_token
    owner_public_key=os.getenv("AGENTZ_OWNER_PUBLIC_KEY","") if owner_public_key is None else owner_public_key
    if database is None:
        dsn=os.getenv("DATABASE_URL",""); admin_dsn=os.getenv("ADMIN_DATABASE_URL",""); database=ReplayDatabase(dsn,admin_dsn) if dsn else UnconfiguredDatabase()
    try: key=pinned_key(owner_public_key)
    except (ValueError,TypeError): key=None
    app=FastAPI(title="AgentZ isolated replay broker",docs_url=None,redoc_url=None,openapi_url=None)
    app.state.database=database; app.state.runtime_token=runtime_token; app.state.admin_token=admin_token
    app.state.owner_key=key; app.state.response_delay=response_delay
    def auth(value, expected, label):
        if not expected or len(expected)<32 or not value or not hmac.compare_digest(value,expected): raise HTTPException(401,f"{label} authentication failed")
    @app.get("/health")
    async def health(): return {"status":"ok","authority":"replay-only"}
    @app.post("/v1/claims")
    async def claim(request:Request, authorization:str|None=Header(default=None)):
        auth(authorization[7:] if authorization and authorization.startswith("Bearer ") else None,app.state.runtime_token,"runtime")
        if app.state.owner_key is None: raise HTTPException(503,"owner verification key unavailable")
        try:
            claim_body=await request.json()
            data=validate_claim(claim_body,app.state.owner_key)
        except PermissionError as exc: raise HTTPException(403,"delegation revoked") from exc
        except (ValueError,TypeError) as exc: raise HTTPException(403,"owner authorization invalid") from exc
        try: app.state.database.consume(data)
        except Exception as exc: raise HTTPException(503,"durable claim unavailable or indeterminate") from exc
        if app.state.response_delay:
            import asyncio
            await asyncio.sleep(app.state.response_delay)
        return {"claimed":True,"action_id":data["action_id"],"transition_capability":claim_body["transition_capability"]}
    @app.post("/v1/actions/{action_id}/transition")
    async def transition(action_id:str, request:Request, authorization:str|None=Header(default=None)):
        capability=authorization[7:] if authorization and authorization.startswith("Bearer ") else None
        if not isinstance(capability,str) or len(capability)<40:
            raise HTTPException(401,"action-scoped transition capability required")
        try:
            body=await request.json()
            if (not isinstance(body,dict) or set(body)!={"expected_state","next_state","reason"}
                or not isinstance(body["expected_state"],str) or not isinstance(body["next_state"],str)
                or not isinstance(body["reason"],str) or not 1<=len(body["reason"].strip())<=512):
                raise ValueError("transition request invalid")
            if not re.fullmatch(r"agentz:[0-9a-f]{64}",action_id):
                raise ValueError("action identifier invalid")
            app.state.database.transition(action_id,body["expected_state"],body["next_state"],body["reason"].strip(),capability)
        except HTTPException: raise
        except ValueError as exc: raise HTTPException(409,"lifecycle transition rejected") from exc
        except Exception as exc: raise HTTPException(503,"lifecycle transition unavailable or indeterminate") from exc
        return {"transitioned":True,"action_id":action_id,"state":body["next_state"]}

    @app.post("/v1/revocations")
    async def publish(request:Request, authorization:str|None=Header(default=None)):
        auth(authorization[7:] if authorization and authorization.startswith("Bearer ") else None,app.state.admin_token,"admin")
        if app.state.owner_key is None: raise HTTPException(503,"owner verification key unavailable")
        try:
            body=await request.json()
            if not isinstance(body,dict) or set(body)!={"expected_sequence","snapshot"} or type(body["expected_sequence"]) is not int or body["expected_sequence"]<0: raise ValueError("request invalid")
            snap=verify_envelope(body["snapshot"],app.state.owner_key,"revocation snapshot")
            if set(snap)!={"revoked_delegation_ids","updated_at","sequence"}: raise ValueError("snapshot schema")
            ids,updated,seq=snap["revoked_delegation_ids"],snap["updated_at"],snap["sequence"]
            if not isinstance(ids,list) or any(not isinstance(x,str) or not ID_RE.fullmatch(x) for x in ids) or len(ids)!=len(set(ids)) or type(updated)is not int or type(seq)is not int or (seq==0 and ids): raise ValueError("snapshot invalid")
            advance_ok=(seq==body["expected_sequence"]+1) or (body["expected_sequence"]==0 and seq>=0)
            if not advance_ok or updated>int(time.time())+30: raise ValueError("snapshot invalid")
            digest=hashlib.sha256(canonical(snap)).hexdigest()
            app.state.database.publish(expected_sequence=body["expected_sequence"],sequence=seq,snapshot_sha256=digest,revoked_ids=ids)
        except HTTPException: raise
        except ValueError as exc: raise HTTPException(403,"revocation snapshot invalid") from exc
        except Exception as exc: raise HTTPException(503,"revocation store unavailable") from exc
        return {"published":True,"sequence":seq,"snapshot_sha256":digest}
    return app
app=create_app()
