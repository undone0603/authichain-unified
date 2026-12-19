from agentz.scripts import run_all_workflows


def test_legacy_bulk_dispatch_fails_closed_without_importing_handlers(capsys):
    assert run_all_workflows.run_all_workflows() == run_all_workflows.POLICY_REFUSED
    captured = capsys.readouterr()
    assert "legacy bulk AUTO dispatch is retired" in captured.err
    assert "individually scoped workflow" in captured.err
