import asyncio
from types import SimpleNamespace
import pytest
from agentz.core.owner_delegation import ActionAuthorization, ClaimIndeterminate, DelegationDenied

AUTH = ActionAuthorization("agentz:" + "a"*64, "capability-" + "t"*48)

def _load_main(monkeypatch):
    import sys
    import types
    import importlib
    stub = types.ModuleType("supabase")
    stub.create_client = lambda *args, **kwargs: None
    stub.Client = object
    monkeypatch.setitem(sys.modules, "supabase", stub)
    return importlib.import_module("agentz.api.main")


def test_cancelled_api_action_attempts_reconciliation_then_propagates(monkeypatch):
    async def scenario():
        main = _load_main(monkeypatch)
        from agentz.core import owner_delegation
        calls=[]
        async def inline(fn,*a,**k): return fn(*a,**k)
        def transition(auth,expected,nxt,reason,**kw): calls.append((auth,expected,nxt))
        monkeypatch.setattr(main,"run_in_threadpool",inline)
        monkeypatch.setattr(owner_delegation,"transition_live_action",transition)
        request=SimpleNamespace(state=SimpleNamespace(agentz_action_authorization=AUTH))
        async def cancelled(_): raise asyncio.CancelledError()
        with pytest.raises(asyncio.CancelledError):
            await main.finalize_agentz_action_lifecycle(request,cancelled)
        assert calls==[(AUTH,"running","reconciliation_required")]
    asyncio.run(scenario())

def test_cancellation_before_auth_has_no_transition(monkeypatch):
    async def scenario():
        main = _load_main(monkeypatch)
        from agentz.core import owner_delegation
        calls=[]
        async def inline(fn,*a,**k): return fn(*a,**k)
        monkeypatch.setattr(main,"run_in_threadpool",inline)
        monkeypatch.setattr(owner_delegation,"transition_live_action",lambda *a,**k:calls.append(a))
        request=SimpleNamespace(state=SimpleNamespace())
        async def cancelled(_): raise asyncio.CancelledError()
        with pytest.raises(asyncio.CancelledError):
            await main.finalize_agentz_action_lifecycle(request,cancelled)
        assert calls==[]
    asyncio.run(scenario())

def test_cancellation_does_not_mask_indeterminate_transition(monkeypatch):
    async def scenario():
        main = _load_main(monkeypatch)
        from agentz.core import owner_delegation
        calls=[]
        async def inline(fn,*a,**k): return fn(*a,**k)
        def transition(auth,expected,nxt,reason,**kw):
            calls.append((auth,expected,nxt))
            raise DelegationDenied("receipt lost")
        monkeypatch.setattr(main,"run_in_threadpool",inline)
        monkeypatch.setattr(owner_delegation,"transition_live_action",transition)
        request=SimpleNamespace(state=SimpleNamespace(agentz_action_authorization=AUTH))
        async def cancelled(_): raise asyncio.CancelledError()
        with pytest.raises(asyncio.CancelledError):
            await main.finalize_agentz_action_lifecycle(request,cancelled)
        assert calls==[(AUTH,"running","reconciliation_required")]
    asyncio.run(scenario())

def test_claim_indeterminate_capability_stays_private_on_request(monkeypatch):
    from fastapi import HTTPException
    from agentz.api import delegation
    from agentz.core import owner_delegation
    def claim(*a,**k): raise ClaimIndeterminate(AUTH,"lost response")
    monkeypatch.setattr(delegation,"authorize_live_action",claim)
    request=SimpleNamespace(headers={"x-agentz-request-id":"request-00000001"},state=SimpleNamespace())
    with pytest.raises(HTTPException) as caught:
        delegation._authorize_api_request(request,"api_scan","b"*64)
    assert caught.value.status_code==503
    assert request.state.agentz_action_authorization is AUTH
    assert request.state.agentz_action_claim_indeterminate is True
    assert AUTH.transition_capability not in str(caught.value.detail)


