"""Hermetic source-binding and signed-delegation negative tests."""
import base64, json, time
from pathlib import Path
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from agentz.core.owner_delegation import DelegationDenied, authorize_live_action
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
    authorize_live_action(WORKFLOW, {"request_id":REQUEST}, environ=signed_env["env"], now=signed_env["now"])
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


def test_stale_signed_revocation_snapshot_rejected(signed_env):
    signed_env["env"]["AGENTZ_REVOCATION_SEQUENCE"] = "2"
    with pytest.raises(DelegationDenied, match="version"):
        authorize_live_action(WORKFLOW, {"request_id":REQUEST}, environ=signed_env["env"], now=signed_env["now"])
