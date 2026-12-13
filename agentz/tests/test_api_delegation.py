"""Static contract tests; stdlib-only so they run without FastAPI installed."""
import ast
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
def _functions(path):
    tree = ast.parse(path.read_text(encoding="utf-8"))
    return {node.name: node for node in ast.walk(tree) if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))}
def _source(path):
    return path.read_text(encoding="utf-8")
def test_every_direct_side_effect_route_has_operation_specific_gate():
    path = ROOT / "agentz/api/main.py"
    source, funcs = _source(path), _functions(path)
    required = {
        "api_create_product", "api_scan", "api_redeem", "api_set_session_credential",
        "api_agentz_browser_task", "api_agentz_public_navigate", "api_agentz_notary",
        "api_agentz_research", "api_agentz_dispatch_protected",
        "api_agentz_dispatch_arm64_evidence", "api_agentz_code_proposal", "api_agentz_draft_pr",
    }
    for name in required:
        node = funcs[name]
        decorators = "\n".join(ast.get_source_segment(source, d) or "" for d in node.decorator_list)
        if name == "api_create_product":
            calls = [n for n in ast.walk(node) if isinstance(n, ast.Await) and isinstance(n.value, ast.Call)
                     and isinstance(n.value.func, ast.Name) and n.value.func.id == "authorize_api_request"]
            assert any(len(call.value.args) == 2
                       and isinstance(call.value.args[0], ast.Name) and call.value.args[0].id == "request"
                       and isinstance(call.value.args[1], ast.Constant) and call.value.args[1].value == "api_create_product"
                       for call in calls)
        else:
            assert "require_api_delegation(" in decorators, name
            assert f'"{name}"' in decorators, name

def test_live_cycles_are_gated_but_dry_run_paths_remain_conditional():
    funcs = _functions(ROOT / "agentz/api/main.py")
    for name in ("api_architect_cycle", "api_governor_cycle"):
        node = funcs[name]
        calls = [n for n in ast.walk(node) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == "authorize_api_request"]
        assert calls, name
        assert any(isinstance(n, ast.Name) and n.id == "live_flag" for n in ast.walk(node)), name

def test_workflow_live_gate_stays_at_runner_boundary_and_accepts_header_id():
    node = _functions(ROOT / "agentz/api/main.py")["api_run_workflow"]
    names = {n.id for n in ast.walk(node) if isinstance(n, ast.Name)}
    assert "execute" in names
    source = ast.unparse(node)
    assert "x-agentz-request-id" in source and "request_id" in source

def test_voice_vision_observation_has_direct_gate():
    node = _functions(ROOT / "agentz/api/voice_vision.py")["observe"]
    names = {n.func.id for n in ast.walk(node) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)}
    assert "authorize_api_request" in names

def test_api_helper_binds_stable_operation_and_request_header():
    source = _source(ROOT / "agentz/api/delegation.py")
    assert '"x-agentz-request-id"' in source
    assert 'f"api:{operation}"' in source
    assert "authorize_live_action" in source and "HTTPException(403" in source


def test_api_preserves_claim_context_before_initial_transition():
    source=_source(ROOT/"agentz/api/delegation.py")
    capture=source.index("request.state.agentz_action_authorization = authorization")
    transition=source.index("transition_live_action(")
    assert capture < transition
    assert "agentz_action_start_indeterminate = True" in source
    middleware=_source(ROOT/"agentz/api/main.py")
    assert "agentz_action_start_indeterminate" in middleware
    assert '"action_id": authorization.action_id' in middleware


def test_api_request_commitment_binds_method_path_query_and_raw_body():
    api_source = _source(ROOT / "agentz/api/delegation.py")
    helper_source = _source(ROOT / "agentz/core/request_commitment.py")
    assert "request_commitment_sha256" in api_source
    for fragment in ('"method": method.upper()', '"path": path',
                     '"query": query', '"body_sha256": hashlib.sha256(body).hexdigest()'):
        assert fragment in helper_source


def test_api_lifecycle_middleware_never_self_certifies_success():
    funcs = _functions(ROOT / "agentz/api/main.py")
    node = funcs["finalize_agentz_action_lifecycle"]
    source = ast.unparse(node)
    assert "awaiting_external_result" in source
    assert "reconciliation_required" in source
    assert "independent verification remains pending" in source
    assert "succeeded" not in source
    assert "do not retry with a new request ID" in source
