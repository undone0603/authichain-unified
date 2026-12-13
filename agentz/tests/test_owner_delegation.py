"""Hermetic source-binding and signed-delegation negative tests."""
import base64, json, time
from pathlib import Path
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from agentz.core.owner_delegation import DelegationDenied, authorize_live_action, transition_live_action
from agentz.core.release_identity import verify_source_binding
SHA, WORKFLOW, REQUEST = "a" * 40, "research_probe", "request-00000001"
def _canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
@pytest.fixture
def signed_env(tmp_path):
    private = Ed25519PrivateKey.generate()
    public = private.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    identity = tmp_path / "agentz-build.json"; identity.write_text(json.dumps({"source_sha": SHA}))
    delegation = tmp_path / "delegation.json"; revocations = tmp_path / "revocations.json"
    replay = tmp_path / "replays"; replay.mkdir(mode=0o700); now = int(time.time())
    def sign(payload):
        return {"payload": payload, "signature": base64.b64encode(private.sign(_canonical(payload))).decode()}
    def write_delegation(**changes):
        payload = {"delegation_id":"delegation-0001", "workflow_id":WORKFLOW, "source_sha":SHA,
                   "request_id":REQUEST, "issued_at":now-1, "expires_at":now+300}
        payload.update(changes); delegation.write_text(json.dumps(sign(payload)))
    def write_revocations(ids=()):
        revocations.write_text(json.dumps(sign({"revoked_delegation_ids":list(ids), "updated_at":now, "sequence":1})))
    write_delegation(); write_revocations()
    env = {"AGENTZ_SOURCE_SHA":SHA, "AGENTZ_BUILD_IDENTITY_FILE":str(identity),
           "AGENTZ_OWNER_PUBLIC_KEY":base64.b64encode(public).decode(),
           "AGENTZ_DELEGATION_FILE":str(delegation), "AGENTZ_REVOCATION_FILE":str(revocations),
           "AGENTZ_REVOCATION_SEQUENCE":"1", "AGENTZ_REPLAY_BROKER_URL":"https://replay.example.test",
           "AGENTZ_REPLAY_BROKER_TOKEN":"r"*40}
    return {"env":env, "now":now, "write_delegation":write_delegation,
            "write_revocations":write_revocations, "delegation":delegation, "identity":identity, "replay":replay}
def test_source_binding_accepts_exact_image_sha(signed_env):
    assert verify_source_binding(signed_env["env"]) == SHA
@pytest.mark.parametrize("sha", ["", "bad", "b"*40])
def test_source_binding_rejects_missing_malformed_or_mismatch(signed_env, sha):
    with pytest.raises(RuntimeError): verify_source_binding(dict(signed_env["env"], AGENTZ_SOURCE_SHA=sha))
def test_source_binding_rejects_missing_identity(signed_env):
    env=dict(signed_env["env"], AGENTZ_BUILD_IDENTITY_FILE=str(Path(signed_env["identity"]).with_name("missing")))
    with pytest.raises(RuntimeError): verify_source_binding(env)
def test_valid_delegation_claims_through_broker(signed_env, monkeypatch):
    import httpx
    calls=[]
    class Response:
        status_code=200
        def json(self): return {"claimed": True}
    monkeypatch.setattr(httpx, "post", lambda url, **kw: (calls.append((url,kw)) or Response()))
    action_id = authorize_live_action(WORKFLOW, {"request_id":REQUEST}, environ=signed_env["env"], now=signed_env["now"])
    assert action_id == "agentz:" + __import__("hashlib").sha256((WORKFLOW + "\0" + REQUEST).encode()).hexdigest()
    assert len(calls)==1 and calls[0][0]=="https://replay.example.test/v1/claims"
    assert calls[0][1]["json"]["delegation"]["payload"]["delegation_id"]=="delegation-0001"
    assert not list(signed_env["replay"].iterdir())
def test_missing_delegation_fails_closed(signed_env):
    env=dict(signed_env["env"], AGENTZ_DELEGATION_FILE="")
    with pytest.raises(DelegationDenied, match="path is not configured"):
        authorize_live_action(WORKFLOW, {"request_id":REQUEST}, environ=env, now=signed_env["now"])
def test_malformed_delegation_fails_closed(signed_env):
    signed_env["delegation"].write_text("not-json")
    with pytest.raises(DelegationDenied, match="malformed"):
        authorize_live_action(WORKFLOW, {"request_id":REQUEST}, environ=signed_env["env"], now=signed_env["now"])
def test_expired_delegation_rejected(signed_env):
    signed_env["write_delegation"](expires_at=signed_env["now"])
    with pytest.raises(DelegationDenied, match="expired"):
        authorize_live_action(WORKFLOW, {"request_id":REQUEST}, environ=signed_env["env"], now=signed_env["now"])
def test_wrong_workflow_scope_rejected(signed_env):
    signed_env["write_delegation"](workflow_id="payment")
    with pytest.raises(DelegationDenied, match="scope mismatch"):
        authorize_live_action(WORKFLOW, {"request_id":REQUEST}, environ=signed_env["env"], now=signed_env["now"])
