import pytest

from agentz.core.request_commitment import request_commitment_sha256


def test_request_commitment_is_stable_for_exact_request():
    body = b'{"branch_ref":"feat/agentz-x","path":"a.py","content":"print(1)"}'
    first = request_commitment_sha256("POST", "/agentz/github/code-proposal", "", body)
    second = request_commitment_sha256("post", "/agentz/github/code-proposal", "", body)
    assert first == second


@pytest.mark.parametrize(
    "method,path,query,body",
    [
        ("PATCH", "/agentz/github/code-proposal", "", b'{"branch_ref":"feat/agentz-x","path":"a.py","content":"print(1)"}'),
        ("POST", "/agentz/github/code-proposal/other", "", b'{"branch_ref":"feat/agentz-x","path":"a.py","content":"print(1)"}'),
        ("POST", "/agentz/github/code-proposal", "dry_run=true", b'{"branch_ref":"feat/agentz-x","path":"a.py","content":"print(1)"}'),
        ("POST", "/agentz/github/code-proposal", "", b'{"branch_ref":"feat/agentz-x","path":"a.py","content":"print(2)"}'),
    ],
)
def test_request_commitment_changes_with_method_path_query_or_body(method, path, query, body):
    baseline = request_commitment_sha256(
        "POST", "/agentz/github/code-proposal", "",
        b'{"branch_ref":"feat/agentz-x","path":"a.py","content":"print(1)"}',
    )
    assert request_commitment_sha256(method, path, query, body) != baseline


def test_request_commitment_rejects_bad_types_and_non_route_paths():
    with pytest.raises(TypeError):
        request_commitment_sha256("POST", "/", "", "body")
    with pytest.raises(ValueError):
        request_commitment_sha256("POST", "not-a-route", "", b"body")
