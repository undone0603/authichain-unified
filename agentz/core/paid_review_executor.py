"""Signed, bounded, read-only executor for paid MCP/A2A review jobs."""
from __future__ import annotations
import hashlib, hmac, ipaddress, json, os, re, socket, sqlite3, time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
import httpx

SERVICE_ID="mcp.a2a.review.250"
OFFER_VERSION="mcp-a2a-review-250-v1"
AMOUNT=25000
CURRENCY="usd"
MAX_AGE=300
MAX_BYTES=1_000_000
ORDER_ID=re.compile(r"^[A-Za-z0-9_-]{12,80}$")
JOB_ID=re.compile(r"^[A-Za-z0-9_-]{12,100}$")

class PaidReviewError(ValueError): pass
class DuplicatePaidReview(PaidReviewError): pass

def canonical_job(job: dict[str, Any]) -> bytes:
    return json.dumps(job,sort_keys=True,separators=(",",":"),ensure_ascii=True).encode()

def sign_job(job: dict[str, Any], secret: str) -> str:
    if not secret: raise ValueError("signing secret required")
    return "sha256="+hmac.new(secret.encode(),canonical_job(job),hashlib.sha256).hexdigest()

def validate_public_https_url(value: Any) -> str:
    if not isinstance(value,str) or len(value)>2048: raise PaidReviewError("invalid endpoint URL")
    p=urlsplit(value)
    if p.scheme!="https" or not p.hostname or p.username or p.password: raise PaidReviewError("public HTTPS endpoint required")
    if p.port not in (None,443) or p.query or p.fragment: raise PaidReviewError("HTTPS port 443 without query or fragment required")
    host=p.hostname.lower().rstrip(".")
    if host in {"localhost","metadata.google.internal"} or host.endswith((".local",".internal",".localhost")): raise PaidReviewError("private hostname forbidden")
    try: ip=ipaddress.ip_address(host)
    except ValueError:
        if "." not in host or not all(c.isascii() and (c.isalnum() or c in ".-") for c in host): raise PaidReviewError("invalid public hostname")
    else:
        if not ip.is_global: raise PaidReviewError("private IP forbidden")
    return value

def _assert_public_dns(url: str) -> None:
    try: addrs={x[4][0] for x in socket.getaddrinfo(urlsplit(url).hostname,443,type=socket.SOCK_STREAM)}
    except OSError as exc: raise PaidReviewError("endpoint DNS resolution failed") from exc
    if not addrs or any(not ipaddress.ip_address(a).is_global for a in addrs): raise PaidReviewError("endpoint resolved to a non-public address")

def validate_job(job: dict[str,Any],secret: str,signature: str,*,now: int|None=None) -> dict[str,Any]:
    required={"order_id","job_id","service_id","offer_version","amount","currency","payment_status","scope_accepted","issued_at","expires_at","mcp_endpoint"}
    allowed=required|{"a2a_agent_card_url"}
    if not isinstance(job,dict) or set(job)-allowed or not required.issubset(job): raise PaidReviewError("job fields do not match fixed schema")
    if not secret: raise RuntimeError("AUTHICHAIN_PAID_REVIEW_HMAC_SECRET is not configured")
    if not isinstance(signature,str) or not hmac.compare_digest(signature,sign_job(job,secret)): raise PaidReviewError("invalid AuthiChain job signature")
    if not isinstance(job["order_id"],str) or not ORDER_ID.fullmatch(job["order_id"]) or not isinstance(job["job_id"],str) or not JOB_ID.fullmatch(job["job_id"]): raise PaidReviewError("invalid order or job identifier")
    if (job["service_id"],job["offer_version"],job["amount"],job["currency"],job["payment_status"],job["scope_accepted"])!=(SERVICE_ID,OFFER_VERSION,AMOUNT,CURRENCY,"paid",True): raise PaidReviewError("paid order and exact accepted scope required")
    issued,expires=job["issued_at"],job["expires_at"]; current=int(time.time() if now is None else now)
    if not isinstance(issued,int) or isinstance(issued,bool) or not isinstance(expires,int) or isinstance(expires,bool) or expires<=current or issued>current+30 or expires<=issued or expires-issued>MAX_AGE or current-issued>MAX_AGE: raise PaidReviewError("job attestation expired or outside time window")
    validate_public_https_url(job["mcp_endpoint"])
    if job.get("a2a_agent_card_url") is not None: validate_public_https_url(job["a2a_agent_card_url"])
    return job

def _claim_order(order_id: str) -> str:
    db=os.environ.get("AGENTZ_PAID_REVIEW_STATE_DB",""); out=os.environ.get("AGENTZ_PAID_REVIEW_EVIDENCE_DIR","")
    if not db or not out: raise RuntimeError("durable paid-review state DB and evidence directory must be configured")
    dbp=Path(db); outp=Path(out); dbp.parent.mkdir(parents=True,exist_ok=True,mode=0o700); outp.mkdir(parents=True,exist_ok=True,mode=0o700)
    try: os.chmod(dbp.parent,0o700); os.chmod(outp,0o700)
    except OSError: pass
    with sqlite3.connect(str(dbp),timeout=10) as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS paid_review_jobs(order_id TEXT PRIMARY KEY,job_id TEXT NOT NULL,status TEXT NOT NULL,artifact_path TEXT,artifact_sha256 TEXT,created_at INTEGER NOT NULL)")
        conn.execute("BEGIN IMMEDIATE")
        if conn.execute("SELECT 1 FROM paid_review_jobs WHERE order_id=?",(order_id,)).fetchone(): raise DuplicatePaidReview("order already claimed; duplicate execution refused")
        conn.execute("INSERT INTO paid_review_jobs VALUES(?,?,?,NULL,NULL,?)",(order_id,"","in_progress",int(time.time())))
    return str(outp)