def test_wrong_request_scope_rejected(signed_env):
    with pytest.raises(DelegationDenied, match="request scope mismatch"):
        authorize_live_action(WORKFLOW, {"request_id":"request-00000002"}, environ=signed_env["env"], now=signed_env["now"])
def test_revoked_delegation_rejected_before_broker(signed_env, monkeypatch):
    import httpx
    signed_env["write_revocations"](["delegation-0001"])
    monkeypatch.setattr(httpx, "post", lambda *a, **k: pytest.fail("revoked grant reached broker"))
    with pytest.raises(DelegationDenied, match="revoked"):
        authorize_live_action(WORKFLOW, {"request_id":REQUEST}, environ=signed_env["env"], now=signed_env["now"])
def test_invalid_revocation_signature_rejected(signed_env):
    payload={"revoked_delegation_ids":[], "updated_at":signed_env["now"], "sequence":1}
    path=Path(signed_env["env"]["AGENTZ_REVOCATION_FILE"])
    path.write_text(json.dumps({"payload":payload, "signature":base64.b64encode(b"x"*64).decode()}))
    with pytest.raises(DelegationDenied, match="signature invalid"):
        authorize_live_action(WORKFLOW, {"request_id":REQUEST}, environ=signed_env["env"], now=signed_env["now"])


def test_runner_blocks_before_context_fetcher_without_owner_delegation(monkeypatch, tmp_path):
    import types
    from agentz.core import runner
    from agentz.core.modes import Mode
    calls = []
    monkeypatch.setattr(runner, "live_dispatch_denial", lambda *args: None)
    monkeypatch.setattr(runner, "check_all", lambda required: ([], []))
    monkeypatch.setattr("subprocess.check_output", lambda *a, **k: calls.append("fetcher"))
    monkeypatch.delenv("AGENTZ_SOURCE_SHA", raising=False)
    workflow = runner.Workflow(
        id=WORKFLOW, title="test", priority="low", blocks_revenue=False,
        handler="must_not_import", type="shell", estimated_minutes=1,
        risk_class="low", context_fetcher="echo forbidden",
    )
    result = runner.execute(workflow, Mode.AUTO, audit_log_path=tmp_path / "runs.jsonl")
    assert result.status == "blocked"
    assert "owner delegation gate" in result.notes
    assert calls == []



def test_lifecycle_transition_uses_runtime_broker_and_exact_receipt(signed_env, monkeypatch):
    import httpx
    calls=[]
    action_id="agentz:"+"b"*64
    class Response:
        status_code=200
        def json(self):
            return {"transitioned":True,"action_id":action_id,"state":"running"}
    monkeypatch.setattr(httpx,"post",lambda url,**kw:(calls.append((url,kw)) or Response()))
    transition_live_action(action_id,"authorized","running","CLI worker began",environ=signed_env["env"])
    assert len(calls)==1
    assert calls[0][0]==f"https://replay.example.test/v1/actions/{action_id}/transition"
    assert calls[0][1]["json"]=={
        "expected_state":"authorized","next_state":"running","reason":"CLI worker began"
    }


def test_lifecycle_transition_timeout_is_indeterminate_and_not_retried(signed_env,monkeypatch):
    import httpx
    calls=[]
    def timeout(*args,**kwargs):
        calls.append(1)
        raise httpx.ReadTimeout("response lost")
    monkeypatch.setattr(httpx,"post",timeout)
    with pytest.raises(DelegationDenied,match="indeterminate"):
        transition_live_action("agentz:"+"c"*64,"authorized","running","worker began",environ=signed_env["env"])
    assert calls==[1]


def test_legacy_cli_runner_blocks_before_handler_import_without_delegation(monkeypatch):
    from types import SimpleNamespace
    from agentz.workflows import runner as legacy
    workflow=SimpleNamespace(
        id=WORKFLOW,handler="handlers.power_user_ops",risk_class="low",
        financial_limit_usd=0,requires_human_approval=False,confirm_before_run=False,
    )
    calls=[]
    monkeypatch.setattr(legacy,"resolve_registry_entry",lambda handler:workflow)
    monkeypatch.setattr(legacy,"live_dispatch_denial",lambda *args:None)
    monkeypatch.setattr("agentz.core.risk_firewall.assess_workflow",
        lambda **kwargs: SimpleNamespace(approved=True,escalated_mode=None,reason=""))
    monkeypatch.setattr(legacy.importlib,"import_module",lambda *a,**k:calls.append("handler import"))
    monkeypatch.setattr(legacy.sys,"stdin",SimpleNamespace(isatty=lambda:True))
    monkeypatch.delenv("AGENTZ_SOURCE_SHA",raising=False)
    monkeypatch.delenv("AGENTZ_BUILD_IDENTITY_FILE",raising=False)
    monkeypatch.delenv("AGENTZ_OWNER_PUBLIC_KEY",raising=False)
    result=legacy.main(["--handler","power_user_ops","--mode","auto","--params",'{"request_id":"request-00000001","notify_openclaw":true}'])
    assert result==legacy.POLICY_REFUSED
    assert calls==[]



