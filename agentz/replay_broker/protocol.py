from __future__ import annotations
import base64, hashlib, json, re, time
from typing import Any
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
ID_RE = re.compile(r"^[A-Za-z0-9._:-]{8,160}$")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
def canonical(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
def verify_envelope(envelope: Any, key: Ed25519PublicKey, label: str) -> dict:
    if not isinstance(envelope, dict) or set(envelope) != {"payload", "signature"} or not isinstance(envelope["payload"], dict) or not isinstance(envelope["signature"], str):
        raise ValueError(f"{label} envelope malformed")
    try: key.verify(base64.b64decode(envelope["signature"], validate=True), canonical(envelope["payload"]))
    except (ValueError, TypeError, InvalidSignature) as exc: raise ValueError(f"{label} signature invalid") from exc
    return envelope["payload"]
def pinned_key(value: str) -> Ed25519PublicKey:
    raw=base64.b64decode(value, validate=True)
    if len(raw)!=32: raise ValueError("owner key must be 32 bytes")
    return Ed25519PublicKey.from_public_bytes(raw)
def validate_claim(body: Any, key: Ed25519PublicKey, *, now: int | None=None) -> dict:
    if not isinstance(body,dict) or set(body)!={"workflow_id","source_sha","request_id","request_sha256","transition_capability_sha256","transition_capability","delegation","revocations"}: raise ValueError("claim schema invalid")
    workflow,source,request=body["workflow_id"],body["source_sha"],body["request_id"]
    request_sha256,cap_sha,cap=body["request_sha256"],body["transition_capability_sha256"],body["transition_capability"]
    if not isinstance(request_sha256,str) or not re.fullmatch(r"[0-9a-f]{64}",request_sha256): raise ValueError("request digest invalid")
    if not isinstance(cap_sha,str) or not re.fullmatch(r"[0-9a-f]{64}",cap_sha): raise ValueError("transition digest invalid")
    if not isinstance(cap,str) or len(cap)<40 or hashlib.sha256(cap.encode("ascii")).hexdigest()!=cap_sha: raise ValueError("transition capability invalid")
    if not isinstance(workflow,str) or not 8<=len(workflow)<=192 or not isinstance(source,str) or not SHA_RE.fullmatch(source) or not isinstance(request,str) or not ID_RE.fullmatch(request): raise ValueError("claim scope malformed")
    d=verify_envelope(body["delegation"],key,"delegation"); r=verify_envelope(body["revocations"],key,"revocation")
    if set(d)!={"delegation_id","workflow_id","source_sha","request_id","request_sha256","issued_at","expires_at"}: raise ValueError("delegation schema invalid")
    did=d["delegation_id"]
    if not isinstance(did,str) or not ID_RE.fullmatch(did) or (d["workflow_id"],d["source_sha"],d["request_id"],d["request_sha256"])!=(workflow,source,request,request_sha256): raise ValueError("delegation scope or request-content mismatch")
    now=int(time.time()) if now is None else int(now); issued,expires=d["issued_at"],d["expires_at"]
    if type(issued)is not int or type(expires)is not int or issued>now+30 or expires<=now or expires<=issued or expires-issued>3600: raise ValueError("delegation expired or timestamps invalid")
    if set(r)!={"revoked_delegation_ids","updated_at","sequence"}: raise ValueError("revocation schema invalid")
    ids,updated,seq=r["revoked_delegation_ids"],r["updated_at"],r["sequence"]
    if not isinstance(ids,list) or any(not isinstance(x,str) or not ID_RE.fullmatch(x) for x in ids) or len(ids)!=len(set(ids)) or type(updated)is not int or updated>now+30 or type(seq)is not int or seq<0 or (seq==0 and ids): raise ValueError("revocation snapshot invalid")
    if did in ids: raise PermissionError("delegation revoked")
    action_id = "agentz:" + hashlib.sha256((workflow + "\0" + request).encode("utf-8")).hexdigest()
    return {"delegation_id":did,"request_id":request,"action_scope":workflow,"source_sha":source,
            "delegation_sha256":hashlib.sha256(canonical(d)).hexdigest(),"expires_at":expires,
            "revocation_sequence":seq,"revocation_sha256":hashlib.sha256(canonical(r)).hexdigest(),
            "request_sha256":request_sha256,"transition_capability_sha256":cap_sha,"action_id":action_id}