def test_claim_indeterminate_middleware_makes_one_authorized_reconciliation_attempt(monkeypatch):
    async def scenario():
        from starlette.responses import Response
        main = _load_main(monkeypatch)
        from agentz.core import owner_delegation
        calls=[]
        async def inline(fn,*a,**k): return fn(*a,**k)
        def transition(auth,expected,nxt,reason,**kw): calls.append((auth,expected,nxt))
        monkeypatch.setattr(main,"run_in_threadpool",inline)
        monkeypatch.setattr(owner_delegation,"transition_live_action",transition)
        request=SimpleNamespace(state=SimpleNamespace(
            agentz_action_authorization=AUTH, agentz_action_claim_indeterminate=True,
        ))
        response=await main.finalize_agentz_action_lifecycle(request,lambda _req: asyncio.sleep(0,result=Response(status_code=503)))
        assert response.status_code==503
        assert calls==[(AUTH,"authorized","reconciliation_required")]
        assert AUTH.transition_capability not in response.body.decode()
    asyncio.run(scenario())


def test_api_dependency_shields_claim_worker_until_request_context_is_saved(monkeypatch):
    async def scenario():
        from agentz.api import delegation
        started=asyncio.Event()
        release=asyncio.Event()
        class Request:
            method="POST"
            url=SimpleNamespace(path="/api/scan",query="")
            headers={"x-agentz-request-id":"request-00000001"}
            state=SimpleNamespace()
            async def body(self): return b"{}"
        request=Request()
        def worker(req,operation,digest):
            req.state.agentz_action_authorization=AUTH
        async def delayed(fn,*args,**kwargs):
            started.set()
            await release.wait()
            return fn(*args,**kwargs)
        monkeypatch.setattr(delegation,"_authorize_api_request",worker)
        monkeypatch.setattr(delegation,"run_in_threadpool",delayed)
        task=asyncio.create_task(delegation.authorize_api_request(request,"api_scan"))
        await started.wait()
        task.cancel()
        release.set()
        with pytest.raises(asyncio.CancelledError): await task
        assert request.state.agentz_action_authorization is AUTH
    asyncio.run(scenario())


def test_api_dependency_waits_for_same_worker_through_repeated_cancellation(monkeypatch):
    async def scenario():
        from agentz.api import delegation
        started, release = asyncio.Event(), asyncio.Event()

        class Request:
            method = "POST"
            url = SimpleNamespace(path="/api/scan", query="")
            headers = {"x-agentz-request-id": "request-00000002"}
            state = SimpleNamespace()
            async def body(self): return b"{}"

        request = Request()
        def authorize(req, operation, digest):
            req.state.agentz_action_authorization = AUTH
        async def delayed(fn, *args, **kwargs):
            started.set()
            await release.wait()
            return fn(*args, **kwargs)

        monkeypatch.setattr(delegation, "_authorize_api_request", authorize)
        monkeypatch.setattr(delegation, "run_in_threadpool", delayed)
        task = asyncio.create_task(delegation.authorize_api_request(request, "api_scan"))
        await started.wait()
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert not hasattr(request.state, "agentz_action_authorization")
        release.set()
        with pytest.raises(asyncio.CancelledError): await task
        assert request.state.agentz_action_authorization is AUTH
    asyncio.run(scenario())


def test_api_dependency_preserves_cancellation_when_shielded_worker_fails(monkeypatch):
    async def scenario():
        from agentz.api import delegation
        started, release = asyncio.Event(), asyncio.Event()

        class Request:
            method = "POST"
            url = SimpleNamespace(path="/api/scan", query="")
            headers = {"x-agentz-request-id": "request-00000003"}
            state = SimpleNamespace()
            async def body(self): return b"{}"

        request = Request()
        async def failing_worker(*args, **kwargs):
            started.set()
            await release.wait()
            raise RuntimeError("simulated authorization worker failure")

        monkeypatch.setattr(delegation, "run_in_threadpool", failing_worker)
        task = asyncio.create_task(delegation.authorize_api_request(request, "api_scan"))
        await started.wait()
        task.cancel()
        await asyncio.sleep(0)
        release.set()
        with pytest.raises(asyncio.CancelledError): await task
        assert not hasattr(request.state, "agentz_action_authorization")
    asyncio.run(scenario())
