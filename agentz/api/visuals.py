"""Authenticated, read-only QR and sticky generation endpoints."""
from __future__ import annotations

import tempfile
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from agentz.visuals.authichain_sealed_sticky_v2 import (
    JWKS_URL,
    build_sticky,
    probe_live_jwks,
    validate_target,
)
from agentz.visuals.qron_hybrid_squinthint import generate_qron_hybrid_seal

router = APIRouter(prefix="/internal/visuals", tags=["Internal Visuals"])


@router.get("/sealed-sticky", response_class=JSONResponse)
async def generate_sealed_sticky(
    target: str = Query(min_length=1, max_length=253),
):
    """Generate a sticky using the current public JWKS response, never caller-asserted check results."""
    try:
        target = validate_target(target)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    probe = await run_in_threadpool(probe_live_jwks)
    sticky = await run_in_threadpool(
        build_sticky,
        target,
        checks={JWKS_URL: probe["status"]},
    )
    return JSONResponse(
        content={"sticky": sticky, "jwks_probe": probe},
        headers={"Cache-Control": "no-store"},
    )


@router.get("/hybrid-qr")
async def generate_hybrid_qr():
    """Render the fixed JWKS QR and require independent decoder agreement."""
    with tempfile.TemporaryDirectory(prefix="authichain-qr-") as directory:
        path = Path(directory) / "qron-jwks.png"
        try:
            result = await run_in_threadpool(
                generate_qron_hybrid_seal,
                out_path=str(path),
            )
        except (ImportError, RuntimeError) as exc:
            raise HTTPException(
                status_code=503,
                detail="independent_qr_verification_unavailable",
            ) from exc
        if not result["verified_match"]:
            raise HTTPException(
                status_code=503,
                detail={
                    "error": "independent_qr_verification_failed",
                    "decoder_results": result["decoder_results"],
                },
            )
        image_bytes = path.read_bytes()

    return Response(
        content=image_bytes,
        media_type="image/png",
        headers={
            "Cache-Control": "no-store",
            "X-AuthiChain-QR-Decoders-Agree": "true",
            "X-AuthiChain-QR-Decoders": ",".join(result["decoder_results"]),
        },
    )
