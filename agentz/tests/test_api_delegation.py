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
            calls = [n for n in ast.walk(node) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == "run_in_threadpool"]
            assert any(len(call.args) > 2 and isinstance(call.args[0], ast.Name) and call.args[0].id == "authorize_api_request" and isinstance(call.args[2], ast.Constant) and call.args[2].value == "api_create_product" for call in calls)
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
