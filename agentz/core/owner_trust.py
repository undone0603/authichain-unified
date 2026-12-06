"""Live, uncached lookup for the pinned GitHub SSH authentication key."""
from __future__ import annotations
import base64
import hashlib
import json
import struct
from urllib.error import URLError
from urllib.request import Request, urlopen

OWNER_PRINCIPAL = "github:undone0603"
GITHUB_USERNAME = "undone0603"
GITHUB_KEY_ID = "161710136"
EXPECTED_FINGERPRINT = "SHA256:1lFH2QVYsQ0YbAVRHQJLz6DL1pdo6/RlGPaiGyCc8Lg"
KEYS_URL = "https://api.github.com/users/undone0603/keys"
MAX_RESPONSE_BYTES = 256 * 1024


class OwnerKeyLookupUnavailable(RuntimeError):
    """The live owner-key source could not be trusted or reached."""


def _ssh_string(blob: bytes, offset: int) -> tuple[bytes, int]:
    if offset + 4 > len(blob):
        raise ValueError("truncated SSH string")
    size = struct.unpack(">I", blob[offset:offset + 4])[0]
    start, end = offset + 4, offset + 4 + size
    if end > len(blob):
        raise ValueError("truncated SSH string payload")
    return blob[start:end], end


def parse_pinned_ed25519_key(public_line: str) -> bytes | None:
    """Return raw Ed25519 bytes only when the complete SSH blob matches pin."""
    try:
        parts = public_line.strip().split()
        if len(parts) < 2 or parts[0] != "ssh-ed25519":
            return None
        blob = base64.b64decode(parts[1], validate=True)
        algorithm, offset = _ssh_string(blob, 0)
        raw, offset = _ssh_string(blob, offset)
        if algorithm != b"ssh-ed25519" or len(raw) != 32 or offset != len(blob):
            return None
        digest = base64.b64encode(hashlib.sha256(blob).digest()).decode("ascii").rstrip("=")
        return raw if "SHA256:" + digest == EXPECTED_FINGERPRINT else None
    except (ValueError, TypeError, struct.error):
        return None


class GitHubOwnerKeyResolver:
    """Resolve only the pinned key; issue a fresh public API GET per method."""

    def __init__(self, *, timeout_seconds: float = 5.0) -> None:
        if not 0.1 <= timeout_seconds <= 15:
            raise ValueError("timeout_seconds must be between 0.1 and 15")
        self.timeout_seconds = timeout_seconds

    def _fetch_pinned_key(self) -> bytes | None:
        request = Request(KEYS_URL, method="GET", headers={
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "AuthiChain-AgentZ-OwnerKeyResolver/1",
            "Cache-Control": "no-cache, no-store, max-age=0",
            "Pragma": "no-cache",
        })
        try:
            with urlopen(request, timeout=self.timeout_seconds) as response:
                if response.status != 200:
                    raise OwnerKeyLookupUnavailable(
                        f"GitHub owner-key endpoint returned HTTP {response.status}"
                    )
                payload = response.read(MAX_RESPONSE_BYTES + 1)
        except OwnerKeyLookupUnavailable:
            raise
        except (OSError, URLError, TimeoutError) as exc:
            raise OwnerKeyLookupUnavailable("GitHub owner-key lookup unavailable") from exc

        if len(payload) > MAX_RESPONSE_BYTES:
            raise OwnerKeyLookupUnavailable("GitHub owner-key response exceeded size limit")
        try:
            records = json.loads(payload)
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise OwnerKeyLookupUnavailable("GitHub owner-key response was not valid JSON") from exc
        if not isinstance(records, list):
            raise OwnerKeyLookupUnavailable("GitHub owner-key response was not a list")
        matches = [r for r in records if isinstance(r, dict) and str(r.get("id")) == GITHUB_KEY_ID]
        if not matches:
            return None
        if len(matches) != 1:
            raise OwnerKeyLookupUnavailable("duplicate GitHub SSH key ID in response")
        record = matches[0]
        if record.get("id") != int(GITHUB_KEY_ID) or not isinstance(record.get("key"), str):
            return None
        return parse_pinned_ed25519_key(record["key"])

    def get_owner_public_key(self, issuer: str, kid: str) -> bytes | None:
        if issuer != OWNER_PRINCIPAL or str(kid) != GITHUB_KEY_ID:
            return None
        return self._fetch_pinned_key()

    def is_owner_key_revoked(self, issuer: str, kid: str) -> bool:
        if issuer != OWNER_PRINCIPAL or str(kid) != GITHUB_KEY_ID:
            return True
        # Missing or changed public record is revocation; API failure raises.
        return self._fetch_pinned_key() is None