def test_legacy_cli_runner_obeys_containment_before_owner_claim_or_import(monkeypatch):
    from types import SimpleNamespace
    from agentz.workflows import runner as legacy
    workflow=SimpleNamespace(
        id=WORKFLOW,handler="handlers.power_user_ops",risk_class="low",
        financial_limit_usd=0,requires_human_approval=False,confirm_before_run=False,
    )
    calls=[]
    monkeypatch.setattr(legacy,"resolve_registry_entry",lambda handler:workflow)
    monkeypatch.setattr(legacy,"live_dispatch_denial",lambda *args:"containment halt")
    monkeypatch.setattr("agentz.core.risk_firewall.assess_workflow",
        lambda **kwargs: SimpleNamespace(approved=True,escalated_mode=None,reason=""))
    monkeypatch.setattr(legacy.importlib,"import_module",lambda *a,**k:calls.append("handler import"))
    monkeypatch.setattr(legacy.sys,"stdin",SimpleNamespace(isatty=lambda:True))
    result=legacy.main(["--handler","power_user_ops","--mode","auto"])
    assert result==legacy.POLICY_REFUSED
    assert calls==[]



def test_legacy_cli_transitions_only_after_handler_is_importable(monkeypatch):
    from types import ModuleType, SimpleNamespace
    from agentz.workflows import runner as legacy
    from agentz.core import owner_delegation
    workflow=SimpleNamespace(
        id=WORKFLOW,handler="handlers.power_user_ops",risk_class="low",
        financial_limit_usd=0,requires_human_approval=False,confirm_before_run=False,
    )
    calls=[]
    module=ModuleType("agentz.workflows.handlers.power_user_ops")
    module.run=lambda ctx:calls.append("handler")
    monkeypatch.setattr(legacy,"resolve_registry_entry",lambda handler:workflow)
    monkeypatch.setattr(legacy,"live_dispatch_denial",lambda *args:None)
    monkeypatch.setattr("agentz.core.risk_firewall.assess_workflow",
        lambda **kwargs: SimpleNamespace(approved=True,escalated_mode=None,reason=""))
    monkeypatch.setattr(legacy.sys,"stdin",SimpleNamespace(isatty=lambda:True))
    monkeypatch.setattr(owner_delegation,"authorize_live_action",lambda *args,**kwargs:(calls.append("claim") or "agentz:"+"d"*64))
    monkeypatch.setattr(owner_delegation,"transition_live_action",lambda *args,**kwargs:calls.append("transition"))
    monkeypatch.setattr(legacy.importlib,"import_module",lambda *args,**kwargs:(calls.append("import") or module))
    result=legacy.main(["--handler","power_user_ops","--mode","auto","--params",'{"request_id":"request-00000001"}'])
    assert result==0
    assert calls==["claim","import","transition","handler"]


def test_legacy_cli_import_failure_never_records_running_transition(monkeypatch):
    from types import SimpleNamespace
    from agentz.workflows import runner as legacy
    from agentz.core import owner_delegation
    workflow=SimpleNamespace(
        id=WORKFLOW,handler="handlers.missing_live_handler",risk_class="low",
        financial_limit_usd=0,requires_human_approval=False,confirm_before_run=False,
    )
    calls=[]
    monkeypatch.setattr(legacy,"resolve_registry_entry",lambda handler:workflow)
    monkeypatch.setattr(legacy,"live_dispatch_denial",lambda *args:None)
    monkeypatch.setattr("agentz.core.risk_firewall.assess_workflow",
        lambda **kwargs: SimpleNamespace(approved=True,escalated_mode=None,reason=""))
    monkeypatch.setattr(legacy.sys,"stdin",SimpleNamespace(isatty=lambda:True))
    monkeypatch.setattr(owner_delegation,"authorize_live_action",lambda *args,**kwargs:(calls.append("claim") or "agentz:"+"e"*64))
    monkeypatch.setattr(owner_delegation,"transition_live_action",lambda *args,**kwargs:calls.append("transition"))
    def missing(*args,**kwargs):
        calls.append("import")
        raise ModuleNotFoundError("handler absent")
    monkeypatch.setattr(legacy.importlib,"import_module",missing)
    result=legacy.main(["--handler","missing_live_handler","--mode","auto","--params",'{"request_id":"request-00000002"}'])
    assert result==1
    assert calls==["claim","import"]


def test_stale_signed_revocation_snapshot_rejected(signed_env):
    signed_env["env"]["AGENTZ_REVOCATION_SEQUENCE"] = "2"
    with pytest.raises(DelegationDenied, match="version"):
        authorize_live_action(WORKFLOW, {"request_id":REQUEST}, environ=signed_env["env"], now=signed_env["now"])
