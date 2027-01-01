"""Tests for standalone zero-dependency buyer_verify_standalone.py."""
from __future__ import annotations

import ast
import importlib.util
import json
import sys
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "buyer_verify_standalone.py"


def _load_script():
    spec = importlib.util.spec_from_file_location("buyer_verify_standalone", SCRIPT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules["buyer_verify_standalone"] = mod
    spec.loader.exec_module(mod)
    return mod


BV = _load_script()


def test_stdlib_only_imports():
    tree = ast.parse(SCRIPT.read_text(encoding="utf-8"), filename=str(SCRIPT))
    stdlib = sys.stdlib_module_names
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                top = alias.name.split(".")[0]
                assert top in stdlib, f"Non-stdlib import: {alias.name}"
        elif isinstance(node, ast.ImportFrom) and node.module:
            top = node.module.split(".")[0]
            assert top in stdlib, f"Non-stdlib from-import: {node.module}"


def test_offline_demo_passes_and_labels_honestly(capsys):
    rc = BV.main(["--offline-demo", "--json"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["all_passed"] is True
    assert out["independent_verification"] is False
    assert out["execution_mode"] == "self_executed_standalone_check"
    assert all(out["checks"].values())


def test_did_key_ed25519_decoding_matches_seed():
    seed = b"Z" * 32
    pub = BV.ed25519_pubkey_from_seed(seed)
    # Encode multicodec 0xed01 + pub in base58btc for round-trip check
    raw = b"\xed\x01" + pub
    num = int.from_bytes(raw, "big")
    enc = ""
    while num > 0:
        num, rem = divmod(num, 58)
        enc = BV._B58_ALPHABET[rem] + enc
    did = "did:key:z" + enc
    assert BV.decode_did_key_ed25519(did) == pub


def test_did_key_rejects_bad_prefix():
    try:
        BV.decode_did_key_ed25519("did:web:example.com")
        assert False, "should have raised ValueError"
    except ValueError:
        pass
