import os
from unittest.mock import patch

from fastapi.testclient import TestClient

import agentz.api.main as api


READ_SECRET = "visual-read-test-secret"


def _client():
    return TestClient(api.app)


def test_visuals_api_requires_read_scoped_authentication():
    client = _client()
    with patch.dict(
        os.environ,
        {
            "AGENT_SECRET": "",
            "AGENT_SECRET_READ": READ_SECRET,
            "AGENT_SECRET_RUN": "",
            "AGENT_SECRET_CREDENTIALS": "",
        },
        clear=False,
    ):
        assert client.get(
            "/internal/visuals/sealed-sticky",
            params={"target": "example.com"},
        ).status_code == 401
        response = client.get(
            "/internal/visuals/sealed-sticky",
            params={"target": "example.com"},
            headers={"Authorization": f"Bearer {READ_SECRET}"},
        )
    assert response.status_code == 200


def test_sealed_sticky_uses_live_jwks_probe_not_request_supplied_status():
    client = _client()
    probe = {"status": "HTTP 200", "valid_jwks": True, "key_count": 1}
    with patch.dict(
        os.environ,
        {"AGENT_SECRET": READ_SECRET, "AGENT_SECRET_READ": ""},
        clear=False,
    ), patch("agentz.api.visuals.probe_live_jwks", return_value=probe):
        response = client.get(
            "/internal/visuals/sealed-sticky",
            params={"target": "example.com", "check": "HTTP 503"},
            headers={"Authorization": f"Bearer {READ_SECRET}"},
        )
    assert response.status_code == 200
    body = response.json()
    assert body["jwks_probe"] == probe
    assert list(body["sticky"]["payload"]["checks"].values()) == ["HTTP 200"]


def test_sealed_sticky_rejects_non_hostname_target():
    client = _client()
    with patch.dict(os.environ, {"AGENT_SECRET": READ_SECRET}, clear=False):
        response = client.get(
            "/internal/visuals/sealed-sticky",
            params={"target": "https://example.com/path"},
            headers={"Authorization": f"Bearer {READ_SECRET}"},
        )
    assert response.status_code == 400


def test_hybrid_qr_api_returns_png_only_after_both_decoders_agree():
    client = _client()

    def fake_generate(*, out_path):
        from pathlib import Path

        Path(out_path).write_bytes(b"png-fixture")
        return {
            "verified_match": True,
            "decoder_results": {
                "opencv.QRCodeDetector": "https://authichain.com/.well-known/jwks.json",
                "zxing-cpp": "https://authichain.com/.well-known/jwks.json",
            },
        }

    with patch.dict(os.environ, {"AGENT_SECRET": READ_SECRET}, clear=False), patch(
        "agentz.api.visuals.generate_qron_hybrid_seal",
        side_effect=fake_generate,
    ):
        response = client.get(
            "/internal/visuals/hybrid-qr",
            headers={"Authorization": f"Bearer {READ_SECRET}"},
        )
    assert response.status_code == 200
    assert response.headers["content-type"] == "image/png"
    assert response.headers["x-authichain-qr-decoders-agree"] == "true"
    assert response.content == b"png-fixture"


def test_hybrid_qr_api_fails_closed_when_decoders_disagree():
    client = _client()

    def fake_generate(*, out_path):
        from pathlib import Path

        Path(out_path).write_bytes(b"unverified")
        return {
            "verified_match": False,
            "decoder_results": {
                "opencv.QRCodeDetector": "https://authichain.com/.well-known/jwks.json",
                "zxing-cpp": None,
            },
        }

    with patch.dict(os.environ, {"AGENT_SECRET": READ_SECRET}, clear=False), patch(
        "agentz.api.visuals.generate_qron_hybrid_seal",
        side_effect=fake_generate,
    ):
        response = client.get(
            "/internal/visuals/hybrid-qr",
            headers={"Authorization": f"Bearer {READ_SECRET}"},
        )
    assert response.status_code == 503
    assert response.json()["detail"]["error"] == "independent_qr_verification_failed"