def _finish(order_id: str,job_id: str,status: str,path: str|None,digest: str|None) -> None:
    with sqlite3.connect(os.environ["AGENTZ_PAID_REVIEW_STATE_DB"],timeout=10) as conn:
        conn.execute("UPDATE paid_review_jobs SET job_id=?,status=?,artifact_path=?,artifact_sha256=? WHERE order_id=?",(job_id,status,path,digest,order_id))

def _rpc_payload(response: httpx.Response) -> dict[str,Any]:
    if len(response.content)>MAX_BYTES: raise PaidReviewError("MCP response exceeded size limit")
    if "text/event-stream" in response.headers.get("content-type","").lower():
        lines=[x[5:].strip() for x in response.text.splitlines() if x.startswith("data:")]
        if not lines: raise PaidReviewError("MCP stream had no data event")
        data=json.loads(lines[-1])
    else: data=response.json()
    if not isinstance(data,dict) or data.get("jsonrpc")!="2.0" or "error" in data: raise PaidReviewError("invalid or error MCP JSON-RPC response")
    return data

async def _mcp_discovery(client: httpx.AsyncClient,url: str) -> dict[str,Any]:
    headers={"Accept":"application/json, text/event-stream","Content-Type":"application/json"}
    init={"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"AuthiChain-Paid-Review","version":"1.0.0"}}}
    r=await client.post(url,headers=headers,json=init)
    if r.is_redirect or r.is_error: raise PaidReviewError("MCP initialize request failed")
    first=_rpc_payload(r)
    if first.get("id")!=1 or not isinstance(first.get("result"),dict): raise PaidReviewError("MCP initialize response mismatch")
    sid=r.headers.get("mcp-session-id")
    if sid: headers["MCP-Session-Id"]=sid
    await client.post(url,headers=headers,json={"jsonrpc":"2.0","method":"notifications/initialized"})
    r=await client.post(url,headers=headers,json={"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})
    if r.is_redirect or r.is_error: raise PaidReviewError("MCP tools/list request failed")
    result=_rpc_payload(r)
    if result.get("id")!=2 or not isinstance(result.get("result"),dict) or not isinstance(result["result"].get("tools",[]),list): raise PaidReviewError("MCP tools/list response mismatch")
    tools=result["result"].get("tools",[])
    if len(tools)>500: raise PaidReviewError("MCP tool catalogue exceeded limit")
    safe=[]
    for tool in tools:
        if not isinstance(tool,dict) or not isinstance(tool.get("name"),str): raise PaidReviewError("invalid MCP tool entry")
        safe.append({"name":tool["name"][:200],"description":str(tool.get("description",""))[:2000],"inputSchema":tool.get("inputSchema") if isinstance(tool.get("inputSchema"),dict) else {}})
    return {"protocolVersion":first["result"].get("protocolVersion"),"serverInfo":first["result"].get("serverInfo",{}),"tools":safe,"tool_count":len(safe),"tool_invocations":0}

async def execute_paid_review(job: dict[str,Any],signature: str,*,now: int|None=None) -> dict[str,Any]:
    validate_job(job,os.environ.get("AUTHICHAIN_PAID_REVIEW_HMAC_SECRET",""),signature,now=now)
    if os.environ.get("AGENTZ_PAID_REVIEW_NETWORK_ISOLATED")!="true": raise RuntimeError("network-isolated outbound policy must be enabled before execution")
    _assert_public_dns(job["mcp_endpoint"])
    if job.get("a2a_agent_card_url"): _assert_public_dns(job["a2a_agent_card_url"])
    evidence_dir=_claim_order(job["order_id"])
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(15.0),follow_redirects=False,trust_env=False) as client:
            mcp=await _mcp_discovery(client,job["mcp_endpoint"]); a2a=None
            if job.get("a2a_agent_card_url"):
                r=await client.get(job["a2a_agent_card_url"],headers={"Accept":"application/json"})
                if r.is_redirect or r.is_error or len(r.content)>MAX_BYTES: raise PaidReviewError("A2A agent-card request failed or exceeded size limit")
                a2a=r.json()
                if not isinstance(a2a,dict): raise PaidReviewError("A2A agent card must be a JSON object")
        report={"schema":"authichain.paid-review.discovery.v1","classification":"agent-produced-evidence-not-independent-acceptance","order_id":job["order_id"],"job_id":job["job_id"],"service_id":SERVICE_ID,"offer_version":OFFER_VERSION,"scope":{"amount":AMOUNT,"currency":CURRENCY},"execution":{"mode":"read-only-discovery","tool_invocations":0,"production_writes":0},"mcp":mcp,"a2a_agent_card":a2a,"completed_at":int(time.time())}
        raw=(json.dumps(report,sort_keys=True,separators=(",",":"),ensure_ascii=True)+"\n").encode(); digest=hashlib.sha256(raw).hexdigest()
        path=Path(evidence_dir)/(job["order_id"]+".json"); fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,"wb") as stream: stream.write(raw); stream.flush(); os.fsync(stream.fileno())
        _finish(job["order_id"],job["job_id"],"completed",str(path),digest)
        return {"status":"completed","order_id":job["order_id"],"job_id":job["job_id"],"artifact_path":str(path),"artifact_sha256":"sha256:"+digest,"evidence_classification":"agent-produced-evidence-not-independent-acceptance","execution_mode":"read-only-discovery","tool_invocations":0}
    except Exception:
        _finish(job["order_id"],job["job_id"],"failed",None,None); raise
