"""Canonical commitments for API operations and raw request bytes."""
from __future__ import annotations

import hashlib
import json


def request_commitment_sha256(method: str, path: str, query: str, body: bytes) -> str:
    if not all(isinstance(value, str) for value in (method, path, query)):
        raise TypeError("request method/path/query must be strings")
    if not isinstance(body, bytes):
        raise TypeError("request body must be bytes")
    if not method.strip() or not path.startswith("/"):
        raise ValueError("request method/path invalid")
    material = {
        "method": method.upper(),
        "path": path,
        "query": query,
        "body_sha256": hashlib.sha256(body).hexdigest(),
    }
    canonical = json.dumps(
        material, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()
